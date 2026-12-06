import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AudioFormat,
  DownloadChoice,
  DownloadRequest,
  DownloaderSetupEvent,
  DownloaderStatus,
  LinkInfo,
  VideoContainer
} from '../../../shared/types'
import {
  AUDIO_BITRATES,
  AUDIO_FORMATS,
  VIDEO_CONTAINERS,
  describeChoice,
  formatDuration,
  isLossy,
  qualityOptions,
  sanitizeFolderName,
  totalDuration,
  validateChoice
} from '../../../shared/download'

interface Props {
  hidden: boolean
  onSendToConverter: (paths: string[]) => void
  onSendToKaraoke: (path: string) => void
}

type ItemStatus = 'queued' | 'downloading' | 'processing' | 'done' | 'error' | 'canceled'

interface DownloadItem {
  id: string
  title: string
  label: string
  request: DownloadRequest
  status: ItemStatus
  percent: number
  speed?: string
  eta?: string
  filePath?: string
  error?: string
}

/** How many downloads run at the same time; the rest wait their turn. */
const MAX_PARALLEL = 2

const DIR_KEY = 'vc.downloadDir'
const PREFS_KEY = 'vc.downloadPrefs'

/** Everything the format pickers hold, so switching Video/Audio doesn't lose either side. */
interface Prefs {
  kind: 'video' | 'audio'
  container: VideoContainer
  maxHeight: number | null
  format: AudioFormat
  bitrateKbps?: number
}

const DEFAULT_PREFS: Prefs = { kind: 'video', container: 'mp4', maxHeight: 1080, format: 'mp3' }

function choiceOf(prefs: Prefs, heights?: number[]): DownloadChoice {
  if (prefs.kind === 'audio') {
    return {
      kind: 'audio',
      format: prefs.format,
      bitrateKbps: isLossy(prefs.format) ? prefs.bitrateKbps : undefined
    }
  }
  // A cap the video doesn't reach (1080p chosen, 720p video) is the same as "best".
  const offered = qualityOptions(heights).some((o) => o.value === prefs.maxHeight)
  return { kind: 'video', container: prefs.container, maxHeight: offered ? prefs.maxHeight : null }
}

function readPrefs(): Prefs {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<Prefs> | null
    if (!parsed) return DEFAULT_PREFS
    const prefs: Prefs = {
      kind: parsed.kind === 'audio' ? 'audio' : 'video',
      container: parsed.container ?? DEFAULT_PREFS.container,
      maxHeight: parsed.maxHeight === undefined ? DEFAULT_PREFS.maxHeight : parsed.maxHeight,
      format: parsed.format ?? DEFAULT_PREFS.format,
      bitrateKbps: parsed.bitrateKbps
    }
    const bad =
      validateChoice({ kind: 'video', container: prefs.container, maxHeight: prefs.maxHeight }) ||
      validateChoice({ kind: 'audio', format: prefs.format, bitrateKbps: prefs.bitrateKbps })
    return bad ? DEFAULT_PREFS : prefs
  } catch {
    return DEFAULT_PREFS
  }
}

function savePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // Not fatal: the choice just isn't remembered.
  }
}

function readSavedDir(): string | null {
  try {
    return localStorage.getItem(DIR_KEY)
  } catch {
    return null
  }
}

function saveDir(dir: string): void {
  try {
    localStorage.setItem(DIR_KEY, dir)
  } catch {
    // Not fatal: the folder just isn't remembered.
  }
}

const isActive = (s: ItemStatus): boolean => s === 'downloading' || s === 'processing'

function statusText(item: DownloadItem): string {
  switch (item.status) {
    case 'queued':
      return 'Waiting…'
    case 'downloading':
      return [`${Math.round(item.percent)}%`, item.speed, item.eta && `${item.eta} left`]
        .filter(Boolean)
        .join(' · ')
    case 'processing':
      return 'Finishing up…'
    case 'done':
      return 'Done'
    case 'canceled':
      return 'Canceled'
    case 'error':
      return `Error: ${item.error ?? 'unknown'}`
  }
}

