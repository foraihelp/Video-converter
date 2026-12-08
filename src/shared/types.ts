export type CodecId =
  | 'prores_proxy'
  | 'prores_lt'
  | 'prores_422'
  | 'prores_hq'
  | 'prores_4444'
  | 'prores_4444_xq'
  | 'dnxhr_lb'
  | 'dnxhr_sq'
  | 'dnxhr_hq'
  | 'dnxhr_hqx'
  | 'dnxhr_444'
  | 'dnxhd'
  | 'h264'
  | 'h265'
  | 'mpeg2'
  | 'mpeg4'
  | 'divx'
  | 'xvid'
  | 'wmv'
  | 'theora'
  | 'vp8'
  | 'vp9'
  | 'mjpeg'
  | 'uncompressed_8bit'
  | 'uncompressed_10bit'
  | 'animation_qtrle'
  | 'png'

export type OutputContainer = 'mov' | 'mkv' | 'mp4' | 'avi' | 'ts' | 'm2ts' | 'webm' | 'mp3' | 'wav'

export interface CodecDefinition {
  id: CodecId
  label: string
  group:
    | 'ProRes'
    | 'DNx'
    | 'Delivery (H.26x)'
    | 'Web (VPx)'
    | 'Legacy / Compatibility'
    | 'Uncompressed / Lossless'
  supportsAlpha: boolean
  /** Whether this codec benefits from / requires a quality or bitrate control exposed in the UI */
  qualityControl?: 'crf' | 'bitrate' | null
  /** CRF slider bounds, when qualityControl is 'crf'. */
  crfRange?: [number, number]
  /** Default CRF value, when qualityControl is 'crf'. Used by both the UI and the ffmpeg args builder. */
  defaultCrf?: number
  /** Default bitrate in kbps, when qualityControl is 'bitrate'. Used by both the UI and the ffmpeg args builder. */
  defaultBitrateKbps?: number
  /** Containers this codec can legally be muxed into. */
  containers: OutputContainer[]
  description: string
}

export type AudioCodecId =
  | 'copy'
  | 'aac'
  | 'mp3'
  | 'flac'
  | 'vorbis'
  | 'ac3'
  | 'dts'
  | 'wma'
  | 'pcm_s16le'
  | 'pcm_s24le'
  | 'none'

export interface AudioCodecDefinition {
  id: AudioCodecId
  label: string
  /** Whether this needs a bitrate control exposed in the UI. */
  hasBitrate: boolean
  /** Default bitrate in kbps, when hasBitrate is true. Used by both the UI and the ffmpeg args builder. */
  defaultBitrateKbps?: number
  /** Containers this audio codec can legally be muxed into. */
  containers: OutputContainer[]
  description?: string
}

export interface ContainerDefinition {
  id: OutputContainer
  label: string
  extension: string
  /** ffmpeg -f muxer name (differs from the file extension for ts/m2ts). */
  muxer: string
}

/**
 * 'reencode' encodes with the selected codecs; 'copy' remuxes streams untouched (fast, lossless);
 * 'compress' makes the file smaller, choosing the codec settings itself (see CompressSettings).
 */
export type ProcessingMode = 'reencode' | 'copy' | 'compress'

export type CompressLevel = 'high' | 'balanced' | 'small'

/** What "Compress" does: either keep a chosen quality, or fit under a chosen file size. */
export interface CompressSettings {
  goal: 'quality' | 'size'
  /** For goal 'quality': how much quality to give up for a smaller file. */
  level: CompressLevel
  /** For goal 'size': the file must come out at or under this many megabytes (1 MB = 1,000,000 bytes). */
  targetMB: number
  codec: 'h264' | 'h265'
  /** Shorter side of the picture is brought down to this if it is bigger. Null keeps the size. */
  maxHeight: number | null
  /** Audio bitrate; 0 removes the sound. */
  audioKbps: number
}

/** Encoder details the app sets itself for a job (Compress); the Output Settings never show these. */
export interface EncoderTuning {
  /** Aim for this average video bitrate (kbps) instead of a constant quality. */
  abrKbps?: number
  /** With a constant quality: never go above this bitrate (kbps), so a result can't outgrow a source that was already small. */
  capKbps?: number
  /** x264/x265 speed preset. */
  preset?: string
  pixFmt?: string
  /** Put the index at the front of an MP4 so it starts playing before it is fully loaded. */
  faststart?: boolean
}

