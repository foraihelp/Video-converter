// Turns a stereo song into a surround or headphone-3D mix. The song is first split into drums,
// bass, instruments and voice (see separate.ts); this file decides where each of them sits and
// does the sound maths. It is plain TypeScript with no Electron or Node parts so it can be tested.
//
// This is NOT Dolby Atmos. Atmos is object based and needs Dolby's licensed encoder. What this
// makes is an ordinary 5.1 surround mix and a binaural ("3D") stereo mix for headphones.

import type { SpatialStyle, SpatialVideoContainer } from './types'

export const SPATIAL_STYLES: Record<SpatialStyle, { label: string; blurb: string; rear: number }> = {
  stage: {
    label: 'Front stage',
    blurb: 'Like a front-row seat: the band is in front of you, with a little air behind.',
    rear: 0.25
  },
  immersive: {
    label: 'Immersive',
    blurb: 'You are in the room with the band. The singer stays in front, the instruments wrap round.',
    rear: 0.6
  },
  around: {
    label: 'Around you',
    blurb: 'The instruments surround you and the singer stays in front. The strongest effect.',
    rear: 1
  }
}

/** The five speakers and the bass channel, in the order a 5.1 file stores them. */
export const BED = { FL: 0, FR: 1, FC: 2, LFE: 3, BL: 4, BR: 5 } as const
export const BED_CHANNELS = 6

/** The separator's output as the router reads it: stem × 2 + channel (0 = left, 1 = right). */
export const STEM = { drums: 0, bass: 1, other: 2, vocals: 3 } as const
export const STEM_INPUTS = 8

/**
 * Where each separated part goes. Row = the surround channel, column = stem × 2 + channel.
 * `rear` (0 to 1) is how much of the music is moved behind the listener.
 */
export function spatialGains(rear: number): number[][] {
  const a = Math.min(1, Math.max(0, rear))
  const g = Array.from({ length: BED_CHANNELS }, () => new Array<number>(STEM_INPUTS).fill(0))
  const put = (out: number, stem: number, left: number, right: number): void => {
    g[out][stem * 2] += left
    g[out][stem * 2 + 1] += right
  }

  // The singer: mostly the centre speaker, with the stereo width kept in front, and a trace behind.
  put(BED.FC, STEM.vocals, 0.35, 0.35)
  put(BED.FL, STEM.vocals, 0.45, 0)
  put(BED.FR, STEM.vocals, 0, 0.45)
  put(BED.BL, STEM.vocals, 0.22 * a, 0)
  put(BED.BR, STEM.vocals, 0, 0.22 * a)

  // Drums: wide in front, with the room sound behind and the kick in the bass channel.
  put(BED.FL, STEM.drums, 0.8, 0)
  put(BED.FR, STEM.drums, 0, 0.8)
  put(BED.FC, STEM.drums, 0.12, 0.12)
  put(BED.LFE, STEM.drums, 0.08, 0.08)
  put(BED.BL, STEM.drums, 0.5 * a, 0)
  put(BED.BR, STEM.drums, 0, 0.5 * a)

  // Bass stays in the fronts so it still plays on systems without a subwoofer.
  put(BED.FL, STEM.bass, 0.35, 0)
  put(BED.FR, STEM.bass, 0, 0.35)
  put(BED.FC, STEM.bass, 0.3, 0.3)
  put(BED.LFE, STEM.bass, 0.2, 0.2)

  // Guitars, keys, strings and the rest: the left side moves back-left, the right back-right.
  put(BED.FL, STEM.other, 0.9 - 0.45 * a, 0)
  put(BED.FR, STEM.other, 0, 0.9 - 0.45 * a)
  put(BED.FC, STEM.other, 0.1 * (1 - a), 0.1 * (1 - a))
  put(BED.BL, STEM.other, 0.1 + 0.8 * a, 0)
  put(BED.BR, STEM.other, 0, 0.1 + 0.8 * a)

  return g
}

// ---- tidying the surround channels ------------------------------------------------------------

/** A fourth-order low-pass, run over the signal in place. */
export function lowpassInPlace(x: Float32Array, cutoffHz: number, sampleRate: number): void {
  const w0 = (2 * Math.PI * cutoffHz) / sampleRate
  const cos = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2)
  const a0 = 1 + alpha
  const b0 = (1 - cos) / 2 / a0
  const b1 = (1 - cos) / a0
  const b2 = b0
  const a1 = (-2 * cos) / a0
  const a2 = (1 - alpha) / a0
  for (let pass = 0; pass < 2; pass++) {
    let x1 = 0
    let x2 = 0
    let y1 = 0
    let y2 = 0
    for (let i = 0; i < x.length; i++) {
      const v = x[i]
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1
      x1 = v
      y2 = y1
      y1 = y
      x[i] = y
    }
  }
}

