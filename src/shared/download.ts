import type { AudioFormat, DownloadChoice, PlaylistEntry, VideoContainer } from './types'

/** More than this in one playlist is cut off, so a huge channel can't hang the app. */
export const MAX_PLAYLIST_ITEMS = 500

export const VIDEO_HEIGHTS = [2160, 1440, 1080, 720, 480, 360]

export const VIDEO_CONTAINERS: Array<{ id: VideoContainer; label: string; hint: string }> = [
  {
    id: 'mp4',
    label: 'MP4',
    hint: 'Plays everywhere. H.264 up to 1080p; above that the site only offers VP9/AV1.'
  },
  {
    id: 'mkv',
    label: 'MKV',
    hint: 'Takes any video and audio unchanged, so it always works and keeps the best quality.'
  },
  {
    id: 'webm',
    label: 'WebM',
    hint: 'VP9/AV1 video with Opus or Vorbis audio. Not every site offers these; if one doesn’t, use MKV.'
  },
  {
    id: 'mov',
    label: 'MOV',
    hint: 'H.264 in a QuickTime container, for editors and Apple apps. Limited to what the site offers as H.264.'
  }
]

export const AUDIO_FORMATS: Array<{ id: AudioFormat; label: string; lossy: boolean; hint: string }> = [
  { id: 'mp3', label: 'MP3', lossy: true, hint: 'Plays everywhere.' },
  {
    id: 'wav',
    label: 'WAV (uncompressed)',
    lossy: false,
    hint: 'Uncompressed 16-bit PCM, for editing and DAWs. Big files. A site that only streams compressed audio gives no more quality than that source, just in a bigger file.'
  },
  { id: 'flac', label: 'FLAC (lossless)', lossy: false, hint: 'Lossless and about half the size of WAV.' },
  { id: 'alac', label: 'ALAC (Apple Lossless)', lossy: false, hint: 'Lossless in an .m4a file, for Apple Music.' },
  { id: 'm4a', label: 'M4A (AAC)', lossy: true, hint: 'Small and good. Kept as is when the site already offers M4A.' },
  { id: 'opus', label: 'Opus', lossy: true, hint: 'The best quality per size. Kept as is when the site already offers Opus.' },
  { id: 'vorbis', label: 'OGG Vorbis', lossy: true, hint: 'Open lossy format in an .ogg file.' },
  { id: 'best', label: 'Original (no conversion)', lossy: false, hint: 'The site’s own audio, untouched. The file type depends on the site.' }
]

export const AUDIO_BITRATES = [320, 256, 192, 128, 96]

export const DEFAULT_CHOICE: DownloadChoice = { kind: 'video', container: 'mp4', maxHeight: 1080 }

export function isLossy(format: AudioFormat): boolean {
  return AUDIO_FORMATS.find((f) => f.id === format)?.lossy ?? false
}

const VIDEO_CONTAINER_IDS = new Set<string>(VIDEO_CONTAINERS.map((c) => c.id))
const AUDIO_FORMAT_IDS = new Set<string>(AUDIO_FORMATS.map((f) => f.id))

/** The renderer is not trusted to send sensible values: these end up as yt-dlp arguments. */
export function validateChoice(choice: DownloadChoice | undefined): string | undefined {
  if (!choice || typeof choice !== 'object') return 'Choose what to save.'
  if (choice.kind === 'video') {
    if (!VIDEO_CONTAINER_IDS.has(choice.container)) return 'Choose a video format.'
    if (choice.maxHeight !== null && !VIDEO_HEIGHTS.includes(choice.maxHeight)) return 'Choose a video quality.'
    return undefined
  }
  if (choice.kind === 'audio') {
    if (!AUDIO_FORMAT_IDS.has(choice.format)) return 'Choose an audio format.'
    if (choice.bitrateKbps !== undefined && !AUDIO_BITRATES.includes(choice.bitrateKbps)) {
      return 'Choose an audio quality.'
    }
    return undefined
  }
  return 'Choose what to save.'
}