/** Portion of the source to keep. Either bound may be omitted (start of video / end of video). */
export interface TrimRange {
  startSec?: number
  endSec?: number
}

/** 'original' leaves the size alone; 'preset' sets the shorter side; 'custom' uses width and/or height. */
export type ResizeMode = 'original' | 'preset' | 'custom'

export interface ResizeSettings {
  mode: ResizeMode
  /** Shorter side in pixels, when mode is 'preset' (so "1080" suits landscape and portrait alike). */
  preset: number
  /** Custom width / height. Leave one empty to keep the aspect ratio; set both for an exact frame. */
  width?: number
  height?: number
}

/** How the picture is fitted when the frame shape differs from the source's. */
export type FitMode = 'bars' | 'fill' | 'blur'

export interface ReformatSettings {
  /** 'original' or a ratio such as '9:16'. */
  aspect: string
  fit: FitMode
  /** Bar colour for the 'bars' fit, as #rrggbb. */
  barColor: string
}

/** A rectangle expressed as a percentage of the output frame. */
export interface BlurRegion {
  x: number
  y: number
  w: number
  h: number
}

export type BlurStyle = 'blur' | 'pixelate' | 'box'

/** When a layer is on screen. Times count from the start of the converted clip (after any trim). */
export interface LayerTiming {
  /** Leave empty to start with the video. */
  startSec?: number
  /** Leave empty to stay until the end. */
  endSec?: number
}

/** Hides part (or all) of the picture: blurred, pixelated, or covered by a solid box. */
export interface BlurLayer extends LayerTiming {
  id: string
  kind: 'blur'
  style: BlurStyle
  /** 1-100 for blur and pixelate, relative to the frame size so it looks alike at 360p and 4K. */
  strength: number
  /** Fill colour for the 'box' style, as #rrggbb. */
  color: string
  region: BlurRegion
}

export type OverlayAnchor =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'

/** A picture (logo, sticker, animated GIF) placed on the video. */
export interface ImageLayer extends LayerTiming {
  id: string
  kind: 'image'
  imagePath?: string
  /** Top-left corner, as a percentage of the output frame. */
  x: number
  y: number
  /** Image width as a percentage of the frame width. */
  widthPct: number
  opacityPct: number
  /** When set, the image glides to this top-left position between its start and end times. */
  moveTo?: { x: number; y: number }
}

export type Layer = BlurLayer | ImageLayer

export interface Effects {
  resize: ResizeSettings
  reformat: ReformatSettings
  /** Drawn in order: later layers sit on top of (and blur) earlier ones. */
  layers: Layer[]
}

export interface ConvertOptions {
  processingMode: ProcessingMode
  effects: Effects
  codec: CodecId
  container: OutputContainer
  includeAlpha: boolean
  audioCodec: AudioCodecId
  audioBitrateKbps?: number
  preserveMetadata: boolean
  preserveTimecode: boolean
  /** For crf-controlled codecs (range varies by codec, see CodecDefinition.crfRange). */
  crf?: number
  /** kbps, for bitrate-controlled video codecs. */
  bitrateKbps?: number
  /** New frame rate for the video. Leave empty to keep the source's. */
  fps?: number
  /** Used when processingMode is 'compress'. */
  compress?: CompressSettings
  /** Set by the app while preparing a job, never by the user. */
  tuning?: EncoderTuning
}

export interface QueueJob {
  id: string
  inputPath: string
  inputName: string
  outputPath: string
  status: 'pending' | 'probing' | 'running' | 'done' | 'error' | 'canceled'
  progress: number
  error?: string
  durationSec?: number
  hasAudio?: boolean
  hasAlpha?: boolean
  /** Picture size as displayed (already accounts for phone-style rotation). */
  width?: number
  height?: number
  /** Validated trim range to apply, if any. */
  trim?: TrimRange
  /** This file's own effects. When set they replace the shared ones for this file. */
  effects?: Effects
  /** Set once a conversion finishes: how big the source and the result are. */
  inputBytes?: number
  outputBytes?: number
}

