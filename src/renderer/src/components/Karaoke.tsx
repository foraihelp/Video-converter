import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DownloaderSetupEvent,
  InstrumentalFormat,
  KaraokeDone,
  KaraokeModelStatus,
  KaraokeProgress,
  KaraokeSongInfo,
  KaraokeSound,
  KaraokeTheme
} from '../../../shared/types'
import { DEFAULT_KARAOKE_SOUND, describeKey, KARAOKE_SOUND_RANGES } from '../../../shared/karaokeSound'
import { KARAOKE_THEMES, describeLyrics, parseLyrics } from '../../../shared/lyrics'
import { formatDuration } from '../../../shared/download'

interface Props {
  hidden: boolean
  /** A song sent over from another tab. The nonce makes sending the same file twice work. */
  incomingSong?: { path: string; nonce: number }
}

interface Song {
  path: string
  name: string
  info: KaraokeSongInfo
}

const DIR_KEY = 'vc.karaokeDir'
const THEME_KEY = 'vc.karaokeTheme'

const STAGE_TEXT: Record<KaraokeProgress['stage'], string> = {
  decoding: 'Reading the song…',
  separating: 'Taking the voice out of the music. This is the slow part…',
  timing: 'Timing the lyrics…',
  rendering: 'Making the video…',
  saving: 'Saving…'
}

