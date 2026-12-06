import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DownloaderSetupEvent,
  HeadphoneFormat,
  KaraokeModelStatus,
  KaraokeSongInfo,
  SpatialDone,
  SpatialProgress,
  SpatialStyle,
  SpatialVideoContainer,
  SurroundFormat
} from '../../../shared/types'
import { SOUND_CODEC, SPATIAL_STYLES, videoContainerFor } from '../../../shared/spatial'
import { formatDuration } from '../../../shared/download'

interface Props {
  hidden: boolean
}

interface Song {
  path: string
  name: string
  info: KaraokeSongInfo
}

const DIR_KEY = 'vc.karaokeDir'
const STYLE_KEY = 'vc.spatialStyle'

const STAGE_TEXT: Record<SpatialProgress['stage'], string> = {
  decoding: 'Reading the song…',
  separating: 'Splitting the song into voice, drums, bass and instruments. This is the slow part…',
  placing: 'Placing each part in space…',
  saving: 'Saving…'
}

const HEADPHONE_LABEL: Record<HeadphoneFormat, string> = {
  wav: 'WAV (uncompressed)',
  flac: 'FLAC (lossless)',
  mp3: 'MP3 (320 kbps)',
  m4a: 'M4A (AAC, 256 kbps)'
}

const SURROUND_LABEL: Record<SurroundFormat, string> = {
  eac3: 'Dolby Digital Plus 5.1 (.eac3)',
  ac3: 'Dolby Digital 5.1 (.ac3)',
  dts: 'DTS 5.1 (.dts)',
  flac: 'FLAC 5.1 (lossless)',
  wav: 'WAV 5.1 (uncompressed)'
}

const VIDEO_LABEL: Record<SpatialVideoContainer, string> = {
  auto: 'Automatic (MP4 when it fits, else MKV)',
  mkv: 'MKV (holds any sound)',
  mp4: 'MP4 (for the widest device support)'
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Not fatal: the choice just isn't remembered.
  }
}

/** "03 - Artist - Song_name.mp3" → "Song name"; used when a file has no title tag. */
function titleFromFileName(name: string): string {
  return name
    .replace(/\.[^.]+$/, '')
    .replace(/^\d{1,3}\s*[-._)]\s*/, '')
    .replace(/_/g, ' ')
    .trim()
}