function Downloader({ hidden, onSendToConverter, onSendToKaraoke }: Props): React.JSX.Element {
  const [tool, setTool] = useState<DownloaderStatus | null>(null)
  const [setup, setSetup] = useState<{ running: boolean; event?: DownloaderSetupEvent; error?: string }>({
    running: false
  })

  const [url, setUrl] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [link, setLink] = useState<LinkInfo | null>(null)
  const [prefs, setPrefs] = useState<Prefs>(readPrefs)
  const [outputDir, setOutputDir] = useState<string | null>(readSavedDir())
  const [items, setItems] = useState<DownloadItem[]>([])

  // Playlist options. Positions (not ids) because some sites list the same id twice.
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [ownFolder, setOwnFolder] = useState(true)
  const [numbered, setNumbered] = useState(true)

  const started = useRef(new Set<string>())

  useEffect(() => {
    void window.api.downloader.getStatus().then(setTool)
    if (!readSavedDir()) void window.api.downloader.getDefaultDir().then(setOutputDir)
  }, [])

  useEffect(() => {
    const offSetup = window.api.downloader.onSetupProgress((event) =>
      setSetup((s) => ({ ...s, event }))
    )
    const offProgress = window.api.downloader.onProgress((p) =>
      setItems((prev) =>
        prev.map((i) =>
          i.id === p.id && isActive(i.status)
            ? { ...i, status: p.stage, percent: p.percent, speed: p.speed, eta: p.eta }
            : i
        )
      )
    )
    const offDone = window.api.downloader.onDone((d) =>
      setItems((prev) =>
        prev.map((i) => {
          if (i.id !== d.id) return i
          if (d.success) return { ...i, status: 'done', percent: 100, filePath: d.filePath }
          return d.error === 'Canceled'
            ? { ...i, status: 'canceled' }
            : { ...i, status: 'error', error: d.error }
        })
      )
    )
    return () => {
      offSetup()
      offProgress()
      offDone()
    }
  }, [])

  // The queue: start waiting items while fewer than MAX_PARALLEL are running.
  useEffect(() => {
    const running = items.filter((i) => isActive(i.status)).length
    const next = items
      .filter((i) => i.status === 'queued' && !started.current.has(i.id))
      .slice(0, Math.max(0, MAX_PARALLEL - running))
    if (next.length === 0) return
    for (const item of next) {
      started.current.add(item.id)
      void window.api.downloader.start(item.request)
    }
    const ids = new Set(next.map((i) => i.id))
    setItems((prev) => prev.map((i) => (ids.has(i.id) ? { ...i, status: 'downloading' } : i)))
  }, [items])

  const updatePrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch }
      savePrefs(next)
      return next
    })
  }, [])

  const runSetup = useCallback(async (mode: 'setup' | 'update') => {
    setSetup({ running: true })
    const result =
      mode === 'setup' ? await window.api.downloader.setup() : await window.api.downloader.update()
    if (result.ok) {
      setSetup({ running: false })
      setTool(await window.api.downloader.getStatus())
    } else {
      setSetup({ running: false, error: result.error })
    }
  }, [])

  const lookUp = useCallback(
    async (target: string) => {
      if (!target.trim() || fetching) return
      setFetching(true)
      setFetchError(null)
      setLink(null)
      const result = await window.api.downloader.getInfo(target.trim())
      setFetching(false)
      if (!result.ok) {
        setFetchError(result.error)
        return
      }
      setLink(result.link)
      if (result.link.kind === 'playlist') {
        setSelected(new Set(result.link.playlist.entries.map((_, i) => i)))
      }
    },
    [fetching]
  )

  const chooseFolder = useCallback(async () => {
    const dir = await window.api.chooseOutputDir()
    if (dir) {
      setOutputDir(dir)
      saveDir(dir)
    }
  }, [])

  const heights = link?.kind === 'video' ? link.info.heights : undefined
  const choice = useMemo(() => choiceOf(prefs, heights), [prefs, heights])
  const choiceName = describeChoice(choice)

  const enqueue = useCallback(
    (entries: Array<{ title: string; request: Omit<DownloadRequest, 'id'> }>) => {
      const added: DownloadItem[] = entries.map(({ title, request }) => {
        const id = crypto.randomUUID()
        return {
          id,
          title,
          label: describeChoice(request.choice),
          request: { ...request, id },
          status: 'queued',
          percent: 0
        }
      })
      // New downloads go on top, but a playlist keeps its own order.
      setItems((prev) => [...added, ...prev])
    },
    []
  )

  const downloadVideo = useCallback(() => {
    if (link?.kind !== 'video' || !outputDir) return
    enqueue([
      { title: link.info.title, request: { url: link.info.url, choice, outputDir } }
    ])
  }, [link, choice, outputDir, enqueue])

  const downloadPlaylist = useCallback(() => {
    if (link?.kind !== 'playlist' || !outputDir) return
    const { playlist } = link
    const width = Math.max(2, String(playlist.entries.length).length)
    const subfolder = ownFolder ? sanitizeFolderName(playlist.title) : undefined
    const chosen = playlist.entries
      .map((entry, position) => ({ entry, position }))
      .filter(({ position }) => selected.has(position))
    enqueue(
      chosen.map(({ entry, position }) => ({
        title: entry.title,
        request: {
          url: entry.url,
          choice,
          outputDir,
          subfolder,
          index: numbered ? position + 1 : undefined,
          indexWidth: width
        }
      }))
    )
  }, [link, outputDir, ownFolder, numbered, selected, choice, enqueue])

  const cancelItem = useCallback((item: DownloadItem) => {
    if (item.status === 'queued') {
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, status: 'canceled' } : i)))
    } else {
      void window.api.downloader.cancel(item.id)
    }
  }, [])

  const cancelAll = useCallback(() => {
    setItems((prev) => prev.map((i) => (i.status === 'queued' ? { ...i, status: 'canceled' } : i)))
    for (const item of items) if (isActive(item.status)) void window.api.downloader.cancel(item.id)
  }, [items])

  const rootClass = `dl ${hidden ? 'view-hidden' : ''}`

  if (tool === null) {
    return <section className={rootClass} />
  }

  if (!tool.ready) {
    return (
      <section className={rootClass}>
        <div className="dl-card dl-setup">
          <h2>Set up the downloader</h2>
          <p>
            Downloading videos needs two small helper programs. They&rsquo;re fetched once from their
            official GitHub releases, checked against published checksums, and kept in the
            app&rsquo;s data folder:
          </p>
          <ul>
            <li>
              <strong>yt-dlp</strong> &mdash; the open-source downloader (about 18&nbsp;MB, updates
              itself as sites change)
            </li>
            <li>
              <strong>QuickJS</strong> &mdash; a tiny JavaScript engine YouTube requires (about
              2&nbsp;MB)
            </li>
          </ul>
          {setup.running ? (
            <>
              <p className="dl-muted">
                {setup.event?.step ?? 'Starting…'}
                {setup.event?.percent !== undefined && ` ${Math.round(setup.event.percent)}%`}
              </p>
              <div className="queue-progress-track">
                <div
                  className="queue-progress-fill"
                  style={{ width: `${Math.round(setup.event?.percent ?? 0)}%` }}
                />
              </div>
            </>
          ) : (
            <button className="primary" onClick={() => void runSetup('setup')}>
              Set up downloader
            </button>
          )}
          {setup.error && <p className="trim-error">{setup.error}</p>}
        </div>
      </section>
    )
  }

  const containerHint = VIDEO_CONTAINERS.find((c) => c.id === prefs.container)?.hint
  const audioHint = AUDIO_FORMATS.find((f) => f.id === prefs.format)?.hint
  const showBitrate = prefs.kind === 'audio' && isLossy(prefs.format)

  const formatPicker = (
    <div className="dl-format">
      <div className="dl-seg" role="group" aria-label="What to save">
        <button
          className={prefs.kind === 'video' ? 'active' : ''}
          aria-pressed={prefs.kind === 'video'}
          onClick={() => updatePrefs({ kind: 'video' })}
        >
          Video
        </button>
        <button
          className={prefs.kind === 'audio' ? 'active' : ''}
          aria-pressed={prefs.kind === 'audio'}
          onClick={() => updatePrefs({ kind: 'audio' })}
        >
          Audio only
        </button>
      </div>

      {prefs.kind === 'video' ? (
        <>
          <div className="dl-selects">
            <label className="dl-field">
              <span className="dl-label">Quality</span>
              <select
                aria-label="Video quality"
                value={choice.kind === 'video' && choice.maxHeight !== null ? choice.maxHeight : ''}
                onChange={(e) =>
                  updatePrefs({ maxHeight: e.target.value === '' ? null : Number(e.target.value) })
                }
              >
                {qualityOptions(heights).map((o) => (
                  <option key={String(o.value)} value={o.value ?? ''}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="dl-field">
              <span className="dl-label">Format</span>
              <select
                aria-label="Video format"
                value={prefs.container}
                onChange={(e) => updatePrefs({ container: e.target.value as VideoContainer })}
              >
                {VIDEO_CONTAINERS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="dl-muted dl-hint">{containerHint}</p>
        </>
      ) : (
        <>
          <div className="dl-selects">
            <label className="dl-field">
              <span className="dl-label">Format</span>
              <select
                aria-label="Audio format"
                value={prefs.format}
                onChange={(e) => updatePrefs({ format: e.target.value as AudioFormat })}
              >
                {AUDIO_FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            {showBitrate && (
              <label className="dl-field">
                <span className="dl-label">Quality</span>
                <select
                  aria-label="Audio quality"
                  value={prefs.bitrateKbps ?? ''}
                  onChange={(e) =>
                    updatePrefs({ bitrateKbps: e.target.value === '' ? undefined : Number(e.target.value) })
                  }
                >
                  <option value="">Best</option>
                  {AUDIO_BITRATES.map((k) => (
                    <option key={k} value={k}>
                      {k} kbps
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <p className="dl-muted dl-hint">{audioHint}</p>
        </>
      )}
    </div>
  )

  const folderRow = (
    <div className="dl-row dl-folder">
      <span className="dl-muted dl-folder-path" title={outputDir ?? ''}>
        Save to: {outputDir ?? '…'}
      </span>
      <button onClick={() => void chooseFolder()}>Choose…</button>
    </div>
  )

  const unfinished = items.filter((i) => i.status === 'queued' || isActive(i.status)).length
  const finished = items.length - unfinished

  return (
    <section className={rootClass}>
      <div className="dl-card">
        <label className="dl-label" htmlFor="dl-url">
          Link to a video, a song or a playlist
        </label>
        <div className="dl-row">
          <input
            id="dl-url"
            className="dl-input"
            type="text"
            value={url}
            placeholder="Paste a link — YouTube, Vimeo, SoundCloud and many more sites"
            spellCheck={false}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void lookUp(url)}
          />
          <button className="primary" disabled={!url.trim() || fetching} onClick={() => void lookUp(url)}>
            {fetching ? 'Looking up…' : 'Look up'}
          </button>
        </div>
        {fetchError && <p className="trim-error">{fetchError}</p>}

        {link?.kind === 'video' && (
          <div className="dl-info">
            {link.info.thumbnail && <img className="dl-thumb" src={link.info.thumbnail} alt="" />}
            <div className="dl-info-body">
              <div className="dl-title">{link.info.title}</div>
              <div className="dl-muted">
                {[link.info.uploader, link.info.durationSec !== undefined && formatDuration(link.info.durationSec)]
                  .filter(Boolean)
                  .join(' · ')}
              </div>

              {link.playlistUrl && (
                <div className="dl-notice">
                  <span>This video is part of a playlist.</span>
                  <button disabled={fetching} onClick={() => void lookUp(link.playlistUrl!)}>
                    Load the whole playlist
                  </button>
                </div>
              )}

              {link.info.isLive ? (
                <p className="trim-error">Live streams can&rsquo;t be downloaded.</p>
              ) : (
                <>
                  {formatPicker}
                  {folderRow}
                  <button className="primary" disabled={!outputDir} onClick={downloadVideo}>
                    Download as {choiceName}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {link?.kind === 'playlist' && (
          <div className="dl-playlist">
            <div className="dl-title">{link.playlist.title}</div>
            <div className="dl-muted">
              {[
                link.playlist.uploader,
                `${link.playlist.entries.length} ${link.playlist.entries.length === 1 ? 'item' : 'items'}`,
                totalDuration(link.playlist.entries) > 0 &&
                  `${formatDuration(totalDuration(link.playlist.entries))} in total`
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {link.playlist.truncated && (
              <p className="dl-muted">Only the first {link.playlist.entries.length} items are listed.</p>
            )}
            {link.playlist.skipped > 0 && (
              <p className="dl-muted">
                {link.playlist.skipped} {link.playlist.skipped === 1 ? 'item was' : 'items were'} left
                out because {link.playlist.skipped === 1 ? 'it is' : 'they are'} private or no longer
                available.
              </p>
            )}

            <div className="dl-row dl-pl-bar">
              <button
                onClick={() => setSelected(new Set(link.playlist.entries.map((_, i) => i)))}
                disabled={selected.size === link.playlist.entries.length}
              >
                Select all
              </button>
              <button onClick={() => setSelected(new Set())} disabled={selected.size === 0}>
                Select none
              </button>
              <span className="dl-muted">
                {selected.size} selected
                {selected.size > 0 &&
                  totalDuration(link.playlist.entries.filter((_, i) => selected.has(i))) > 0 &&
                  ` · ${formatDuration(totalDuration(link.playlist.entries.filter((_, i) => selected.has(i))))}`}
              </span>
            </div>

            <ul className="dl-entries" aria-label="Playlist items">
              {link.playlist.entries.map((entry, i) => (
                <li key={`${entry.id}-${i}`}>
                  <label className="dl-entry">
                    <input
                      type="checkbox"
                      checked={selected.has(i)}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) next.add(i)
                          else next.delete(i)
                          return next
                        })
                      }
                    />
                    <span className="dl-entry-n">{i + 1}</span>
                    <span className="dl-entry-title" title={entry.title}>
                      {entry.title}
                    </span>
                    <span className="dl-muted dl-entry-dur">{formatDuration(entry.durationSec)}</span>
                  </label>
                </li>
              ))}
            </ul>

            {formatPicker}

            <label className="fx-check">
              <input type="checkbox" checked={ownFolder} onChange={(e) => setOwnFolder(e.target.checked)} />
              Save into a folder named after the playlist
            </label>
            <label className="fx-check">
              <input type="checkbox" checked={numbered} onChange={(e) => setNumbered(e.target.checked)} />
              Number the files so they keep the playlist&rsquo;s order
            </label>

            {folderRow}
            <button className="primary dl-start" disabled={!outputDir || selected.size === 0} onClick={downloadPlaylist}>
              Download {selected.size} {selected.size === 1 ? 'item' : 'items'} as {choiceName}
            </button>
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="dl-list">
          <div className="dl-row dl-list-bar">
            <span className="dl-muted">
              {unfinished > 0 ? `${unfinished} in progress or waiting` : 'All finished'}
              {finished > 0 && unfinished > 0 && ` · ${finished} finished`}
            </span>
            <span className="dl-spacer" />
            {unfinished > 0 && <button onClick={cancelAll}>Cancel all</button>}
            {finished > 0 && (
              <button
                onClick={() => setItems((prev) => prev.filter((i) => i.status === 'queued' || isActive(i.status)))}
              >
                Clear finished
              </button>
            )}
          </div>
          {items.map((item) => (
            <div
              key={item.id}
              className={`queue-row status-${
                item.status === 'canceled' || item.status === 'queued'
                  ? 'pending'
                  : item.status === 'processing'
                    ? 'running'
                    : item.status
              }`}
            >
              <div className="queue-row-main">
                <span className="queue-filename" title={item.title}>
                  {item.title} · {item.label}
                </span>
                <span
                  className={`queue-status status-text-${
                    item.status === 'done' ? 'done' : item.status === 'error' ? 'error' : 'running'
                  }`}
                >
                  {statusText(item)}
                </span>
              </div>
              <div className="queue-progress-track">
                <div className="queue-progress-fill" style={{ width: `${Math.round(item.percent)}%` }} />
              </div>
              <div className="queue-row-actions">
                {(item.status === 'queued' || isActive(item.status)) && (
                  <button onClick={() => cancelItem(item)}>Cancel</button>
                )}
                {item.status === 'done' && item.filePath && (
                  <>
                    <button onClick={() => void window.api.downloader.showInFolder(item.filePath!)}>
                      Show in folder
                    </button>
                    <button onClick={() => onSendToConverter([item.filePath!])}>Convert / trim…</button>
                    <button onClick={() => onSendToKaraoke(item.filePath!)}>Make karaoke…</button>
                  </>
                )}
                {item.status !== 'queued' && !isActive(item.status) && (
                  <button onClick={() => setItems((prev) => prev.filter((i) => i.id !== item.id))}>
                    Remove
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="dl-footer">
        <span>
          yt-dlp {tool.version}
          {setup.running && ` — ${setup.event?.step ?? 'working…'}`}
        </span>
        <button disabled={setup.running} onClick={() => void runSetup('update')}>
          Update downloader
        </button>
        {setup.error && <span className="trim-error">{setup.error}</span>}
      </div>
      <p className="dl-muted dl-note">
        Only download videos you own or have permission to save; downloading can breach a
        site&rsquo;s terms of service.
      </p>
    </section>
  )
}

export default Downloader
