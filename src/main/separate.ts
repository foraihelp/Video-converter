import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, openSync, writeSync } from 'node:fs'

/** The model works at this rate on fixed 7.8 s pieces; the pieces overlap and are blended. */
export const SAMPLE_RATE = 44100
const SEGMENT = 343_980
const OVERLAP = SEGMENT >> 2
const STRIDE = SEGMENT - OVERLAP

/** Left and right channel. */
export type Stereo = [Float32Array, Float32Array]

export interface Separated {
  vocals: Stereo
  /** Drums, bass and everything else, added together. */
  instrumental: Stereo
}

export class Canceled extends Error {
  constructor() {
    super('Canceled')
  }
}

export interface DecodeRange {
  /** Decode from here (seconds) and for this long; leave the length out to go to the end. */
  startSec?: number
  durationSec?: number
  /** Give back an empty result instead of an error when there is no sound in the range. */
  allowEmpty?: boolean
}

/** Decodes any audio or video file (or part of one) to 44.1 kHz stereo floats. */
export function decodeStereo(
  ffmpegPath: string,
  inputPath: string,
  track: (child: ChildProcess) => void,
  expectedSamples: number,
  range: DecodeRange = {}
): Promise<Stereo> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpegPath,
      [
        '-v', 'error',
        ...(range.startSec ? ['-ss', range.startSec.toFixed(3)] : []),
        '-i', inputPath,
        ...(range.durationSec ? ['-t', range.durationSec.toFixed(3)] : []),
        '-vn', '-map', '0:a:0', '-f', 'f32le', '-ac', '2', '-ar', String(SAMPLE_RATE), '-'
      ],
      { windowsHide: true }
    )
    track(child)
    // The length is known up front, so the samples are written straight into their final place.
    let interleaved = new Float32Array(Math.max(2, Math.ceil(expectedSamples * 1.02) * 2))
    let written = 0 // in floats
    let carry = Buffer.alloc(0)
    let stderr = ''
    child.stderr.setEncoding('utf-8')
    child.stderr.on('data', (d: string) => (stderr += d))
    child.stdout.on('data', (data: Buffer) => {
      const buf = carry.length > 0 ? Buffer.concat([carry, data]) : data
      const usable = buf.length - (buf.length % 4)
      carry = Buffer.from(buf.subarray(usable))
      const floats = usable / 4
      if (written + floats > interleaved.length) {
        const bigger = new Float32Array(Math.max(interleaved.length * 2, written + floats))
        bigger.set(interleaved.subarray(0, written))
        interleaved = bigger
      }
      for (let i = 0; i < floats; i++) interleaved[written + i] = buf.readFloatLE(i * 4)
      written += floats
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (signal || (code !== 0 && code !== null)) {
        reject(new Error(code === null ? 'Canceled' : stderr.trim().split('\n').pop() || 'The song couldn’t be read.'))
        return
      }
      const frames = Math.floor(written / 2)
      if (frames === 0) {
        if (range.allowEmpty) resolve([new Float32Array(0), new Float32Array(0)])
        else reject(new Error('That file has no audio.'))
        return
      }
      const left = new Float32Array(frames)
      const right = new Float32Array(frames)
      for (let i = 0; i < frames; i++) {
        left[i] = interleaved[2 * i]
        right[i] = interleaved[2 * i + 1]
      }
      resolve([left, right])
    })
  })
}

type OrtModule = typeof import('onnxruntime-node')
let ortModule: OrtModule | undefined
let session: { path: string; run: import('onnxruntime-node').InferenceSession } | undefined

async function getSession(modelPath: string): Promise<import('onnxruntime-node').InferenceSession> {
  if (session?.path === modelPath) return session.run
  ortModule ??= await import('onnxruntime-node')
  const run = await ortModule.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    // ONNX Runtime's graph optimiser needs about 4.6 GB while it loads this model, which is more than an
    // ordinary 8 GB PC can spare. With it off the whole job stays near 1.3 GB, at the price of running
    // about a third slower. The memory arena is off too: it would otherwise keep about 5 GB after the
    // first piece of a song.
    graphOptimizationLevel: 'disabled',
    enableCpuMemArena: false
  })
  session = { path: modelPath, run }
  return run
}

/** Lets go of the model (about 400 MB of memory) once a job is over. */
export async function releaseModel(): Promise<void> {
  const old = session
  session = undefined
  try {
    await old?.run.release()
  } catch {
    // Nothing useful to do if it was already gone.
  }
}

/**
 * Only one song can be separated at a time (the model is loaded once and is large). Returns a
 * function that gives the slot back, or null when another job already has it.
 */
let separating = false
export function claimSeparator(): (() => void) | null {
  if (separating) return null
  separating = true
  return () => {
    separating = false
  }
}

/** The model's four parts, in the order it returns them, each with a left and a right channel. */
const STEM_CHANNELS = 8

/**
 * Splits a song with the Demucs model and mixes the parts straight into `routes.length` output
 * channels: output o is the sum of every stem channel k times `routes[o][k]`, where k is
 * stem × 2 + channel and the stems are drums, bass, other, voice. Works through the song in
 * overlapping pieces and fades neighbours into each other so the joins can't be heard.
 */