function Spatial({ hidden }: Props): React.JSX.Element {
  const [model, setModel] = useState<KaraokeModelStatus | null>(null)
  const [setup, setSetup] = useState<{ running: boolean; event?: DownloaderSetupEvent; error?: string }>({ running: false })

  const [song, setSong] = useState<Song | null>(null)
  const [songError, setSongError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')

  const storedStyle = readStored(STYLE_KEY) as SpatialStyle | null
  const [style, setStyle] = useState<SpatialStyle>(storedStyle && storedStyle in SPATIAL_STYLES ? storedStyle : 'immersive')
  const [makeHeadphone, setMakeHeadphone] = useState(true)
  const [headphoneFormat, setHeadphoneFormat] = useState<HeadphoneFormat>('flac')
  const [makeSurround, setMakeSurround] = useState(true)
  const [surroundFormat, setSurroundFormat] = useState<SurroundFormat>('eac3')
  const [saveAudioFiles, setSaveAudioFiles] = useState(true)
  const [makeVideo, setMakeVideo] = useState(false)
  const [videoContainer, setVideoContainer] = useState<SpatialVideoContainer>('auto')
  const [outputDir, setOutputDir] = useState<string | null>(readStored(DIR_KEY))

  const [job, setJob] = useState<{ id: string; stage: SpatialProgress['stage']; percent: number } | null>(null)
  const [result, setResult] = useState<SpatialDone | null>(null)
  const jobId = useRef<string | null>(null)

  // The model is shared with the Karaoke tab, which may have downloaded it since this was last shown.
  useEffect(() => {
    if (!hidden) void window.api.karaoke.getStatus().then(setModel)
  }, [hidden])

  useEffect(() => {
    if (!readStored(DIR_KEY)) void window.api.downloader.getDefaultDir().then(setOutputDir)
  }, [])

  useEffect(() => {
    const offSetup = window.api.karaoke.onSetupProgress((event) => setSetup((s) => ({ ...s, event })))
    const offProgress = window.api.spatial.onProgress((p) => {
      if (p.id === jobId.current) setJob({ id: p.id, stage: p.stage, percent: p.percent })
    })
    const offDone = window.api.spatial.onDone((d) => {
      if (d.id !== jobId.current) return
      jobId.current = null
      setJob(null)
      setResult(d)
    })
    return () => {
      offSetup()
      offProgress()
      offDone()
    }
  }, [])

  const chooseSong = useCallback(async (path: string) => {
    setSongError(null)
    const probed = await window.api.karaoke.inspect(path)
    if (!probed.ok) {
      setSongError(probed.error)
      return
    }
    const name = path.split(/[\\/]/).pop() ?? path
    setSong({ path, name, info: probed.info })
    setTitle(probed.info.title ?? titleFromFileName(name))
    setArtist(probed.info.artist ?? '')
    setResult(null)
    // A file with a picture is most likely wanted as a video again; a song can only be sound files.
    setMakeVideo(probed.info.hasVideo)
    setSaveAudioFiles(!probed.info.hasVideo)
  }, [])

  const browseSong = useCallback(async () => {
    const path = await window.api.karaoke.chooseSong()
    if (path) await chooseSong(path)
  }, [chooseSong])

  const runSetup = useCallback(async () => {
    setSetup({ running: true })
    const r = await window.api.karaoke.setup()
    if (r.ok) {
      setSetup({ running: false })
      setModel(await window.api.karaoke.getStatus())
    } else {
      setSetup({ running: false, error: r.error })
    }
  }, [])

  const chooseFolder = useCallback(async () => {
    const dir = await window.api.chooseOutputDir()
    if (dir) {
      setOutputDir(dir)
      writeStored(DIR_KEY, dir)
    }
  }, [])

  const hasPicture = song?.info.hasVideo ?? false
  const videoOn = hasPicture && makeVideo
  const filesOn = !hasPicture || saveAudioFiles

  const videoPlan = ((): { container: 'mkv' | 'mp4' } | { error: string } | null => {
    if (!videoOn || !song) return null
    const codecs = [
      ...(makeHeadphone ? [SOUND_CODEC[headphoneFormat]] : []),
      ...(makeSurround ? [SOUND_CODEC[surroundFormat]] : [])
    ]
    return videoContainerFor(videoContainer, song.info.videoCodec, codecs)
  })()

  const problem = ((): string | null => {
    if (!song) return 'Choose a file first.'
    if (!outputDir) return 'Choose a save folder.'
    if (!makeHeadphone && !makeSurround) return 'Choose which sound to make.'
    if (!filesOn && !videoOn) return 'Choose how to save it: sound files, a video, or both.'
    if (videoPlan && 'error' in videoPlan) return videoPlan.error
    return null
  })()

  // Separating runs several times faster than real time on a fast computer, so a long film still takes long.
  const longNote =
    song && song.info.durationSec > 20 * 60
      ? `This is a long file (${formatDuration(song.info.durationSec)}). Expect it to take roughly ${Math.max(5, Math.round(song.info.durationSec / 60 / 5))} minutes on a fast computer, and longer on a laptop. You can leave the app open and keep using the computer.`
      : null

  const start = useCallback(() => {
    if (!song || !outputDir || problem) return
    const id = crypto.randomUUID()
    jobId.current = id
    setResult(null)
    setJob({ id, stage: 'decoding', percent: 0 })
    writeStored(STYLE_KEY, style)
    void window.api.spatial.start({
      id,
      inputPath: song.path,
      outputDir,
      title,
      artist,
      style,
      makeHeadphone,
      headphoneFormat,
      makeSurround,
      surroundFormat,
      saveAudioFiles: filesOn,
      makeVideo: videoOn,
      videoContainer
    })
  }, [song, outputDir, problem, style, title, artist, makeHeadphone, headphoneFormat, makeSurround, surroundFormat, filesOn, videoOn, videoContainer])

  const rootClass = `dl ${hidden ? 'view-hidden' : ''}`

  if (model === null) return <section className={rootClass} />

  if (!model.ready) {
    return (
      <section className={rootClass}>
        <div className="dl-card dl-setup">
          <h2>Set up the spatial audio maker</h2>
          <p>
            To place the voice, drums, bass and instruments of a song in space, the app first splits the song into those
            parts with an AI model called Demucs (made by Meta, free to use under the MIT licence). The same model runs
            the Karaoke maker. It is downloaded once ({model.sizeMb}&nbsp;MB), checked against a published checksum, and
            kept in the app&rsquo;s data folder. After that, everything runs on your computer, offline.
          </p>
          {setup.running ? (
            <>
              <p className="dl-muted">
                {setup.event?.step ?? 'Starting…'}
                {setup.event?.percent !== undefined && ` ${Math.round(setup.event.percent)}%`}
              </p>
              <div className="queue-progress-track">
                <div className="queue-progress-fill" style={{ width: `${Math.round(setup.event?.percent ?? 0)}%` }} />
              </div>
            </>
          ) : (
            <button className="primary" onClick={() => void runSetup()}>
              Download the model
            </button>
          )}
          {setup.error && <p className="trim-error">{setup.error}</p>}
        </div>
      </section>
    )
  }

  const busy = job !== null
  const filesMade = result?.success ? [result.video, result.headphone, result.surround].filter((p): p is string => !!p) : []

  return (
    <section className={rootClass}>
      <div className="dl-card sp-note">
        <div className="kk-heading">Spatial audio from a normal stereo song</div>
        <p className="dl-muted kk-fine">
          The song is split into voice, drums, bass and instruments, and each one is placed around you. You get a 3D mix
          for ordinary headphones and a 5.1 surround mix for a home-cinema system or soundbar. This is <strong>not Dolby
          Atmos</strong>: Atmos needs Dolby&rsquo;s licensed encoder and a recording made for it, and a stereo song doesn&rsquo;t
          contain the positions of its sounds. The Dolby and DTS files are ordinary 5.1 mixes in those formats. Songs and videos both work, of any length.
        </p>
      </div>

      <div
        className={`dl-card kk-song ${dragOver ? 'kk-drop' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          const file = e.dataTransfer.files[0]
          if (file) void chooseSong(window.api.getPathForFile(file))
        }}
      >
        <div className="kk-heading">1. The song</div>
        <div className="dl-row">
          <button className="primary" disabled={busy} onClick={() => void browseSong()}>
            {song ? 'Choose another song…' : 'Choose a song…'}
          </button>
          <span className="dl-muted kk-grow" title={song?.path}>
            {song
              ? `${song.name} · ${formatDuration(song.info.durationSec)}`
              : 'or drop an audio or video file here — MP3, WAV, FLAC, M4A, MP4, MKV…'}
          </span>
        </div>
        {songError && <p className="trim-error">{songError}</p>}
        {song && (
          <div className="dl-selects">
            <label className="dl-field kk-grow">
              <span className="dl-label">Title</span>
              <input className="dl-input" value={title} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="dl-field kk-grow">
              <span className="dl-label">Artist</span>
              <input className="dl-input" value={artist} disabled={busy} onChange={(e) => setArtist(e.target.value)} />
            </label>
          </div>
        )}
      </div>

      {song && (
        <div className="dl-card">
          <div className="kk-heading">2. How it should sound</div>
          <div className="sp-styles" role="group" aria-label="Style">
            {(Object.keys(SPATIAL_STYLES) as SpatialStyle[]).map((id) => (
              <button
                key={id}
                className={`sp-style ${style === id ? 'active' : ''}`}
                disabled={busy}
                aria-pressed={style === id}
                onClick={() => setStyle(id)}
              >
                <strong>{SPATIAL_STYLES[id].label}</strong>
                <span>{SPATIAL_STYLES[id].blurb}</span>
              </button>
            ))}
          </div>

          <div className="kk-heading">3. Which sound to make</div>
          <div className="dl-row kk-wrap">
            <label className="fx-check">
              <input type="checkbox" checked={makeHeadphone} disabled={busy} onChange={(e) => setMakeHeadphone(e.target.checked)} />
              3D for headphones (stereo)
            </label>
            {makeHeadphone && (
              <select value={headphoneFormat} disabled={busy} aria-label="Headphone file format" onChange={(e) => setHeadphoneFormat(e.target.value as HeadphoneFormat)}>
                {(Object.keys(HEADPHONE_LABEL) as HeadphoneFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {HEADPHONE_LABEL[f]}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="dl-row kk-wrap">
            <label className="fx-check">
              <input type="checkbox" checked={makeSurround} disabled={busy} onChange={(e) => setMakeSurround(e.target.checked)} />
              5.1 surround (for a home-cinema system or soundbar)
            </label>
            {makeSurround && (
              <select value={surroundFormat} disabled={busy} aria-label="Surround file format" onChange={(e) => setSurroundFormat(e.target.value as SurroundFormat)}>
                {(Object.keys(SURROUND_LABEL) as SurroundFormat[]).map((f) => (
                  <option key={f} value={f}>
                    {SURROUND_LABEL[f]}
                  </option>
                ))}
              </select>
            )}
          </div>

          {hasPicture && (
            <>
              <div className="kk-heading">4. How to save it</div>
              <div className="dl-row kk-wrap">
                <label className="fx-check">
                  <input type="checkbox" checked={makeVideo} disabled={busy} onChange={(e) => setMakeVideo(e.target.checked)} />
                  Video: the original picture with the new sound
                </label>
                {makeVideo && (
                  <select value={videoContainer} disabled={busy} aria-label="Video file type" onChange={(e) => setVideoContainer(e.target.value as SpatialVideoContainer)}>
                    {(Object.keys(VIDEO_LABEL) as SpatialVideoContainer[]).map((f) => (
                      <option key={f} value={f}>
                        {VIDEO_LABEL[f]}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="dl-row kk-wrap">
                <label className="fx-check">
                  <input type="checkbox" checked={saveAudioFiles} disabled={busy} onChange={(e) => setSaveAudioFiles(e.target.checked)} />
                  Sound files on their own
                </label>
              </div>
              {videoOn && (
                <p className="dl-muted kk-fine">
                  The picture is copied as it is, so this is quick and loses no quality
                  {videoPlan && 'container' in videoPlan ? `, and is saved as ${videoPlan.container.toUpperCase()}` : ''}. When you make both
                  sounds, they are two audio tracks in one file: choose the track in your player (the 3D one comes first).
                </p>
              )}
            </>
          )}

          {longNote && <p className="dl-muted kk-fine">{longNote}</p>}

          <div className="dl-row dl-folder">
            <span className="dl-muted dl-folder-path" title={outputDir ?? ''}>
              Save to: {outputDir ?? '…'}
            </span>
            <button disabled={busy} onClick={() => void chooseFolder()}>
              Choose…
            </button>
          </div>

          {job ? (
            <div className="kk-progress">
              <div className="dl-row">
                <span className="dl-muted kk-grow">
                  {STAGE_TEXT[job.stage]} {job.percent}%
                </span>
                <button onClick={() => void window.api.spatial.cancel(job.id)}>Cancel</button>
              </div>
              <div className="queue-progress-track">
                <div className="queue-progress-fill" style={{ width: `${job.percent}%` }} />
              </div>
            </div>
          ) : (
            <div className="dl-row kk-wrap">
              <button className="primary" disabled={!!problem} onClick={start}>
                Make spatial audio
              </button>
              {problem && <span className="dl-muted">{problem}</span>}
            </div>
          )}
        </div>
      )}

      {result && (
        <div className={`dl-card ${result.success ? '' : 'kk-failed'}`}>
          {result.success ? (
            <>
              <div className="kk-heading">Done</div>
              {filesMade.map((path) => (
                <div key={path} className="dl-row">
                  <span className="dl-muted kk-grow" title={path}>
                    {path.split(/[\\/]/).pop()}
                  </span>
                  <button onClick={() => void window.api.downloader.showInFolder(path)}>Show in folder</button>
                </div>
              ))}
              {(result.headphone || (result.video && makeHeadphone)) && (
                <p className="dl-muted kk-fine">Use headphones for the 3D sound. It works with any pair.</p>
              )}
              {(result.surround || (result.video && makeSurround)) && (
                <p className="dl-muted kk-fine">
                  The 5.1 sound needs a surround system. On stereo speakers or headphones, use the 3D sound instead. Players
                  such as VLC play Dolby and DTS files.
                </p>
              )}
            </>
          ) : result.error === 'Canceled' ? (
            <p className="dl-muted">Canceled.</p>
          ) : (
            <p className="trim-error">{result.error}</p>
          )}
        </div>
      )}
    </section>
  )
}

export default Spatial
