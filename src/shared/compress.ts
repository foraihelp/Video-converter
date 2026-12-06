import { RESIZE_PRESETS } from './compose'
import type { CompressLevel, CompressSettings, ConvertOptions } from './types'

export const DEFAULT_COMPRESS: CompressSettings = {
  goal: 'quality',
  level: 'balanced',
  targetMB: 25,
  codec: 'h264',
  maxHeight: null,
  audioKbps: 128
}

export const COMPRESS_LEVELS: Array<{ id: CompressLevel; label: string; hint: string }> = [
  { id: 'high', label: 'High quality', hint: 'Looks like the original. Typically 40–60% smaller.' },
  { id: 'balanced', label: 'Balanced', hint: 'Hard to tell from the original. Typically 60–80% smaller.' },
  { id: 'small', label: 'Small file', hint: 'Some softness in busy scenes. Typically 80–90% smaller.' }
]

/** x264 and x265 use different scales: the same number does not mean the same quality. */
export const COMPRESS_CRF: Record<CompressSettings['codec'], Record<CompressLevel, number>> = {
  h264: { high: 21, balanced: 24, small: 28 },
  h265: { high: 24, balanced: 27, small: 31 }
}

export const COMPRESS_CODECS: Array<{ id: CompressSettings['codec']; label: string; hint: string }> = [
  { id: 'h264', label: 'H.264', hint: 'Plays on everything: phones, TVs, browsers, social sites.' },
  { id: 'h265', label: 'H.265 (HEVC)', hint: 'About 30–40% smaller than H.264 at the same quality, but older devices and some sites can’t play it.' }
]

/** Common limits people need to fit under. */
export const SIZE_SHORTCUTS: Array<{ mb: number; label: string }> = [
  { mb: 10, label: '10 MB' },
  { mb: 25, label: '25 MB (Discord, email)' },
  { mb: 50, label: '50 MB' },
  { mb: 100, label: '100 MB' },
  { mb: 500, label: '500 MB' }
]

/**
 * How much of the source's own video bitrate each level may use at most. A file that was already
 * squeezed hard (a downloaded video, a phone clip) would otherwise come out bigger at a fixed quality.
 */
export const COMPRESS_CAP: Record<CompressLevel, number> = { high: 0.85, balanced: 0.65, small: 0.45 }
const MIN_CAP_KBPS = 64

export const COMPRESS_AUDIO_KBPS = [192, 128, 96, 64, 0]
export const COMPRESS_HEIGHTS = RESIZE_PRESETS.filter((h) => h <= 1440)

export const MIN_TARGET_MB = 1
export const MAX_TARGET_MB = 20_000

/** Problems with the settings themselves (not with a particular video). */
export function validateCompress(c: CompressSettings | undefined): string | undefined {
  if (!c || typeof c !== 'object') return 'Choose how to compress.'
  if (c.goal !== 'quality' && c.goal !== 'size') return 'Choose how to compress.'
  if (!COMPRESS_LEVELS.some((l) => l.id === c.level)) return 'Choose a quality level.'
  if (c.codec !== 'h264' && c.codec !== 'h265') return 'Choose H.264 or H.265.'
  if (!COMPRESS_AUDIO_KBPS.includes(c.audioKbps)) return 'Choose an audio quality.'
  if (c.maxHeight !== null && !COMPRESS_HEIGHTS.includes(c.maxHeight)) return 'Choose a picture size.'
  if (c.goal === 'size') {
    if (!Number.isFinite(c.targetMB) || c.targetMB < MIN_TARGET_MB || c.targetMB > MAX_TARGET_MB) {
      return `Enter a file size between ${MIN_TARGET_MB} and ${MAX_TARGET_MB.toLocaleString('en-US')} MB.`
    }
  }
  return undefined
}

/** The least video bitrate that still gives a watchable picture. Below this the target is refused. */
export const MIN_VIDEO_KBPS = 80

/** Room kept for the container's own bookkeeping and for the encoder missing its aim a little. */
const SIZE_HEADROOM = 0.94

