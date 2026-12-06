import { app, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { basename, extname, isAbsolute, join } from 'node:path'
import { getFfmpegPath } from './ffmpegPaths'
import { inspectSong, modelPath, runFfmpeg, safeName, uniquePath, type Job } from './karaoke'
import { Canceled, claimSeparator, decodeStereo, releaseModel, SAMPLE_RATE, separateRouted } from './separate'
import {
  BED_CHANNELS,
  binauralize,
  energyOf,
  finishBed,
  planChunks,
  soften,
  SOUND_CODEC,
  SPATIAL_STYLES,
  spatialGains,
  videoContainerFor
} from '../shared/spatial'
import type {
  HeadphoneFormat,
  SpatialDone,
  SpatialProgress,
  SpatialRequest,
  SurroundFormat
} from '../shared/types'

// A file is processed in pieces of this length that overlap a little and are faded into each other,
// so a film needs no more memory than a song. The environment settings exist for testing only.
const WINDOW_SEC = Number(process.env.VC_SPATIAL_WINDOW_SEC) || 120
const OVERLAP_SEC = Number(process.env.VC_SPATIAL_OVERLAP_SEC) || 4

const HEADPHONE_ENCODERS: Record<HeadphoneFormat, { ext: string; args: string[] }> = {
  wav: { ext: 'wav', args: ['-c:a', 'pcm_s24le'] },
  flac: { ext: 'flac', args: ['-c:a', 'flac'] },
  mp3: { ext: 'mp3', args: ['-c:a', 'libmp3lame', '-b:a', '320k'] },
  m4a: { ext: 'm4a', args: ['-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart'] }
}

// Dolby and DTS formats play at 48 kHz in cinema and TV equipment, so they are made at 48 kHz.
// Their raw files carry no tags. FFmpeg's DTS encoder is still marked experimental, which is
// what `-strict -2` accepts; it only takes the 5.1(side) arrangement of the same six speakers.
const SURROUND_ENCODERS: Record<SurroundFormat, { ext: string; layout: string; args: string[]; tags: boolean }> = {
  eac3: { ext: 'eac3', layout: '5.1', args: ['-ar', '48000', '-c:a', 'eac3', '-b:a', '768k'], tags: false },
  ac3: { ext: 'ac3', layout: '5.1', args: ['-ar', '48000', '-c:a', 'ac3', '-b:a', '640k'], tags: false },
  dts: { ext: 'dts', layout: '5.1(side)', args: ['-ar', '48000', '-strict', '-2', '-c:a', 'dca', '-b:a', '1509k'], tags: false },
  flac: { ext: 'flac', layout: '5.1', args: ['-c:a', 'flac'], tags: true },
  wav: { ext: 'wav', layout: '5.1', args: ['-c:a', 'pcm_s24le'], tags: false }
}

const SURROUND_NAME: Record<SurroundFormat, string> = {
  eac3: 'Dolby Digital Plus 5.1',
  ac3: 'Dolby Digital 5.1',
  dts: 'DTS 5.1',
  flac: 'FLAC 5.1',
  wav: 'WAV 5.1'
}

type Send = (channel: string, payload: unknown) => void

function validate(req: SpatialRequest): string | undefined {
  if (!req || typeof req !== 'object') return 'Nothing to make.'
  if (typeof req.inputPath !== 'string' || !isAbsolute(req.inputPath) || !existsSync(req.inputPath)) {
    return 'The file can’t be found.'
  }
  if (typeof req.outputDir !== 'string' || !isAbsolute(req.outputDir) || !existsSync(req.outputDir)) {
    return 'The save folder no longer exists.'
  }
  if (!req.makeHeadphone && !req.makeSurround) return 'Choose which sound to make.'
  if (!req.saveAudioFiles && !req.makeVideo) return 'Choose how to save it: sound files, a video, or both.'
  if (!(req.style in SPATIAL_STYLES)) return 'Choose a style.'
  if (req.makeHeadphone && !(req.headphoneFormat in HEADPHONE_ENCODERS)) return 'Choose a format for the headphone sound.'
  if (req.makeSurround && !(req.surroundFormat in SURROUND_ENCODERS)) return 'Choose a format for the surround sound.'
  if (req.makeVideo && !['auto', 'mkv', 'mp4'].includes(req.videoContainer)) return 'Choose a video file type.'
  return undefined
}

// ---- encoders that are fed while the song is being worked on ------------------------------------------

interface Encoder {
  /** Appends frames [from, to) of the channels. Peaks are rounded off on the way. */
  write(channels: Float32Array[], from: number, to: number): Promise<void>
  finish(): Promise<void>
  abort(): void
}

/** Starts ffmpeg reading raw 32-bit float sound from its standard input. */
function startEncoder(inputArgs: string[], outputArgs: string[], channelCount: number, job: Job): Encoder {
  const child: ChildProcess = spawn(getFfmpegPath(), ['-v', 'error', '-y', ...inputArgs, '-i', 'pipe:0', ...outputArgs], {
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'pipe']
  })
  let stderr = ''
  child.stderr?.setEncoding('utf-8')
  child.stderr?.on('data', (d: string) => (stderr += d))
  const finished = new Promise<void>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => {
      if (job.canceled) reject(new Canceled())
      else if (code === 0) resolve()
      else reject(new Error(stderr.trim().split('\n').slice(-3).join(' ') || 'The encoder stopped.'))
    })
  })
  finished.catch(() => undefined) // reported where it is awaited
  const stdin = child.stdin!
  stdin.on('error', () => undefined) // an encoder that died shows up through `finished`

  return {
    async write(channels, from, to) {
      const frames = 1 << 15
      for (let start = from; start < to; start += frames) {
        const end = Math.min(start + frames, to)
        const buf = Buffer.allocUnsafe((end - start) * channelCount * 4)
        let o = 0
        for (let i = start; i < end; i++) {
          for (let ch = 0; ch < channelCount; ch++) {
            buf.writeFloatLE(soften(channels[ch][i]), o)
            o += 4
          }
        }
        if (child.exitCode !== null) await finished // it has stopped: this throws what went wrong
        if (!stdin.write(buf)) {
          await Promise.race([new Promise<void>((resolve) => stdin.once('drain', resolve)), finished.then(undefined, undefined)])
        }
      }
    },
    finish() {
      stdin.end()
      return finished
    },
    abort() {
      child.kill()
    }
  }
}

