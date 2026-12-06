import { MAX_PLAYLIST_ITEMS, indexPrefix, isLossy, validateChoice } from '../shared/download'
import type { DownloadChoice } from '../shared/types'

/** Only plain web links are accepted, and they're passed after `--` so they can never be read as options. */
export function isValidVideoUrl(url: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(url.trim())) return false
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Plain vimeo.com/<id> links are refused by Vimeo's web client ("only works when logged in"), but
 * the same video opens through its player link, so ordinary Vimeo links are rewritten to that.
 */
export function normalizeVideoUrl(url: string): string {
  const trimmed = url.trim()
  try {
    const u = new URL(trimmed)
    if (/^(www\.)?vimeo\.com$/i.test(u.hostname)) {
      const m = /^\/(\d+)(?:\/([0-9a-f]{6,}))?\/?$/i.exec(u.pathname)
      if (m) {
        const hash = m[2] ?? u.searchParams.get('h')
        return `https://player.vimeo.com/video/${m[1]}${hash && /^[0-9a-f]+$/i.test(hash) ? `?h=${hash}` : ''}`
      }
    }
  } catch {
    // Not a URL: validation rejects it elsewhere.
  }
  return trimmed
}

function videoArgs(choice: Extract<DownloadChoice, { kind: 'video' }>): string[] {
  const cap = choice.maxHeight !== null ? `[height<=${choice.maxHeight}]` : ''
  const capOver1080 = choice.maxHeight === null || choice.maxHeight > 1080
  let selector: string

  switch (choice.container) {
    case 'mp4':
      // YouTube only offers H.264 up to 1080p. Where it's available prefer it (plays in every
      // player); above that, VP9/AV1 is the only way to get the resolution, so take the best
      // stream and let ffmpeg mux it into MP4.
      selector =
        `${capOver1080 ? '' : `bv*[vcodec^=avc1]${cap}+ba[ext=m4a]/`}` +
        `bv*${cap}[ext=mp4]+ba[ext=m4a]/bv*${cap}+ba/b${cap}`
      break
    case 'mkv':
      selector = `bv*${cap}+ba/b${cap}`
      break
    case 'webm':
      // Only VP8/VP9/AV1 with Opus/Vorbis can go in WebM without re-encoding.
      selector =
        `bv*${cap}[vcodec~='^(vp0?[89]|av0?1)']+ba[acodec~='^(opus|vorbis)']/` +
        `b${cap}[ext=webm]`
      break
    case 'mov':
      selector =
        `bv*[vcodec^=avc1]${cap}+ba[ext=m4a]/b[vcodec^=avc1]${cap}/` +
        `bv*${cap}[ext=mp4]+ba[ext=m4a]/bv*${cap}+ba/b${cap}`
      break
  }
  // --remux-video makes sure a stream that arrived already combined ends up in the container asked for.
  return ['-f', selector, '--merge-output-format', choice.container, '--remux-video', choice.container]
}

function audioArgs(choice: Extract<DownloadChoice, { kind: 'audio' }>): string[] {
  const args = ['-f', 'ba/b', '-x', '--audio-format', choice.format]
  if (choice.format === 'mp3') {
    args.push('--audio-quality', choice.bitrateKbps ? `${choice.bitrateKbps}K` : '0')
  } else if (isLossy(choice.format) && choice.bitrateKbps) {
    args.push('--audio-quality', `${choice.bitrateKbps}K`)
  }
  // This yt-dlp turns "alac" into a plain .m4a and lets ffmpeg pick AAC, so say the codec outright.
  if (choice.format === 'alac') args.push('--postprocessor-args', 'ExtractAudio:-c:a alac')
  // Title and artist tags, and the cover picture where the format can hold one. WAV can't hold
  // either, and the untouched original could be a container that can't hold a picture.
  args.push('--embed-metadata')
  if (choice.format !== 'wav' && choice.format !== 'best') {
    args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg')
  }
  return args
}

function formatArgs(choice: DownloadChoice): string[] {
  return choice.kind === 'video' ? videoArgs(choice) : audioArgs(choice)
}

// yt-dlp picks its own output encoding from the Windows locale (cp1252) and silently drops any
// character that doesn't fit, which would corrupt non-Latin titles and the reported file path.
const ENCODING_ARGS = ['--encoding', 'utf-8']

const COMMON_ARGS = [
  ...ENCODING_ARGS,
  // One item per run: a playlist is downloaded item by item, each with its own progress.
  '--no-playlist',
  '--no-warnings',
  '--newline',
  '--no-mtime',
  '--windows-filenames',
  '--no-quiet',
  '--progress'
]

/** Distinctive prefixes so our own lines can't be confused with yt-dlp's regular output. */
const PROGRESS_PREFIX = 'VCPROG|'
const FILE_PREFIX = 'VCFILE|'

/**
 * Describes a link without downloading it. A single video comes back in full; a playlist comes back
 * as a quick list of its items (--flat-playlist), which is why this works on huge playlists too.
 * --no-playlist keeps a watch link that also names a playlist to just that video.
 */