export function videoKbpsForTarget(targetMB: number, durationSec: number, audioKbps: number): number {
  const totalKbit = targetMB * 8000 * SIZE_HEADROOM
  return Math.floor(totalKbit / Math.max(0.1, durationSec) - audioKbps)
}

function formatLength(sec: number): string {
  const s = Math.round(sec)
  const m = Math.floor(s / 60)
  return m > 0 ? `${m} min ${s % 60} s` : `${s} s`
}

export interface CompressSource {
  /** Length of what will be written (after any trim). */
  durationSec: number
  width?: number
  height?: number
  hasAudio: boolean
  /** The source picture's bitrate in kbps, if known. */
  videoKbps?: number
}

export type ResolvedCompress = { options: ConvertOptions } | { error: string }

/**
 * Turns a 'compress' job into an ordinary re-encode job: picks the codec, quality or bitrate,
 * picture size and audio for this particular video. Everything after this is the normal pipeline.
 */
export function resolveCompress(options: ConvertOptions, source: CompressSource): ResolvedCompress {
  const c = options.compress
  const problem = validateCompress(c)
  if (problem || !c) return { error: problem ?? 'Choose how to compress.' }
  if (options.container !== 'mp4' && options.container !== 'mkv') return { error: 'Compress saves an MP4 or an MKV file.' }

  const audioKbps = source.hasAudio ? c.audioKbps : 0
  let abrKbps: number | undefined
  if (c.goal === 'size') {
    if (!(source.durationSec > 0)) return { error: 'Couldn’t read this video’s length, which a target file size needs.' }
    abrKbps = videoKbpsForTarget(c.targetMB, source.durationSec, audioKbps)
    if (abrKbps < MIN_VIDEO_KBPS) {
      return {
        error: `${c.targetMB} MB is too small for ${formatLength(source.durationSec)} of video. Choose a bigger size${audioKbps > 0 ? ', or lower the audio quality' : ''}.`
      }
    }
  }

  // Bring a big picture down to the chosen size, but never blow a small one up, and leave a
  // resize the user chose themselves alone.
  let effects = options.effects
  const shorter = source.width && source.height ? Math.min(source.width, source.height) : undefined
  if (c.maxHeight !== null && shorter !== undefined && shorter > c.maxHeight && effects.resize.mode === 'original') {
    effects = { ...effects, resize: { ...effects.resize, mode: 'preset', preset: c.maxHeight } }
  }

  return {
    options: {
      ...options,
      processingMode: 'reencode',
      codec: c.codec,
      crf: c.goal === 'quality' ? COMPRESS_CRF[c.codec][c.level] : undefined,
      includeAlpha: false,
      preserveTimecode: false,
      audioCodec: audioKbps > 0 ? 'aac' : 'none',
      audioBitrateKbps: audioKbps > 0 ? audioKbps : undefined,
      effects,
      tuning: {
        abrKbps,
        capKbps:
          c.goal === 'quality' && source.videoKbps
            ? Math.max(MIN_CAP_KBPS, Math.round(source.videoKbps * COMPRESS_CAP[c.level]))
            : undefined,
        preset: 'medium',
        // 8-bit video plays on far more devices than the 10-bit H.265 the Convert mode uses.
        pixFmt: 'yuv420p',
        faststart: options.container === 'mp4'
      }
    }
  }
}

/** "12.4 MB → 3.1 MB (75% smaller)", for a finished file. */
export function describeSavings(inputBytes: number | undefined, outputBytes: number | undefined): string | undefined {
  if (!inputBytes || !outputBytes || inputBytes <= 0 || outputBytes <= 0) return undefined
  const size = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)
  const change = Math.round((1 - outputBytes / inputBytes) * 100)
  const tail = change > 0 ? ` (${change}% smaller)` : change < 0 ? ` (${-change}% bigger)` : ''
  return `${size(inputBytes)} → ${size(outputBytes)}${tail}`
}