/** One of the two results, with the last moments of the previous piece kept back to fade into the next. */
interface Lane {
  encoder: Encoder
  carry: Float32Array[] | null
}

/** Scales the channels so that, together, they have this much energy. */
function scaleToEnergy(channels: Float32Array[], target: number): void {
  const own = energyOf(channels)
  if (!(own > 0) || !(target > 0)) return
  const gain = Math.sqrt(target / own)
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= gain
}

/**
 * Sends a piece to its encoder. The start of the piece overlaps the end of the one before, so the
 * two are blended; the end is kept back until the next piece arrives (or sent now for the last).
 */
async function emit(lane: Lane, piece: Float32Array[], last: boolean, overlap: number): Promise<void> {
  const length = piece[0].length
  if (lane.carry) {
    const n = Math.min(lane.carry[0].length, length)
    for (let ch = 0; ch < piece.length; ch++) {
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n
        piece[ch][i] = lane.carry[ch][i] * (1 - t) + piece[ch][i] * t
      }
    }
    lane.carry = null
  }
  if (last || length <= overlap) {
    await lane.encoder.write(piece, 0, length)
    return
  }
  await lane.encoder.write(piece, 0, length - overlap)
  lane.carry = piece.map((c) => c.slice(length - overlap, length))
}

// ---- the job ------------------------------------------------------------------------------------------------

