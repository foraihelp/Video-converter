import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { getFfprobePath } from './ffmpegPaths'
import type { ProbeResult } from '../shared/types'

const execFileAsync = promisify(execFile)

const ALPHA_PIXEL_FORMATS = new Set([
  'yuva420p',
  'yuva422p',
  'yuva444p',
  'yuva420p10le',
  'yuva422p10le',
  'yuva444p10le',
  'rgba',
  'bgra',
  'argb',
  'abgr'
])

interface FfprobeStream {
  codec_type: string
  bit_rate?: string
  codec_name?: string
  pix_fmt?: string
  width?: number
  height?: number
  tags?: { rotate?: string }
  disposition?: { attached_pic?: number }
  side_data_list?: Array<{ side_data_type?: string; rotation?: number }>
}

interface FfprobeOutput {
  streams: FfprobeStream[]
  format: { duration?: string; bit_rate?: string }
}

/** Clockwise-or-not doesn't matter: 90 and 270 degrees both swap the displayed width and height. */
export function isQuarterTurn(stream: FfprobeStream): boolean {
  const fromMatrix = stream.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation
  const fromTag = stream.tags?.rotate !== undefined ? Number(stream.tags.rotate) : undefined
  const degrees = fromMatrix ?? fromTag
  if (degrees === undefined || !Number.isFinite(degrees)) return false
  const normalised = ((Math.round(degrees) % 360) + 360) % 360
  return normalised === 90 || normalised === 270
}

/** The picture's bitrate: the stream's own figure, or the whole file's minus the sound when only that is given. */
function videoKbps(
  data: FfprobeOutput,
  video: FfprobeStream | undefined,
  audio: FfprobeStream | undefined
): number | undefined {
  const own = Number(video?.bit_rate)
  if (Number.isFinite(own) && own > 0) return Math.round(own / 1000)
  const whole = Number(data.format.bit_rate)
  if (!Number.isFinite(whole) || whole <= 0) return undefined
  const sound = audio ? Number(audio.bit_rate) : 0
  // Without a figure for the sound we can't tell what part of the total is picture.
  if (audio && !(sound > 0)) return undefined
  const kbps = Math.round((whole - (sound || 0)) / 1000)
  return kbps > 0 ? kbps : undefined
}

export async function probeFile(filePath: string): Promise<ProbeResult> {
  const ffprobePath = getFfprobePath()
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath
  ])

  const data = JSON.parse(stdout) as FfprobeOutput
  // A song's cover art is stored as a "video" stream, but it is not a picture to convert.
  const videoStream = data.streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audioStream = data.streams.find((s) => s.codec_type === 'audio')

  // ffmpeg rotates phone-style clips automatically, so every filter sees the rotated picture.
  const turned = videoStream ? isQuarterTurn(videoStream) : false

  return {
    durationSec: parseFloat(data.format.duration ?? '0') || 0,
    hasVideo: !!videoStream,
    hasAudio: !!audioStream,
    hasAlpha: !!videoStream?.pix_fmt && ALPHA_PIXEL_FORMATS.has(videoStream.pix_fmt),
    width: turned ? videoStream?.height : videoStream?.width,
    height: turned ? videoStream?.width : videoStream?.height,
    videoCodec: videoStream?.codec_name,
    videoKbps: videoKbps(data, videoStream, audioStream)
  }
}