const FORMAT_LABEL: Record<InstrumentalFormat, string> = {
  wav: 'WAV (uncompressed)',
  mp3: 'MP3 (320 kbps)',
  flac: 'FLAC (lossless)'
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

const SOUND_LABEL: Record<keyof KaraokeSound, { name: string; show: (v: number) => string; aria: string }> = {
  volume: { name: 'Music volume', show: (v) => `${v}%`, aria: 'Music volume' },
  bass: { name: 'Bass', show: (v) => (v === 0 ? 'normal' : `${v > 0 ? '+' : ''}${v} dB`), aria: 'Music bass' },
  treble: { name: 'Treble', show: (v) => (v === 0 ? 'normal' : `${v > 0 ? '+' : ''}${v} dB`), aria: 'Music treble' },
  key: { name: 'Key', show: describeKey, aria: 'Music key' }
}

const cssColor = (ffmpegColor: string): string => `#${ffmpegColor.replace(/^0x/, '')}`

function Karaoke({ hidden, incomingSong }: Props): React.JSX.Element {
  const [model, setModel] = useState<KaraokeModelStatus | null>(null)
  const [setup, setSetup] = useState<{ running: boolean; event?: DownloaderSetupEvent; error?: string }>({
    running: false
  })

  const [song, setSong] = useState<Song | null>(null)
  const [songError, setSongError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [title, setTitle] = useState('')
  const [artist, setArtist] = useState('')

  const [lyrics, setLyrics] = useState('')
  const [lyricsNote, setLyricsNote] = useState<string | null>(null)
  const [lyricsError, setLyricsError] = useState<string | null>(null)
  const [finding, setFinding] = useState(false)
  const [offset, setOffset] = useState(0)

  const storedTheme = readStored(THEME_KEY) as KaraokeTheme | null
  const [theme, setTheme] = useState<KaraokeTheme>(storedTheme && storedTheme in KARAOKE_THEMES ? storedTheme : 'midnight')
  const [backgroundKind, setBackgroundKind] = useState<'theme' | 'image' | 'video'>('theme')
  const [imagePath, setImagePath] = useState<string | null>(null)
  const [guide, setGuide] = useState(0)
  const [sound, setSound] = useState<KaraokeSound>(DEFAULT_KARAOKE_SOUND)
  const [resolution, setResolution] = useState<720 | 1080>(1080)

  const [makeVideo, setMakeVideo] = useState(true)
  const [makeInstrumental, setMakeInstrumental] = useState(true)
  const [instrumentalFormat, setInstrumentalFormat] = useState<InstrumentalFormat>('wav')
  const [makeVocals, setMakeVocals] = useState(false)
  const [outputDir, setOutputDir] = useState<string | null>(readStored(DIR_KEY))

  const [job, setJob] = useState<{ id: string; stage: KaraokeProgress['stage']; percent: number } | null>(null)
  const [result, setResult] = useState<KaraokeDone | null>(null)
  const jobId = useRef<string | null>(null)

  const parsed = useMemo(() => parseLyrics(lyrics), [lyrics])

  useEffect(() => {
    void window.api.karaoke.getStatus().then(setModel)
    if (!readStored(DIR_KEY)) void window.api.downloader.getDefaultDir().then(setOutputDir)
  }, [])

  // The model is shared with the Spatial tab, which may have downloaded it since this was last shown.
  useEffect(() => {
    if (!hidden) void window.api.karaoke.getStatus().then(setModel)
  }, [hidden])

  useEffect(() => {
    const offSetup = window.api.karaoke.onSetupProgress((event) => setSetup((s) => ({ ...s, event })))
    const offProgress = window.api.karaoke.onProgress((p) => {
      if (p.id === jobId.current) setJob({ id: p.id, stage: p.stage, percent: p.percent })
    })
    const offDone = window.api.karaoke.onDone((d) => {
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
    setSound((s) => ({ ...s, key: 0 })) // the right key is different for every song
    setBackgroundKind((kind) => (kind === 'video' && !probed.info.hasVideo ? 'theme' : kind))
  }, [])

  useEffect(() => {
    if (incomingSong) void chooseSong(incomingSong.path)
    // The nonce is what signals a new song, not the path.
  }, [incomingSong?.nonce])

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

  const browseSong = useCallback(async () => {
    const path = await window.api.karaoke.chooseSong()
    if (path) await chooseSong(path)
  }, [chooseSong])

  const findLyrics = useCallback(async () => {
    setFinding(true)
    setLyricsError(null)
    const r = await window.api.karaoke.findLyrics({ title, artist, durationSec: song?.info.durationSec ?? 0 })
    setFinding(false)
    if (!r.ok) {
      setLyricsError(r.error)
      return
    }
    setLyrics(r.text)
    setOffset(0)
    setLyricsNote(`Found “${r.title}” by ${r.artist} on LRCLIB (${r.synced ? 'with timing' : 'plain text'}).`)
  }, [title, artist, song])

  const openLyricsFile = useCallback(async () => {
    setLyricsError(null)
    const r = await window.api.karaoke.openLyrics()
    if (!r) return
    if (!r.ok) {
      setLyricsError(r.error)
      return
    }
    setLyrics(r.text)
    setOffset(0)
    setLyricsNote(`Loaded ${r.name}.`)
  }, [])

  const chooseImage = useCallback(async () => {
    const path = await window.api.chooseOverlayImage()
    if (path) {
      setImagePath(path)
      setBackgroundKind('image')
    }
  }, [])

  const chooseFolder = useCallback(async () => {
    const dir = await window.api.chooseOutputDir()
    if (dir) {
      setOutputDir(dir)
      writeStored(DIR_KEY, dir)
    }
  }, [])

  const problem = ((): string | null => {
    if (!song) return 'Choose a song first.'
    if (!outputDir) return 'Choose a save folder.'
    if (!makeVideo && !makeInstrumental && !makeVocals) return 'Choose what to make.'
    if (makeVideo && parsed.lines.length === 0) return 'Add the lyrics, or turn off the karaoke video.'
    if (makeVideo && backgroundKind === 'image' && !imagePath) return 'Choose a background picture.'
    return null
  })()

  const start = useCallback(() => {
    if (!song || !outputDir || problem) return
    const id = crypto.randomUUID()
    jobId.current = id
    setResult(null)
    setJob({ id, stage: 'decoding', percent: 0 })
    writeStored(THEME_KEY, theme)
    void window.api.karaoke.start({
      id,
      inputPath: song.path,
      outputDir,
      title,
      artist,
      lyrics,
      lyricsOffsetSec: offset,
      theme,
      background:
        backgroundKind === 'image' && imagePath
          ? { kind: 'image', path: imagePath }
          : backgroundKind === 'video'
            ? { kind: 'video' }
            : { kind: 'theme' },
      guideVolume: guide,
      resolution,
      makeVideo,
      makeInstrumental,
      instrumentalFormat,
      makeVocals,
      music: sound
    })
  }, [song, outputDir, problem, theme, title, artist, lyrics, offset, backgroundKind, imagePath, guide, resolution, makeVideo, makeInstrumental, instrumentalFormat, makeVocals, sound])

  const rootClass = `dl ${hidden ? 'view-hidden' : ''}`

  if (model === null) return <section className={rootClass} />

  if (!model.ready) {
    return (
      <section className={rootClass}>
        <div className="dl-card dl-setup">
          <h2>Set up the karaoke maker</h2>
          <p>
            To take the singer out of a song, the app uses an AI model called Demucs (made by Meta, free to use under
            the MIT licence). It is downloaded once ({model.sizeMb}&nbsp;MB), checked against a published checksum, and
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
  const filesMade = result?.success ? [result.video, result.instrumental, result.vocals].filter((p): p is string => !!p) : []

  return (
    <section className={rootClass}>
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
        <>
          <div className="dl-card">
            <div className="kk-heading">2. The lyrics</div>
            <div className="dl-row kk-wrap">
              <button disabled={busy || finding || !title.trim()} onClick={() => void findLyrics()}>
                {finding ? 'Searching…' : 'Find lyrics online'}
              </button>
              <button disabled={busy} onClick={() => void openLyricsFile()}>
                Open a lyrics file…
              </button>
              <span className="dl-muted">.lrc has timing; .srt, .vtt and .txt work too</span>
            </div>
            <p className="dl-muted kk-fine">
              Searching sends only the title, artist and length to LRCLIB (lrclib.net), a free community lyrics
              database. Lyrics are copyrighted: use them for your own karaoke.
            </p>
            <textarea
              className="kk-lyrics"
              value={lyrics}
              disabled={busy}
              spellCheck={false}
              placeholder={'Paste the lyrics here, one line per row.\nLyrics with timing look like: [01:23.45] Words of the line'}
              onChange={(e) => {
                setLyrics(e.target.value)
                setLyricsNote(null)
              }}
            />
            <div className="dl-row kk-wrap">
              <span className="dl-muted kk-grow">{[lyricsNote, describeLyrics(parsed)].filter(Boolean).join(' ')}</span>
              {parsed.timed && (
                <label className="kk-offset">
                  <span className="dl-muted">Shift lyrics</span>
                  <input
                    type="number"
                    step={0.1}
                    min={-30}
                    max={30}
                    value={offset}
                    disabled={busy}
                    aria-label="Shift lyrics in seconds"
                    onChange={(e) => setOffset(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)}
                  />
                  <span className="dl-muted">s</span>
                </label>
              )}
            </div>
            {lyricsError && <p className="trim-error">{lyricsError}</p>}
          </div>

          <div className="dl-card">
            <div className="kk-heading">3. What to make</div>
            <label className="fx-check">
              <input type="checkbox" checked={makeVideo} disabled={busy} onChange={(e) => setMakeVideo(e.target.checked)} />
              Karaoke video (MP4) with the words lighting up as they are sung
            </label>

            {makeVideo && (
              <div className="kk-video">
                <div className="dl-field">
                  <span className="dl-label">Look</span>
                  <div className="kk-themes" role="group" aria-label="Colour theme">
                    {(Object.keys(KARAOKE_THEMES) as KaraokeTheme[]).map((id) => (
                      <button
                        key={id}
                        className={`kk-theme ${theme === id && backgroundKind === 'theme' ? 'active' : ''}`}
                        style={{ background: `linear-gradient(135deg, ${cssColor(KARAOKE_THEMES[id].from)}, ${cssColor(KARAOKE_THEMES[id].to)})` }}
                        disabled={busy}
                        aria-pressed={theme === id && backgroundKind === 'theme'}
                        onClick={() => {
                          setTheme(id)
                          setBackgroundKind('theme')
                        }}
                      >
                        {KARAOKE_THEMES[id].label}
                      </button>
                    ))}
                    <button className={`kk-theme kk-plain ${backgroundKind === 'image' ? 'active' : ''}`} disabled={busy} onClick={() => void chooseImage()}>
                      {backgroundKind === 'image' && imagePath ? `Picture: ${imagePath.split(/[\\/]/).pop()}` : 'My picture…'}
                    </button>
                    {song.info.hasVideo && (
                      <button className={`kk-theme kk-plain ${backgroundKind === 'video' ? 'active' : ''}`} disabled={busy} onClick={() => setBackgroundKind('video')}>
                        The video
                      </button>
                    )}
                  </div>
                </div>
                <div className="dl-selects">
                  <label className="dl-field">
                    <span className="dl-label">Size</span>
                    <select value={resolution} disabled={busy} aria-label="Video size" onChange={(e) => setResolution(Number(e.target.value) === 720 ? 720 : 1080)}>
                      <option value={1080}>1080p (Full HD)</option>
                      <option value={720}>720p (faster)</option>
                    </select>
                  </label>
                </div>
              </div>
            )}

            <div className="dl-row kk-wrap">
              <label className="fx-check">
                <input type="checkbox" checked={makeInstrumental} disabled={busy} onChange={(e) => setMakeInstrumental(e.target.checked)} />
                Music-only track (no singer)
              </label>
              <label className="fx-check">
                <input type="checkbox" checked={makeVocals} disabled={busy} onChange={(e) => setMakeVocals(e.target.checked)} />
                Singer-only track
              </label>
              {(makeInstrumental || makeVocals) && (
                <select value={instrumentalFormat} disabled={busy} aria-label="Audio format" onChange={(e) => setInstrumentalFormat(e.target.value as InstrumentalFormat)}>
                  {(Object.keys(FORMAT_LABEL) as InstrumentalFormat[]).map((f) => (
                    <option key={f} value={f}>
                      {FORMAT_LABEL[f]}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {(makeVideo || makeInstrumental) && (
              <div className="kk-video">
                <div className="dl-row">
                  <span className="dl-label kk-grow">Background music sound</span>
                  <button
                    disabled={busy || (guide === 0 && (Object.keys(sound) as (keyof KaraokeSound)[]).every((n) => sound[n] === DEFAULT_KARAOKE_SOUND[n]))}
                    onClick={() => {
                      setSound(DEFAULT_KARAOKE_SOUND)
                      setGuide(0)
                    }}
                  >
                    Reset
                  </button>
                </div>
                <div className="kk-sliders">
                  {(Object.keys(SOUND_LABEL) as (keyof KaraokeSound)[]).map((name) => (
                    <label key={name} className="dl-field">
                      <span className="dl-label">
                        {SOUND_LABEL[name].name}: {SOUND_LABEL[name].show(sound[name])}
                      </span>
                      <input
                        type="range"
                        {...KARAOKE_SOUND_RANGES[name]}
                        value={sound[name]}
                        disabled={busy}
                        aria-label={SOUND_LABEL[name].aria}
                        onChange={(e) => setSound((s) => ({ ...s, [name]: Number(e.target.value) }))}
                      />
                    </label>
                  ))}
                  {makeVideo && (
                    <label className="dl-field">
                      <span className="dl-label">Original singer, quietly, as a guide: {guide === 0 ? 'off' : `${guide}%`}</span>
                      <input type="range" min={0} max={60} step={5} value={guide} disabled={busy} aria-label="Guide vocal level" onChange={(e) => setGuide(Number(e.target.value))} />
                    </label>
                  )}
                </div>
                <p className="dl-muted kk-fine">
                  Volume, bass, treble and key change the karaoke video and the music-only track; the guide singer is only in
                  the video. Changing the key keeps the speed, so the lyrics stay in time; big changes can sound less natural.
                </p>
              </div>
            )}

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
                  <button onClick={() => void window.api.karaoke.cancel(job.id)}>Cancel</button>
                </div>
                <div className="queue-progress-track">
                  <div className="queue-progress-fill" style={{ width: `${job.percent}%` }} />
                </div>
              </div>
            ) : (
              <div className="dl-row kk-wrap">
                <button className="primary" disabled={!!problem} onClick={start}>
                  Make karaoke
                </button>
                {problem && <span className="dl-muted">{problem}</span>}
              </div>
            )}
          </div>
        </>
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
              {result.timing === 'auto' && (
                <p className="dl-muted">
                  These lyrics had no timing, so the app timed them from where the singer sings. It is a good guess, but
                  some lines may be a little early or late. Lyrics with timing (.lrc) are exact.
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

export default Karaoke