export interface ProbeResult {
  durationSec: number
  /** A real moving picture; an audio file's cover art does not count. */
  hasVideo: boolean
  hasAudio: boolean
  hasAlpha: boolean
  /** Picture size as displayed: swapped for clips flagged as rotated 90/270 degrees. */
  width?: number
  height?: number
  videoCodec?: string
  /** The picture's own bitrate in kbps, when the file says what it is. */
  videoKbps?: number
}

export interface EffectsPreviewRequest {
  inputPath: string
  effects: Effects
  /** Absolute position in the source, in seconds. */
  timeSec: number
  /** The same moment counted from the start of the converted clip, which is what layer times use. */
  clipTimeSec: number
  /** Longest side of the returned image, in pixels. */
  maxSize: number
  /** Pixel format of the output codec, so the preview composites exactly like the conversion. */
  codec: CodecId
}

export type EffectsPreviewResult =
  | { ok: true; dataUrl: string; frameWidth: number; frameHeight: number }
  | { ok: false; error: string }

export interface ProgressPayload {
  jobId: string
  progress: number
}

export interface JobDonePayload {
  jobId: string
  success: boolean
  error?: string
  /** File sizes, so the queue can show how much smaller the result is. */
  inputBytes?: number
  outputBytes?: number
}

export interface StartJobRequest {
  jobId: string
  inputPath: string
  outputPath: string
  options: ConvertOptions
  trim?: TrimRange
}

export type VideoContainer = 'mp4' | 'mkv' | 'webm' | 'mov'

export type AudioFormat =
  | 'mp3'
  | 'wav'
  | 'flac'
  | 'alac'
  | 'm4a'
  | 'opus'
  | 'vorbis'
  /** Keep the site's own audio stream, whatever it is. */
  | 'best'

/** What to save: a video in a container at (up to) a height, or just the audio in a format. */
export type DownloadChoice =
  | {
      kind: 'video'
      container: VideoContainer
      /** Tallest picture to accept, in pixels. Null takes the best the site has. */
      maxHeight: number | null
    }
  | {
      kind: 'audio'
      format: AudioFormat
      /** For the lossy formats. Empty keeps the best the format allows. */
      bitrateKbps?: number
    }

export interface VideoInfo {
  url: string
  id: string
  title: string
  uploader?: string
  durationSec?: number
  /** Inlined as a data: URL so the renderer's CSP doesn't have to allow remote images. */
  thumbnail?: string
  /** Distinct video heights on offer, tallest first. */
  heights: number[]
  isLive: boolean
}

export interface PlaylistEntry {
  id: string
  /** The link to download this item from. */
  url: string
  title: string
  durationSec?: number
}

export interface PlaylistInfo {
  url: string
  title: string
  uploader?: string
  entries: PlaylistEntry[]
  /** Items the site reported that can't be downloaded (private, deleted, no link). */
  skipped: number
  /** There were more items than are listed here. */
  truncated: boolean
}

/** What a pasted link turned out to be. */
export type LinkInfo =
  | {
      kind: 'video'
      info: VideoInfo
      /** The link also names a playlist this video belongs to. */
      playlistUrl?: string
    }
  | { kind: 'playlist'; playlist: PlaylistInfo }

export interface DownloadRequest {
  id: string
  url: string
  choice: DownloadChoice
  outputDir: string
  /** A folder to create inside outputDir, for a playlist. */
  subfolder?: string
  /** Position in a playlist, which is put in front of the file name so the order is kept. */
  index?: number
  /** How many digits to pad the position to. */
  indexWidth?: number
}

export interface DownloadProgress {
  id: string
  stage: 'downloading' | 'processing'
  /** 0-100 across all streams (video + audio count as one). */
  percent: number
  speed?: string
  eta?: string
}

export interface DownloadDone {
  id: string
  success: boolean
  filePath?: string
  error?: string
}

export interface DownloaderStatus {
  ready: boolean
  version?: string
}

export interface DownloaderSetupEvent {
  step: string
  percent?: number
}

export type DownloaderResult<T> = ({ ok: true } & T) | { ok: false; error: string }

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'unsupported' }
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'not-available' }
  | { state: 'downloading'; percent: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string }

