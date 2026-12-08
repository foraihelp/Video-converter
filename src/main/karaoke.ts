import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { appFetch, downloadVerified } from './fetchVerified'
import { getFfmpegPath, getFfprobePath } from './ffmpegPaths'
import {
  Canceled,
  claimSeparator,
  decodeStereo,
  loudnessOverTime,
  releaseModel,
  SAMPLE_RATE,
  separate,
  writeInterleaved,
  type Stereo
} from './separate'
import {
  buildAss,
  finishLines,
  KARAOKE_THEMES,
  parseLyrics,
  timeLinesFromSpans,
  vocalSpans,
  type LyricLine
} from '../shared/lyrics'
import { karaokeSoundFilter, validateKaraokeSound } from '../shared/karaokeSound'
import type {
  InstrumentalFormat,
  KaraokeDone,
  KaraokeModelStatus,
  KaraokeProgress,
  KaraokeRequest,
  KaraokeSongInfo,
  LyricsLookup
} from '../shared/types'

const execFileAsync = promisify(execFile)

// The separation model is Demucs (htdemucs, MIT licence, by Meta) converted to ONNX. It is pinned
// to one commit and one hash, so what gets downloaded can't change underneath the app.
export const MODEL = {
  url: 'https://huggingface.co/adowu/htdemucs-onnx/resolve/e6b688a9a9f977e2efaba79d0f18b9b0cfc606ea/htdemucs_fp16weights.onnx',
  sha256: 'd05c269d0178d2a72ad484b10b11dd370193fc923201c3b27a99f848745db70a',
  file: 'htdemucs_fp16.onnx',
  sizeMb: 158
}

/** Longer songs would need more memory than is safe to ask for. */
const MAX_SONG_SEC = 12 * 60

export const modelPath = (): string => join(app.getPath('userData'), 'karaoke', MODEL.file)

export interface Job {
  canceled: boolean
  child?: ChildProcess
}
const jobs = new Map<string, Job>()

// ---- the song -------------------------------------------------------------------------------------

interface FfprobeJson {
  streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; disposition?: { attached_pic?: number } }>
  format?: { duration?: string; tags?: Record<string, string> }
}