async function runSpatial(req: SpatialRequest, job: Job, send: Send): Promise<SpatialDone> {
  const invalid = validate(req)
  if (invalid) return { id: req.id, success: false, error: invalid }
  if (!existsSync(modelPath())) return { id: req.id, success: false, error: 'The model isn’t set up yet.' }
  const giveBack = claimSeparator()
  if (!giveBack) return { id: req.id, success: false, error: 'Another song is being processed. Wait for it to finish, then try again.' }

  const progress = (stage: SpatialProgress['stage'], percent: number): void =>
    send('spatial:progress', { id: req.id, stage, percent: Math.round(Math.min(100, percent)) } satisfies SpatialProgress)

  const tmp = join(app.getPath('temp'), `vc-spatial-${req.id.replace(/[^\w-]/g, '')}`)
  const encoders: Encoder[] = []
  const created: string[] = []
  let succeeded = false
  try {
    mkdirSync(tmp, { recursive: true })
    const song = await inspectSong(req.inputPath)
    if (!(song.durationSec > 0)) return { id: req.id, success: false, error: 'The length of that file can’t be read.' }
    if (req.makeVideo && !song.hasVideo) return { id: req.id, success: false, error: 'That file has no picture, so it can’t be saved as a video.' }

    const sounds: Array<{ codec: string; title: string }> = []
    if (req.makeHeadphone) sounds.push({ codec: SOUND_CODEC[req.headphoneFormat], title: '3D headphones' })
    if (req.makeSurround) sounds.push({ codec: SOUND_CODEC[req.surroundFormat], title: SURROUND_NAME[req.surroundFormat] })
    let container: 'mkv' | 'mp4' = 'mkv'
    if (req.makeVideo) {
      const chosen = videoContainerFor(req.videoContainer, song.videoCodec, sounds.map((s) => s.codec))
      if ('error' in chosen) return { id: req.id, success: false, error: chosen.error }
      container = chosen.container
    }

    const title = req.title.trim()
    const artist = req.artist.trim()
    const base = safeName(artist && title ? `${artist} - ${title}` : title || basename(req.inputPath, extname(req.inputPath)), 'Spatial')
    const meta = (suffix: string): string[] => [
      '-metadata', `title=${title || base}${suffix}`,
      ...(artist ? ['-metadata', `artist=${artist}`] : [])
    ]
    const result: SpatialDone = { id: req.id, success: true }

    // Where each result goes: a file the user keeps, or a temporary one that is only put into the video.
    const keep = (suffix: string, ext: string): string => {
      const path = uniquePath(req.outputDir, `${base} (${suffix})`, ext)
      created.push(path)
      return path
    }
    const lanes: { headphone?: Lane; surround?: Lane } = {}
    let headphonePath: string | undefined
    let surroundPath: string | undefined
    if (req.makeHeadphone) {
      const enc = HEADPHONE_ENCODERS[req.headphoneFormat]
      headphonePath = req.saveAudioFiles ? keep('3D headphones', enc.ext) : join(tmp, `headphones.${enc.ext}`)
      const encoder = startEncoder(['-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2'], [...meta(' (3D headphones)'), ...enc.args, headphonePath], 2, job)
      encoders.push(encoder)
      lanes.headphone = { encoder, carry: null }
      if (req.saveAudioFiles) result.headphone = headphonePath
    }
    if (req.makeSurround) {
      const enc = SURROUND_ENCODERS[req.surroundFormat]
      surroundPath = req.saveAudioFiles ? keep('Surround 5.1', enc.ext) : join(tmp, `surround.${enc.ext}`)
      const encoder = startEncoder(
        ['-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ch_layout', enc.layout],
        [...(enc.tags ? meta(' (Surround 5.1)') : []), ...enc.args, surroundPath],
        BED_CHANNELS,
        job
      )
      encoders.push(encoder)
      lanes.surround = { encoder, carry: null }
      if (req.saveAudioFiles) result.surround = surroundPath
    }

    // ---- work through the file piece by piece
    const chunks = planChunks(song.durationSec, WINDOW_SEC, OVERLAP_SEC)
    const overlap = Math.round(OVERLAP_SEC * SAMPLE_RATE)
    const gains = spatialGains(SPATIAL_STYLES[req.style].rear)
    const SEP_FROM = 3
    const SEP_TO = 92
    progress('decoding', 0)

    for (let k = 0; k < chunks.length; k++) {
      const piece = chunks[k]
      const last = k === chunks.length - 1
      const mix = await decodeStereo(getFfmpegPath(), req.inputPath, (c) => (job.child = c), Math.ceil(piece.lengthSec * SAMPLE_RATE), {
        startSec: piece.startSec,
        // The last piece runs to the real end, whatever length the file claims.
        durationSec: last ? undefined : piece.lengthSec,
        allowEmpty: k > 0
      })
      job.child = undefined
      if (job.canceled) throw new Canceled()
      if (k > 0 && mix[0].length <= overlap) break // the file ended sooner than it said: nothing new here
      const here = (fraction: number): number => SEP_FROM + (SEP_TO - SEP_FROM) * ((k + fraction) / chunks.length)

      const reference = energyOf(mix)
      progress('separating', here(0))
      const bed = await separateRouted(modelPath(), mix, gains, (f) => progress('separating', here(f * 0.9)), () => job.canceled)
      if (bed.length !== BED_CHANNELS) throw new Error('The mix came out with the wrong number of channels.')
      progress('placing', here(0.9))
      finishBed(bed, SAMPLE_RATE)

      const lastHere = last || mix[0].length <= overlap
      if (lanes.headphone) {
        const stereo = await binauralize(bed, SAMPLE_RATE, () => job.canceled)
        scaleToEnergy(stereo, reference)
        await emit(lanes.headphone, stereo, lastHere, overlap)
      }
      if (lanes.surround) {
        scaleToEnergy(bed, reference)
        await emit(lanes.surround, bed, lastHere, overlap)
      }
      progress('separating', here(1))
    }
    // The end of the last piece that was held back for a next piece that never came.
    for (const lane of [lanes.headphone, lanes.surround]) {
      if (lane?.carry) await lane.encoder.write(lane.carry, 0, lane.carry[0].length)
    }

    progress('saving', 93)
    await Promise.all(encoders.map((e) => e.finish()))
    encoders.length = 0

    // ---- the picture with the new sound
    if (req.makeVideo) {
      const out = keep('Spatial', container)
      const files = [headphonePath, surroundPath].filter((p): p is string => !!p)
      const mux = (withSubtitles: boolean): string[] => [
        '-y',
        '-i', req.inputPath,
        ...files.flatMap((f) => ['-i', f]),
        '-map', '0:v:0',
        ...files.flatMap((_, i) => ['-map', `${i + 1}:a:0`]),
        ...(withSubtitles ? ['-map', '0:s?'] : []),
        '-c', 'copy',
        ...(withSubtitles ? ['-c:s', 'copy'] : []),
        '-map_metadata', '0',
        // MKV keeps a title for each sound track; MP4 only has the "handler name", which players show instead.
        ...sounds.flatMap((s, i) => [`-metadata:s:a:${i}`, `title=${s.title}`, `-metadata:s:a:${i}`, `handler_name=${s.title}`, `-disposition:a:${i}`, i === 0 ? 'default' : '0']),
        ...(container === 'mp4' ? ['-movflags', '+faststart'] : []),
        out
      ]
      const onFraction = (f: number): void => progress('saving', 94 + f * 6)
      try {
        await runFfmpeg(mux(container === 'mkv'), job, { durationSec: song.durationSec, onFraction })
      } catch (err) {
        if (err instanceof Canceled || job.canceled) throw err
        // Some subtitle kinds can't be copied; the picture and sound are what matters.
        await runFfmpeg(mux(false), job, { durationSec: song.durationSec, onFraction })
      }
      result.video = out
    }

    progress('saving', 100)
    succeeded = true
    return result
  } catch (err) {
    if (err instanceof Canceled || job.canceled || (err instanceof Error && err.message === 'Canceled')) {
      return { id: req.id, success: false, error: 'Canceled' }
    }
    return { id: req.id, success: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    encoders.forEach((e) => e.abort())
    if (!succeeded) for (const path of created) rmSync(path, { force: true })
    rmSync(tmp, { recursive: true, force: true })
    await releaseModel()
    giveBack()
  }
}

// ---- wiring ----------------------------------------------------------------------------------------------------

const jobs = new Map<string, Job>()

export function setupSpatial(getWindow: () => BrowserWindow | null): void {
  const send: Send = (channel, payload) => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  ipcMain.handle('spatial:start', (_evt, req: SpatialRequest) => {
    if (!req || typeof req.id !== 'string' || jobs.has(req.id)) return
    const job: Job = { canceled: false }
    jobs.set(req.id, job)
    void runSpatial(req, job, send).then((done) => {
      jobs.delete(req.id)
      send('spatial:done', done)
    })
  })

  ipcMain.handle('spatial:cancel', (_evt, id: string) => {
    const job = jobs.get(id)
    if (!job) return
    job.canceled = true
    job.child?.kill()
  })

  app.on('will-quit', () => jobs.forEach((j) => j.child?.kill()))
}