// ---- karaoke ------------------------------------------------------------------------------------

export type KaraokeTheme = 'midnight' | 'sunset' | 'ocean' | 'forest' | 'neon'

export type KaraokeBackground =
  | { kind: 'theme' }
  /** A picture of the user's choice, dimmed behind the words. */
  | { kind: 'image'; path: string }
  /** The song file's own picture (when it is a video), dimmed behind the words. */
  | { kind: 'video' }

export type InstrumentalFormat = 'wav' | 'mp3' | 'flac'

export interface KaraokeModelStatus {
  ready: boolean
  /** Download size of the separation model, for the setup card. */
  sizeMb: number
}

/** What the app learned about a song file before the user picks options. */
export interface KaraokeSongInfo {
  durationSec: number
  title?: string
  artist?: string
  hasVideo: boolean
  /** The picture's codec (for example h264), when there is a picture. */
  videoCodec?: string
}

/** Adjustments to the background music. */
export interface KaraokeSound {
  /** Percent of the music's own loudness. */
  volume: number
  /** Decibels added to (or taken from) the low and the high notes. */
  bass: number
  treble: number
  /** Semitones higher (or lower) than the original, at the same speed. */
  key: number
}

export interface KaraokeRequest {
  id: string
  inputPath: string
  outputDir: string
  title: string
  artist: string
  /** Raw lyrics text exactly as pasted or loaded: LRC, SRT/VTT, or plain lines. */
  lyrics: string
  /** Moves every lyric this many seconds later (negative = earlier). */
  lyricsOffsetSec: number
  theme: KaraokeTheme
  background: KaraokeBackground
  /** Original singer left in under the music, 0 (silent) to 100. */
  guideVolume: number
  resolution: 720 | 1080
  makeVideo: boolean
  makeInstrumental: boolean
  instrumentalFormat: InstrumentalFormat
  makeVocals: boolean
  /** Applies to the karaoke video and the music-only track. */
  music: KaraokeSound
}

export interface KaraokeProgress {
  id: string
  stage: 'decoding' | 'separating' | 'timing' | 'rendering' | 'saving'
  /** 0-100 across the whole job. */
  percent: number
}

export interface KaraokeDone {
  id: string
  success: boolean
  error?: string
  video?: string
  instrumental?: string
  vocals?: string
  /** How the lyrics were timed, so the user knows how much to trust the result. */
  timing?: 'synced' | 'auto' | 'none'
}

export type LyricsLookup =
  | { ok: true; text: string; synced: boolean; title: string; artist: string }
  | { ok: false; error: string }

// ---- spatial audio ---------------------------------------------------------------------------------

export type SpatialStyle = 'stage' | 'immersive' | 'around'

/** Files for ordinary headphones: a 3D ("binaural") stereo mix. */
export type HeadphoneFormat = 'wav' | 'flac' | 'mp3' | 'm4a'

/** Files for a home-cinema system or soundbar: a 5.1 surround mix. Dolby and DTS formats here are not Atmos or DTS:X. */
export type SurroundFormat = 'eac3' | 'ac3' | 'dts' | 'flac' | 'wav'

/** The file type for a video with the new sound. Automatic picks MP4 when everything fits in it, otherwise MKV. */
export type SpatialVideoContainer = 'auto' | 'mkv' | 'mp4'

export interface SpatialRequest {
  id: string
  inputPath: string
  outputDir: string
  title: string
  artist: string
  style: SpatialStyle
  makeHeadphone: boolean
  headphoneFormat: HeadphoneFormat
  makeSurround: boolean
  surroundFormat: SurroundFormat
  /** Keep the sound as audio files (always the case for a song with no picture). */
  saveAudioFiles: boolean
  /** Also save the picture with the new sound, as one video file. Needs a file that has a picture. */
  makeVideo: boolean
  videoContainer: SpatialVideoContainer
}

export interface SpatialProgress {
  id: string
  stage: 'decoding' | 'separating' | 'placing' | 'saving'
  /** 0-100 across the whole job. */
  percent: number
}

export interface SpatialDone {
  id: string
  success: boolean
  error?: string
  headphone?: string
  surround?: string
  video?: string
}