export async function inspectSong(filePath: string): Promise<KaraokeSongInfo> {
  const { stdout } = await execFileAsync(
    getFfprobePath(),
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { maxBuffer: 16 << 20, windowsHide: true }
  )
  const data = JSON.parse(stdout) as FfprobeJson
  if (!data.streams?.some((s) => s.codec_type === 'audio')) throw new Error('That file has no audio.')
  const tags = Object.fromEntries(Object.entries(data.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
  const picture = data.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic && (s.width ?? 0) > 0)
  return {
    durationSec: parseFloat(data.format?.duration ?? '0') || 0,
    title: tags.title?.trim() || undefined,
    artist: (tags.artist ?? tags.album_artist)?.trim() || undefined,
    hasVideo: !!picture,
    videoCodec: picture?.codec_name
  }
}

// ---- lyrics from the internet ------------------------------------------------------------------------

interface LrclibTrack {
  trackName?: string
  artistName?: string
  duration?: number
  instrumental?: boolean
  plainLyrics?: string | null
  syncedLyrics?: string | null
}

async function lrclib(path: string, params: Record<string, string>): Promise<unknown> {
  const url = `https://lrclib.net/api/${path}?${new URLSearchParams(params).toString()}`
  const res = await appFetch(url, {
    headers: { 'User-Agent': 'VideoConverter' },
    signal: AbortSignal.timeout(15_000)
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`The lyrics service answered with an error (${res.status}).`)
  return res.json()
}

/** Looks a song up on LRCLIB, a free community lyrics database. Only the title, artist and length are sent. */
export async function findLyrics(title: string, artist: string, durationSec: number): Promise<LyricsLookup> {
  try {
    if (!title.trim()) return { ok: false, error: 'Enter the song’s title first.' }
    const wanted = Math.round(durationSec)
    const candidates: LrclibTrack[] = []

    if (artist.trim()) {
      const exact = (await lrclib('get', {
        track_name: title.trim(),
        artist_name: artist.trim(),
        ...(wanted > 0 ? { duration: String(wanted) } : {})
      })) as LrclibTrack | null
      if (exact) candidates.push(exact)
    }
    if (candidates.length === 0) {
      const found = (await lrclib('search', {
        track_name: title.trim(),
        ...(artist.trim() ? { artist_name: artist.trim() } : {})
      })) as LrclibTrack[] | null
      if (Array.isArray(found)) candidates.push(...found)
    }

    const usable = candidates.filter((c) => !c.instrumental && (c.syncedLyrics || c.plainLyrics))
    // Prefer lyrics that come with timing, then the closest match in length.
    const score = (c: LrclibTrack): number =>
      (c.syncedLyrics ? 0 : 1000) + (wanted > 0 && c.duration ? Math.abs(c.duration - wanted) : 0)
    usable.sort((a, b) => score(a) - score(b))
    const best = usable[0]
    if (!best) return { ok: false, error: 'No lyrics were found for that song. You can paste them in instead.' }
    // A synced version of a quite different recording would drift out of time.
    if (best.syncedLyrics && wanted > 0 && best.duration && Math.abs(best.duration - wanted) > 8) {
      const plain = usable.find((c) => c.plainLyrics)
      if (!plain) {
        return {
          ok: false,
          error: 'The only synced lyrics found are for a different version of this song (a different length).'
        }
      }
      return { ok: true, text: plain.plainLyrics!, synced: false, title: plain.trackName ?? title, artist: plain.artistName ?? artist }
    }
    return {
      ok: true,
      text: (best.syncedLyrics || best.plainLyrics)!,
      synced: !!best.syncedLyrics,
      title: best.trackName ?? title,
      artist: best.artistName ?? artist
    }
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    return {
      ok: false,
      error: timedOut
        ? 'The lyrics service took too long to answer.'
        : err instanceof Error && /fetch failed/i.test(err.message)
          ? 'Couldn’t reach the lyrics service. Check your internet connection.'
          : err instanceof Error
            ? err.message
            : String(err)
    }
  }
}

// ---- ffmpeg -------------------------------------------------------------------------------------------

export function runFfmpeg(
  args: string[],
  job: Job,
  options: { durationSec?: number; onFraction?: (f: number) => void; cwd?: string }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(getFfmpegPath(), ['-nostdin', '-v', 'error', '-nostats', '-progress', 'pipe:1', ...args], {
      windowsHide: true,
      cwd: options.cwd
    })
    job.child = child
    let stderr = ''
    let pending = ''
    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (d: string) => (stderr += d))
    child.stdout.setEncoding('utf-8')
    child.stdout.on('data', (d: string) => {
      pending += d
      const rows = pending.split('\n')
      pending = rows.pop() ?? ''
      for (const row of rows) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(row)
        if (m && options.durationSec && options.onFraction) {
          // out_time_ms is microseconds in ffmpeg despite its name.
          options.onFraction(Math.min(1, Number(m[1]) / 1e6 / options.durationSec))
        }
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      job.child = undefined
      if (job.canceled) reject(new Canceled())
      else if (code === 0) resolve()
      else reject(new Error(stderr.trim().split('\n').slice(-3).join(' ') || 'ffmpeg failed.'))
    })
  })
}

const AUDIO_ENCODERS: Record<InstrumentalFormat, { ext: string; args: string[] }> = {
  wav: { ext: 'wav', args: ['-c:a', 'pcm_s16le'] },
  mp3: { ext: 'mp3', args: ['-c:a', 'libmp3lame', '-b:a', '320k'] },
  flac: { ext: 'flac', args: ['-c:a', 'flac'] }
}

function encodeAudio(rawPath: string, outPath: string, format: InstrumentalFormat, job: Job, metadata: string[], filter: string | null = null): Promise<void> {
  return runFfmpeg(
    ['-y', '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', rawPath, ...(filter ? ['-af', filter] : []), ...metadata, ...AUDIO_ENCODERS[format].args, outPath],
    job,
    {}
  )
}

// ---- names and fonts ------------------------------------------------------------------------------------

export function safeName(name: string, fallback = 'Karaoke'): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 120)
  return cleaned || fallback
}

export function uniquePath(dir: string, base: string, ext: string): string {
  let path = join(dir, `${base}.${ext}`)
  for (let n = 2; existsSync(path); n++) path = join(dir, `${base} (${n}).${ext}`)
  return path
}