function delayInPlace(x: Float32Array, samples: number): void {
  if (samples <= 0 || samples >= x.length) return
  x.copyWithin(samples, 0, x.length - samples)
  x.fill(0, 0, samples)
}

/**
 * Finishes the surround bed: the bass channel keeps only the low notes, and the rear speakers
 * play a few milliseconds late. That small delay keeps voices and drums sounding like they come
 * from the front while the rear speakers still add the feeling of being inside the room.
 */
export function finishBed(bed: Float32Array[], sampleRate: number): void {
  lowpassInPlace(bed[BED.LFE], 120, sampleRate)
  delayInPlace(bed[BED.BL], Math.round(sampleRate * 0.015))
  delayInPlace(bed[BED.BR], Math.round(sampleRate * 0.0175))
}

// ---- headphones --------------------------------------------------------------------------------

/** Where the five speakers are heard to be: degrees from straight ahead, negative = left. */
const SPEAKER_ANGLE = { [BED.FL]: -30, [BED.FR]: 30, [BED.FC]: 0, [BED.BL]: -115, [BED.BR]: 115 } as const

const HEAD_RADIUS_OVER_SPEED = 0.0875 / 343

interface EarPath {
  /** Extra travel time to this ear, in samples. */
  delay: number
  gain: number
  /** One-pole smoothing coefficients (0 = off): the head's shadow and the ear's shadow for sounds behind. */
  shadow: number
  behind: number
}

const onePole = (cutoffHz: number, sampleRate: number): number => 1 - Math.exp((-2 * Math.PI * cutoffHz) / sampleRate)

/**
 * What a speaker at this angle does to the sound on its way to one ear, using a simple model of a
 * head: the far ear hears it a fraction of a millisecond later, quieter and duller, and sounds
 * from behind lose some of their brightness. It is a generic head, not the listener's own.
 */
function earPath(angleDeg: number, ear: 'left' | 'right', sampleRate: number): EarPath {
  const theta = (angleDeg * Math.PI) / 180
  const side = Math.sin(theta) // -1 = left, +1 = right
  const toward = ear === 'right' ? side : -side // > 0: this ear faces the speaker
  const lateral = Math.asin(Math.abs(side))
  const itd = HEAD_RADIUS_OVER_SPEED * (lateral + Math.sin(lateral))
  const far = toward < 0
  const exposure = Math.abs(side)
  const behindness = Math.max(0, -Math.cos(theta))
  return {
    delay: far ? itd * sampleRate : 0,
    gain: Math.pow(10, (far ? -4.5 * exposure : 1.5 * exposure) / 20),
    shadow: far && exposure > 0.02 ? onePole(18000 * Math.pow(0.1, exposure), sampleRate) : 0,
    behind: behindness > 0.02 ? onePole(12000 * Math.pow(0.25, behindness), sampleRate) : 0
  }
}

const CHUNK = 1 << 20
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

async function addPath(src: Float32Array, dst: Float32Array, path: EarPath, gain: number, isCanceled: () => boolean): Promise<void> {
  const whole = Math.floor(path.delay)
  const frac = path.delay - whole
  const total = src.length
  let s1 = 0
  let s2 = 0
  let s3 = 0
  const g = path.gain * gain
  for (let from = 0; from < total; from += CHUNK) {
    if (isCanceled()) throw new Error('Canceled')
    const to = Math.min(from + CHUNK, total)
    for (let i = from; i < to; i++) {
      const j = i - whole
      let x = j >= 0 ? src[j] : 0
      if (frac > 0) x = x * (1 - frac) + (j > 0 ? src[j - 1] : 0) * frac
      if (path.shadow > 0) {
        s1 += path.shadow * (x - s1)
        x = s1
      }
      if (path.behind > 0) {
        // Twice, for the steeper dulling that the ear's folds give to sounds from behind.
        s2 += path.behind * (x - s2)
        s3 += path.behind * (s2 - s3)
        x = s3
      }
      dst[i] += x * g
    }
    await yieldToEventLoop()
  }
}

/** A few faint echoes, as a room has, so the sound is heard around the head and not inside it. */
function addRoom(left: Float32Array, right: Float32Array, sampleRate: number): void {
  const ms = (t: number): number => Math.round((t / 1000) * sampleRate)
  const toLeft = [
    { from: right, delay: ms(11.3), gain: 0.14 },
    { from: left, delay: ms(23.1), gain: 0.09 },
    { from: right, delay: ms(37.7), gain: 0.07 }
  ]
  const toRight = [
    { from: left, delay: ms(13.7), gain: 0.14 },
    { from: right, delay: ms(27.9), gain: 0.09 },
    { from: left, delay: ms(41.3), gain: 0.07 }
  ]
  // Working from the end to the start means every echo reads samples that are not yet changed.
  for (let i = left.length - 1; i >= 0; i--) {
    let l = left[i]
    let r = right[i]
    for (const t of toLeft) if (i >= t.delay) l += t.from[i - t.delay] * t.gain
    for (const t of toRight) if (i >= t.delay) r += t.from[i - t.delay] * t.gain
    left[i] = l
    right[i] = r
  }
}