export async function separateRouted(
  modelPath: string,
  mix: Stereo,
  routes: number[][],
  onFraction: (fraction: number) => void,
  isCanceled: () => boolean
): Promise<Float32Array[]> {
  const total = mix[0].length
  const ort = (ortModule ??= await import('onnxruntime-node'))
  const model = await getSession(modelPath)

  const outputs = routes.map(() => new Float32Array(total))
  // Only the stem channels an output actually uses are visited.
  const sources = routes.map((row) => Int32Array.from(row.flatMap((g, k) => (g !== 0 ? [k] : []))))
  const gains = routes.map((row) => Float32Array.from(row.filter((g) => g !== 0)))
  if (routes.some((row) => row.length !== STEM_CHANNELS)) throw new Error('Each route needs one gain per stem channel.')
  const weight = new Float32Array(total)
  const pieces = Math.max(1, Math.ceil((total - OVERLAP) / STRIDE))

  for (let piece = 0; piece < pieces; piece++) {
    if (isCanceled()) throw new Canceled()
    const start = piece * STRIDE
    const end = Math.min(start + SEGMENT, total)
    const length = end - start

    const input = new Float32Array(2 * SEGMENT) // the tail of the last piece stays silent
    input.set(mix[0].subarray(start, end), 0)
    input.set(mix[1].subarray(start, end), SEGMENT)
    const result = await model.run({ mix: new ort.Tensor('float32', input, [1, 2, SEGMENT]) })
    const stems = result.stems.data as Float32Array // [1 song, 4 stems, 2 channels, SEGMENT]

    const first = piece === 0
    const last = piece === pieces - 1
    for (let i = 0; i < length; i++) {
      // Fade in over the overlap with the piece before, and out into the one after.
      let w = 1
      if (!first && i < OVERLAP) w = i / (OVERLAP - 1)
      if (!last && i >= SEGMENT - OVERLAP) w = Math.min(w, (SEGMENT - 1 - i) / (OVERLAP - 1))
      weight[start + i] += w
      for (let o = 0; o < outputs.length; o++) {
        const from = sources[o]
        const g = gains[o]
        let sum = 0
        for (let t = 0; t < from.length; t++) sum += stems[from[t] * SEGMENT + i] * g[t]
        outputs[o][start + i] += sum * w
      }
    }
    onFraction((piece + 1) / pieces)
  }

  for (const out of outputs) {
    for (let i = 0; i < total; i++) out[i] *= weight[i] > 1e-6 ? 1 / weight[i] : 0
  }
  return outputs
}

// Karaoke wants the singing, and the music without it (drums + bass + the rest).
const KARAOKE_ROUTES: number[][] = [
  [0, 0, 0, 0, 0, 0, 1, 0], // singing, left
  [0, 0, 0, 0, 0, 0, 0, 1], // singing, right
  [1, 0, 1, 0, 1, 0, 0, 0], // music, left
  [0, 1, 0, 1, 0, 1, 0, 0] // music, right
]

/** Splits a song into the singing and everything else. */
export async function separate(
  modelPath: string,
  mix: Stereo,
  onFraction: (fraction: number) => void,
  isCanceled: () => boolean
): Promise<Separated> {
  const [vl, vr, il, ir] = await separateRouted(modelPath, mix, KARAOKE_ROUTES, onFraction, isCanceled)
  return { vocals: [vl, vr], instrumental: [il, ir] }
}

/** How loud the singing is, in short steps of time: used to find where the voice is. */
export function loudnessOverTime(channels: Stereo, frameSec: number): Float32Array {
  const frame = Math.max(1, Math.round(SAMPLE_RATE * frameSec))
  const count = Math.ceil(channels[0].length / frame)
  const out = new Float32Array(count)
  for (let f = 0; f < count; f++) {
    const from = f * frame
    const to = Math.min(from + frame, channels[0].length)
    let sum = 0
    for (let i = from; i < to; i++) {
      const mono = (channels[0][i] + channels[1][i]) * 0.5
      sum += mono * mono
    }
    out[f] = Math.sqrt(sum / Math.max(1, to - from))
  }
  return out
}

/**
 * Writes channels as raw 32-bit floats (left, right, left, right…) for ffmpeg to read, adding
 * `extra` scaled by its gain when a second signal is to be mixed in. A mix that would clip is turned
 * down as a whole. `baseGain` then changes the loudness of `base` alone; anything it pushes over full
 * scale is left for a limiter in ffmpeg.
 */
export function writeInterleaved(
  path: string,
  base: Stereo,
  extra?: { channels: Stereo; gain: number },
  baseGain = 1
): void {
  const fd = openSync(path, 'w')
  try {
    const total = base[0].length
    const block = 1 << 18
    const buf = Buffer.alloc(block * 2 * 4)
    // A mix that would clip is turned down as a whole rather than distorted.
    let peak = 0
    for (let i = 0; i < total; i++) {
      for (let ch = 0; ch < 2; ch++) {
        const v = Math.abs(base[ch][i] + (extra ? extra.channels[ch][i] * extra.gain : 0))
        if (v > peak) peak = v
      }
    }
    const scale = peak > 0.99 ? 0.99 / peak : 1
    for (let from = 0; from < total; from += block) {
      const to = Math.min(from + block, total)
      let o = 0
      for (let i = from; i < to; i++) {
        for (let ch = 0; ch < 2; ch++) {
          const v = (base[ch][i] * baseGain + (extra ? extra.channels[ch][i] * extra.gain : 0)) * scale
          buf.writeFloatLE(v, o)
          o += 4
        }
      }
      writeSync(fd, buf, 0, o)
    }
  } finally {
    closeSync(fd)
  }
}