/** The fonts libass can draw the words with, and the font to ask for. */
function fontSetup(): { dir: string | undefined; name: string } {
  if (process.platform === 'win32') {
    return { dir: join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts'), name: 'Segoe UI' }
  }
  if (process.platform === 'darwin') return { dir: '/System/Library/Fonts/Supplemental', name: 'Arial' }
  return { dir: '/usr/share/fonts', name: 'DejaVu Sans' }
}

/** A path as ffmpeg's filter syntax wants it: forward slashes, with the drive colon escaped. */
function filterPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

// ---- the job ------------------------------------------------------------------------------------------------

type Send = (channel: string, payload: unknown) => void

function validate(req: KaraokeRequest): string | undefined {
  if (!req || typeof req !== 'object') return 'Nothing to make.'
  if (typeof req.inputPath !== 'string' || !isAbsolute(req.inputPath) || !existsSync(req.inputPath)) {
    return 'The song file can’t be found.'
  }
  if (typeof req.outputDir !== 'string' || !isAbsolute(req.outputDir) || !existsSync(req.outputDir)) {
    return 'The save folder no longer exists.'
  }
  if (!req.makeVideo && !req.makeInstrumental && !req.makeVocals) return 'Choose what to make.'
  if (!(req.theme in KARAOKE_THEMES)) return 'Choose a colour theme.'
  if (req.resolution !== 720 && req.resolution !== 1080) return 'Choose a video size.'
  if (!Number.isFinite(req.guideVolume) || req.guideVolume < 0 || req.guideVolume > 100) return 'The guide volume is out of range.'
  if (!Number.isFinite(req.lyricsOffsetSec) || Math.abs(req.lyricsOffsetSec) > 60) return 'The lyrics shift is out of range.'
  if (!(req.instrumentalFormat in AUDIO_ENCODERS)) return 'Choose a format for the music track.'
  const soundProblem = validateKaraokeSound(req.music)
  if (soundProblem) return soundProblem
  if (typeof req.lyrics !== 'string' || req.lyrics.length > 500_000) return 'The lyrics are too long.'
  if (req.background?.kind === 'image') {
    if (!isAbsolute(req.background.path) || !existsSync(req.background.path)) return 'The background picture can’t be found.'
  } else if (req.background?.kind !== 'theme' && req.background?.kind !== 'video') {
    return 'Choose a background.'
  }
  return undefined
}

async function runKaraoke(req: KaraokeRequest, job: Job, send: Send): Promise<KaraokeDone> {
  const invalid = validate(req)
  if (invalid) return { id: req.id, success: false, error: invalid }
  if (!existsSync(modelPath())) return { id: req.id, success: false, error: 'The karaoke model isn’t set up yet.' }
  const giveBack = claimSeparator()
  if (!giveBack) return { id: req.id, success: false, error: 'Another song is being processed. Wait for it to finish, then try again.' }

  const progress = (stage: KaraokeProgress['stage'], percent: number): void =>
    send('karaoke:progress', { id: req.id, stage, percent: Math.round(Math.min(100, percent)) } satisfies KaraokeProgress)

  const tmp = join(app.getPath('temp'), `vc-karaoke-${req.id.replace(/[^\w-]/g, '')}`)
  try {
    mkdirSync(tmp, { recursive: true })
    const song = await inspectSong(req.inputPath)
    if (song.durationSec > MAX_SONG_SEC) {
      return { id: req.id, success: false, error: `That song is longer than ${MAX_SONG_SEC / 60} minutes, which is more than karaoke making can take.` }
    }
    if (req.background.kind === 'video' && !song.hasVideo) {
      return { id: req.id, success: false, error: 'That file has no picture to use as the background.' }
    }
    const parsed = parseLyrics(req.lyrics)
    if (req.makeVideo && parsed.lines.length === 0) {
      return { id: req.id, success: false, error: 'Add the lyrics first, or turn off the karaoke video.' }
    }

    const wantsVideo = req.makeVideo
    const audioOnlyShare = wantsVideo ? 0 : 1
    // Where each stage sits on the 0-100 bar. Separating is by far the longest.
    const SEP_FROM = 4
    const SEP_TO = wantsVideo ? 62 : 80

    progress('decoding', 0)
    const mix: Stereo = await decodeStereo(getFfmpegPath(), req.inputPath, (c) => (job.child = c), Math.ceil(song.durationSec * SAMPLE_RATE))
    job.child = undefined
    if (job.canceled) throw new Canceled()
    const seconds = mix[0].length / SAMPLE_RATE

    progress('separating', SEP_FROM)
    const stems = await separate(
      modelPath(),
      mix,
      (f) => progress('separating', SEP_FROM + f * (SEP_TO - SEP_FROM)),
      () => job.canceled
    )

    const title = req.title.trim()
    const artist = req.artist.trim()
    const base = safeName(artist && title ? `${artist} - ${title}` : title || basename(req.inputPath, extname(req.inputPath)))
    const result: KaraokeDone = { id: req.id, success: true, timing: 'none' }
    const musicGain = req.music.volume / 100
    const musicFilter = karaokeSoundFilter(req.music)
    const meta = (suffix: string): string[] => [
      '-metadata', `title=${title || base}${suffix}`,
      ...(artist ? ['-metadata', `artist=${artist}`] : [])
    ]

    // ---- the music-only and singing-only tracks
    if (req.makeInstrumental || req.makeVocals) {
      progress('saving', SEP_TO)
      const rawPath = join(tmp, 'track.f32')
      if (req.makeInstrumental) {
        writeInterleaved(rawPath, stems.instrumental, undefined, musicGain)
        const out = uniquePath(req.outputDir, `${base} (Instrumental)`, AUDIO_ENCODERS[req.instrumentalFormat].ext)
        await encodeAudio(rawPath, out, req.instrumentalFormat, job, meta(' (Instrumental)'), musicFilter)
        result.instrumental = out
      }
      if (req.makeVocals) {
        writeInterleaved(rawPath, stems.vocals)
        const out = uniquePath(req.outputDir, `${base} (Vocals)`, AUDIO_ENCODERS[req.instrumentalFormat].ext)
        await encodeAudio(rawPath, out, req.instrumentalFormat, job, meta(' (Vocals)'))
        result.vocals = out
      }
      progress('saving', SEP_TO + (100 - SEP_TO) * (audioOnlyShare ? 1 : 0.2))
    }

    // ---- the karaoke video
    if (wantsVideo) {
      progress('timing', 70)
      let lines: LyricLine[]
      if (parsed.timed) {
        result.timing = 'synced'
        lines = parsed.lines.map((l) => ({
          ...l,
          startSec: l.startSec! + req.lyricsOffsetSec,
          endSec: l.endSec === undefined ? undefined : l.endSec + req.lyricsOffsetSec,
          words: l.words?.map((w) => ({ ...w, startSec: w.startSec + req.lyricsOffsetSec }))
        }))
      } else {
        result.timing = 'auto'
        const frame = 0.02
        const spans = vocalSpans(loudnessOverTime(stems.vocals, frame), frame)
        lines = timeLinesFromSpans(parsed.lines, spans, seconds).map((l) => ({
          ...l,
          startSec: l.startSec! + req.lyricsOffsetSec,
          endSec: l.endSec! + req.lyricsOffsetSec
        }))
      }
      if (finishLines(lines, seconds).length === 0) {
        return { id: req.id, success: false, error: 'None of the lyrics fall within the song. Check the lyrics shift.' }
      }

      const font = fontSetup()
      writeFileSync(join(tmp, 'karaoke.ass'), buildAss(lines, { title, artist, theme: req.theme, fontName: font.name, durationSec: seconds }), 'utf-8')

      // The music, with the original singer kept in at a low level if asked.
      const guide = req.guideVolume / 100
      writeInterleaved(join(tmp, 'music.f32'), stems.instrumental, guide > 0 ? { channels: stems.vocals, gain: guide * 0.8 } : undefined, musicGain)

      const w = req.resolution === 1080 ? 1920 : 1280
      const h = req.resolution === 1080 ? 1080 : 720
      const theme = KARAOKE_THEMES[req.theme]
      const subtitleFilter = `ass=karaoke.ass${font.dir && existsSync(font.dir) ? `:fontsdir='${filterPath(font.dir)}'` : ''}`
      const dim = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},gblur=sigma=5,eq=brightness=-0.3:saturation=0.85`

      const input: string[] = []
      let picture: string
      if (req.background.kind === 'image') {
        input.push('-loop', '1', '-framerate', '30', '-i', req.background.path)
        picture = `${dim},fps=30`
      } else if (req.background.kind === 'video') {
        input.push('-stream_loop', '-1', '-i', req.inputPath)
        picture = `${dim},fps=30`
      } else {
        input.push('-f', 'lavfi', '-i', `gradients=s=${w}x${h}:c0=${theme.from}:c1=${theme.to}:x0=0:y0=0:x1=${w}:y1=${h}:speed=0.01:d=${Math.ceil(seconds) + 1}:r=30`)
        picture = 'null'
      }

      const out = uniquePath(req.outputDir, `${base} (Karaoke)`, 'mp4')
      await runFfmpeg(
        [
          '-y',
          ...input,
          '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-i', 'music.f32',
          '-filter_complex', `[0:v]${picture},format=yuv420p,${subtitleFilter}[v]`,
          '-map', '[v]', '-map', '1:a',
          ...(musicFilter ? ['-af', musicFilter] : []),
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '256k',
          '-t', seconds.toFixed(3),
          ...meta(' (Karaoke)'),
          '-movflags', '+faststart',
          out
        ],
        job,
        {
          cwd: tmp,
          durationSec: seconds,
          onFraction: (f) => progress('rendering', 70 + f * 30)
        }
      )
      result.video = out
    }

    progress('saving', 100)
    return result
  } catch (err) {
    if (err instanceof Canceled || job.canceled) return { id: req.id, success: false, error: 'Canceled' }
    return { id: req.id, success: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
    await releaseModel()
    giveBack()
  }
}

// ---- wiring ----------------------------------------------------------------------------------------------------

export const SONG_EXTENSIONS = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'wma', 'aiff', 'mp4', 'mkv', 'mov', 'webm', 'avi', 'm4v']

export function setupKaraoke(getWindow: () => BrowserWindow | null): void {
  const send: Send = (channel, payload) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }
  const openDialog = (options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> => {
    const win = getWindow()
    return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options)
  }
  const toResult = async <T extends Record<string, unknown>>(work: () => Promise<T>) => {
    try {
      return { ok: true as const, ...(await work()) }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  }

  ipcMain.handle('karaoke:status', (): KaraokeModelStatus => ({ ready: existsSync(modelPath()), sizeMb: MODEL.sizeMb }))

  ipcMain.handle('karaoke:setup', () =>
    toResult(async () => {
      mkdirSync(join(app.getPath('userData'), 'karaoke'), { recursive: true })
      send('karaoke:setup-progress', { step: 'Downloading the karaoke model…', percent: 0 })
      await downloadVerified(MODEL.url, modelPath(), MODEL.sha256, {}, (percent) =>
        send('karaoke:setup-progress', { step: 'Downloading the karaoke model…', percent })
      )
      return {}
    })
  )

  ipcMain.handle('karaoke:chooseSong', async () => {
    const result = await openDialog({
      title: 'Choose a song',
      properties: ['openFile'],
      filters: [{ name: 'Songs and videos', extensions: SONG_EXTENSIONS }, { name: 'All files', extensions: ['*'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('karaoke:inspect', (_evt, filePath: string) =>
    toResult(async () => {
      if (typeof filePath !== 'string' || !isAbsolute(filePath) || !existsSync(filePath)) throw new Error('The file can’t be found.')
      return { info: await inspectSong(filePath) }
    })
  )

  ipcMain.handle('karaoke:openLyrics', async () => {
    const result = await openDialog({
      title: 'Open lyrics',
      properties: ['openFile'],
      filters: [{ name: 'Lyrics', extensions: ['lrc', 'srt', 'vtt', 'txt'] }, { name: 'All files', extensions: ['*'] }]
    })
    if (result.canceled) return null
    const path = result.filePaths[0]
    try {
      if (statSync(path).size > 1_000_000) return { ok: false as const, error: 'That file is too big to be lyrics.' }
      const bytes = readFileSync(path)
      const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf-8')
      return { ok: true as const, text, name: basename(path) }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('karaoke:findLyrics', (_evt, q: { title: string; artist: string; durationSec: number }) =>
    findLyrics(String(q?.title ?? ''), String(q?.artist ?? ''), Number(q?.durationSec ?? 0))
  )

  ipcMain.handle('karaoke:start', (_evt, req: KaraokeRequest) => {
    if (!req || typeof req.id !== 'string' || jobs.has(req.id)) return
    const job: Job = { canceled: false }
    jobs.set(req.id, job)
    void runKaraoke(req, job, send).then((done) => {
      jobs.delete(req.id)
      send('karaoke:done', done)
    })
  })

  ipcMain.handle('karaoke:cancel', (_evt, id: string) => {
    const job = jobs.get(id)
    if (!job) return
    job.canceled = true
    job.child?.kill()
  })

  app.on('will-quit', () => jobs.forEach((j) => j.child?.kill()))
}