/** Folds the surround bed down to two channels that give a sense of space on ordinary headphones. */
export async function binauralize(
  bed: Float32Array[],
  sampleRate: number,
  isCanceled: () => boolean = () => false
): Promise<[Float32Array, Float32Array]> {
  const total = bed[0].length
  const left = new Float32Array(total)
  const right = new Float32Array(total)
  for (const [channel, angle] of Object.entries(SPEAKER_ANGLE)) {
    const src = bed[Number(channel)]
    await addPath(src, left, earPath(angle, 'left', sampleRate), 1, isCanceled)
    await addPath(src, right, earPath(angle, 'right', sampleRate), 1, isCanceled)
  }
  // The bass channel has no direction: it plays in both ears.
  const bass = bed[BED.LFE]
  for (let i = 0; i < total; i++) {
    left[i] += bass[i] * 1.25
    right[i] += bass[i] * 1.25
  }
  addRoom(left, right, sampleRate)
  return [left, right]
}

// ---- loudness ----------------------------------------------------------------------------------

/** Total energy of some channels: used to keep the new mix as loud as the original. */
export function energyOf(channels: Float32Array[]): number {
  let sum = 0
  for (const c of channels) for (let i = 0; i < c.length; i++) sum += c[i] * c[i]
  return sum
}

const KNEE = 0.85
/** Nothing goes above this, which leaves room for the small overshoots that compressing to MP3 or AAC adds. */
const CEILING = 0.98

/** Peaks above the knee are rounded off smoothly instead of being cut. */
export function soften(v: number): number {
  const a = Math.abs(v)
  if (a <= KNEE) return v
  const y = KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE))
  return v < 0 ? -y : y
}

// ---- long files, in pieces ------------------------------------------------------------------------

export interface Chunk {
  /** Where the piece starts in the file, and how long it is, in seconds. */
  startSec: number
  lengthSec: number
}

/**
 * Splits a long file into pieces that are processed one after another, so a film needs no more
 * memory than a song. Neighbouring pieces overlap by `overlapSec` and are faded into each other.
 * The last piece always runs to the end of the file.
 */
export function planChunks(durationSec: number, windowSec: number, overlapSec: number): Chunk[] {
  const stride = windowSec - overlapSec
  if (!(durationSec > 0) || !(stride > 0)) return []
  const chunks: Chunk[] = [{ startSec: 0, lengthSec: Math.min(windowSec, durationSec) }]
  for (let start = 0; start + windowSec < durationSec; ) {
    start += stride
    chunks.push({ startSec: start, lengthSec: Math.min(windowSec, durationSec - start) })
  }
  return chunks
}

// ---- video files ---------------------------------------------------------------------------------------

/** Sound a plain MP4 file can hold everywhere. The rest (DTS, FLAC, WAV) goes in MKV. */
const MP4_AUDIO = new Set(['aac', 'mp3', 'ac3', 'eac3'])
const MP4_VIDEO = new Set(['h264', 'hevc', 'av1', 'mpeg4', 'vp9'])

/** The codec name each sound format ends up as inside a video file. */
export const SOUND_CODEC = {
  wav: 'pcm_s24le',
  flac: 'flac',
  mp3: 'mp3',
  m4a: 'aac',
  eac3: 'eac3',
  ac3: 'ac3',
  dts: 'dts'
} as const

/** Which file type a video with the new sound gets, or why the chosen one can't hold it. */
export function videoContainerFor(
  choice: SpatialVideoContainer,
  videoCodec: string | undefined,
  soundCodecs: string[]
): { container: 'mkv' | 'mp4' } | { error: string } {
  const mp4Audio = soundCodecs.every((c) => MP4_AUDIO.has(c))
  const mp4Video = !videoCodec || MP4_VIDEO.has(videoCodec)
  if (choice === 'mkv') return { container: 'mkv' }
  if (choice === 'mp4') {
    if (!mp4Audio) return { error: 'MP4 can’t hold that sound format (DTS, FLAC and WAV need MKV). Choose MKV or another format.' }
    if (!mp4Video) return { error: `MP4 can’t hold this video’s picture (${videoCodec}). Choose MKV.` }
    return { container: 'mp4' }
  }
  return { container: mp4Audio && mp4Video ? 'mp4' : 'mkv' }
}