export function buildInfoArgs(url: string, jsRuntimePath: string | null): string[] {
  return [
    ...ENCODING_ARGS,
    '--dump-single-json',
    '--flat-playlist',
    '--playlist-end',
    String(MAX_PLAYLIST_ITEMS),
    '--no-playlist',
    '--no-warnings',
    ...(jsRuntimePath ? ['--js-runtimes', `quickjs:${jsRuntimePath}`] : []),
    '--',
    url.trim()
  ]
}

export function buildDownloadArgs(params: {
  url: string
  choice: DownloadChoice
  outputDir: string
  ffmpegPath: string
  jsRuntimePath: string | null
  index?: number
  indexWidth?: number
}): string[] {
  const { url, choice, outputDir, ffmpegPath, jsRuntimePath, index, indexWidth } = params
  const problem = validateChoice(choice)
  if (problem) throw new Error(problem)
  return [
    ...COMMON_ARGS,
    ...formatArgs(choice),
    '--ffmpeg-location',
    ffmpegPath,
    ...(jsRuntimePath ? ['--js-runtimes', `quickjs:${jsRuntimePath}`] : []),
    '-P',
    outputDir,
    '-o',
    // The position prefix is built from digits only, so it can't smuggle anything into the template.
    `${indexPrefix(index, indexWidth)}%(title).150B [%(id)s].%(ext)s`,
    '--progress-template',
    `download:${PROGRESS_PREFIX}%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s`,
    '--print',
    `after_move:${FILE_PREFIX}%(filepath)s`,
    '--',
    normalizeVideoUrl(url)
  ]
}

export type ParsedLine =
  | { kind: 'progress'; fraction: number; speedBytes?: number; etaSec?: number }
  | { kind: 'streams'; count: number }
  | { kind: 'newStream' }
  | { kind: 'processing' }
  | { kind: 'file'; path: string }
  | { kind: 'destination'; path: string }
  | { kind: 'existing'; path: string }
  | null

const num = (s: string | undefined): number | undefined => {
  if (s === undefined || s === '' || s === 'NA' || s === 'None') return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

export function parseYtDlpLine(rawLine: string): ParsedLine {
  const line = rawLine.replace(/\r/g, '').trim()
  if (!line) return null

  if (line.startsWith(PROGRESS_PREFIX)) {
    const [downloaded, total, estimate, speed, eta] = line.slice(PROGRESS_PREFIX.length).split('|')
    const done = num(downloaded)
    const size = num(total) ?? num(estimate)
    if (done === undefined || !size) return null
    return {
      kind: 'progress',
      fraction: Math.min(1, Math.max(0, done / size)),
      speedBytes: num(speed),
      etaSec: num(eta)
    }
  }

  if (line.startsWith(FILE_PREFIX)) return { kind: 'file', path: line.slice(FILE_PREFIX.length) }

  const formats = /^\[info\] .*Downloading \d+ format\(s\): (\S+)/.exec(line)
  if (formats) return { kind: 'streams', count: formats[1].split('+').length }

  const destination = /^\[download\] Destination: (.+)$/.exec(line)
  if (destination) return { kind: 'destination', path: destination[1] }

  const existing = /^\[download\] (.+) has already been downloaded$/.exec(line)
  if (existing) return { kind: 'existing', path: existing[1] }

  if (/^\[(Merger|ExtractAudio|VideoConvertor|VideoRemuxer|Fixup\w*|Metadata|MoveFiles)\]/.test(line)) {
    return { kind: 'processing' }
  }
  return null
}

export function formatSpeed(bytesPerSec: number | undefined): string | undefined {
  if (!bytesPerSec) return undefined
  const mb = bytesPerSec / 1_048_576
  return mb >= 1 ? `${mb.toFixed(1)} MB/s` : `${(bytesPerSec / 1024).toFixed(0)} KB/s`
}

export function formatEta(seconds: number | undefined): string | undefined {
  if (seconds === undefined) return undefined
  const s = Math.round(seconds)
  const m = Math.floor(s / 60)
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`
}

const FRIENDLY_ERRORS: Array<[RegExp, string]> = [
  [
    /only works when logged-in/i,
    'Vimeo asks for a login to play this video, so it can’t be downloaded here.'
  ],
  [
    /requested format is not available/i,
    'This link isn’t offered in the chosen format or quality. Try another quality, or MKV, which takes anything.'
  ],
  [
    /sign in to confirm you.?re not a bot/i,
    'YouTube is asking for a sign-in check right now. Try again in a while, or from another network.'
  ],
  [/\bdrm\b/i, 'This video is copy-protected (DRM) and can’t be downloaded.'],
  [/private video|video is private/i, 'This video is private.'],
  [/unsupported url/i, 'That link isn’t from a site the downloader can read.']
]

/** Turns yt-dlp's stderr into one readable line for the UI. */
export function summarizeError(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const errorLine = [...lines].reverse().find((l) => l.startsWith('ERROR:'))
  const text = (errorLine ?? lines[lines.length - 1] ?? 'The download failed.').replace(/^ERROR:\s*/, '')
  const friendly = FRIENDLY_ERRORS.find(([pattern]) => pattern.test(text))
  if (friendly) return friendly[1]
  return text.replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, '').slice(0, 300)
}