/** A short name for a choice, shown on each download: "MP4 1080p", "WAV", "MP3 192k". */
export function describeChoice(choice: DownloadChoice): string {
  if (choice.kind === 'video') {
    return `${choice.container.toUpperCase()} ${choice.maxHeight === null ? 'best' : `${choice.maxHeight}p`}`
  }
  const name = choice.format === 'best' ? 'Audio' : choice.format === 'vorbis' ? 'OGG' : choice.format.toUpperCase()
  return choice.bitrateKbps && isLossy(choice.format) ? `${name} ${choice.bitrateKbps}k` : name
}

export interface QualityOption {
  value: number | null
  label: string
}

const QUALITY_LABELS: Record<number, string> = {
  2160: '4K (2160p)',
  1440: '1440p',
  1080: '1080p',
  720: '720p',
  480: '480p',
  360: '360p'
}

/**
 * The quality choices for a video offering these heights. "Best" is always there; a cap only
 * appears if the video has something at or above it (a 720p video isn't offered "4K"). With no
 * heights (a playlist), every cap is offered.
 */
export function qualityOptions(heights?: number[]): QualityOption[] {
  const tallest = heights && heights.length > 0 ? Math.max(...heights) : undefined
  const caps = VIDEO_HEIGHTS.filter((cap) => {
    if (tallest === undefined) return true
    const nextLower = VIDEO_HEIGHTS.filter((x) => x < cap).sort((a, b) => b - a)[0]
    return nextLower === undefined || tallest > nextLower
  })
  return [{ value: null, label: 'Best available' }, ...caps.map((cap) => ({ value: cap, label: QUALITY_LABELS[cap] }))]
}

// ---- playlists --------------------------------------------------------------------------------

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

/** A name that is safe to use as one folder name on any system. */
export function sanitizeFolderName(name: string, fallback = 'Playlist'): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 100)
    .trim()
  if (!cleaned || /^\.+$/.test(cleaned) || RESERVED_NAMES.test(cleaned.split('.')[0])) return fallback
  return cleaned
}

/** "03 - " for the third of 12 items. */
export function indexPrefix(index: number | undefined, width: number | undefined): string {
  if (index === undefined || !Number.isInteger(index) || index < 1) return ''
  const digits = Math.min(Math.max(width ?? 2, String(index).length), 5)
  return `${String(index).padStart(digits, '0')} - `
}

/** Some sites list playlist items without titles; the link's last part makes a readable stand-in. */
export function titleFromUrl(url: string, id: string): string {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean)
    const last = decodeURIComponent(parts[parts.length - 1] ?? '')
    if (last && !/^\d+$/.test(last)) return last.replace(/[-_+]+/g, ' ').trim()
  } catch {
    // Fall through to the id.
  }
  return id ? `Video ${id}` : 'Untitled'
}

/** The YouTube playlist a watch link belongs to, if it names one worth offering. */
export function youtubePlaylistUrl(url: string): string | undefined {
  try {
    const u = new URL(url.trim())
    if (!/(^|\.)youtube\.com$/i.test(u.hostname) && !/^youtu\.be$/i.test(u.hostname)) return undefined
    const list = u.searchParams.get('list')
    // Mixes (RD…) are endless and personal; Watch later and Liked videos (WL, LL) need a login.
    if (!list || !/^[A-Za-z0-9_-]{10,}$/.test(list) || /^RD/.test(list)) return undefined
    return `https://www.youtube.com/playlist?list=${list}`
  } catch {
    return undefined
  }
}

export function formatDuration(totalSec: number | undefined): string {
  if (totalSec === undefined || !Number.isFinite(totalSec)) return ''
  const s = Math.round(totalSec)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function totalDuration(entries: PlaylistEntry[]): number {
  return entries.reduce((sum, e) => sum + (e.durationSec ?? 0), 0)
}
