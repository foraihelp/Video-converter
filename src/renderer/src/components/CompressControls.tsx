import type { CompressSettings, ConvertOptions } from '../../../shared/types'
import {
  COMPRESS_AUDIO_KBPS,
  COMPRESS_CODECS,
  COMPRESS_HEIGHTS,
  COMPRESS_LEVELS,
  DEFAULT_COMPRESS,
  SIZE_SHORTCUTS,
  validateCompress
} from '../../../shared/compress'
import { NumberField } from './EffectFields'

interface Props {
  options: ConvertOptions
  onChange: (options: ConvertOptions) => void
}

/** The "Compress" part of the Output Settings: make files smaller by quality or to fit a size. */
function CompressControls({ options, onChange }: Props): React.JSX.Element {
  const c: CompressSettings = options.compress ?? DEFAULT_COMPRESS
  const set = (patch: Partial<CompressSettings>): void => onChange({ ...options, compress: { ...c, ...patch } })
  const problem = validateCompress(c)
  const level = COMPRESS_LEVELS.find((l) => l.id === c.level)
  const codec = COMPRESS_CODECS.find((x) => x.id === c.codec)

  return (
    <div className="compress">
      <div className="dl-seg" role="group" aria-label="Compress by">
        <button
          className={c.goal === 'quality' ? 'active' : ''}
          aria-pressed={c.goal === 'quality'}
          onClick={() => set({ goal: 'quality' })}
        >
          By quality
        </button>
        <button
          className={c.goal === 'size' ? 'active' : ''}
          aria-pressed={c.goal === 'size'}
          onClick={() => set({ goal: 'size' })}
        >
          To a file size
        </button>
      </div>

      {c.goal === 'quality' ? (
        <>
          <label className="field">
            <span>Quality</span>
            <select value={c.level} aria-label="Compression quality" onChange={(e) => set({ level: e.target.value as CompressSettings['level'] })}>
              {COMPRESS_LEVELS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          {level && <p className="hint">{level.hint}</p>}
        </>
      ) : (
        <>
          <label className="field">
            <span>Each file at most (MB)</span>
            <NumberField
              label="Target size in megabytes"
              value={c.targetMB}
              onChange={(v) => set({ targetMB: v ?? 0 })}
              placeholder="25"
            />
          </label>
          <div className="compress-shortcuts">
            {SIZE_SHORTCUTS.map((s) => (
              <button key={s.mb} className={c.targetMB === s.mb ? 'active' : ''} onClick={() => set({ targetMB: s.mb })}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="hint">
            Each file is squeezed to fit, so a longer video gets a lower quality than a shorter one. Taking
            the picture size down below helps a lot when the file is long.
          </p>
        </>
      )}

      <label className="field">
        <span>Video format</span>
        <select value={c.codec} aria-label="Video codec" onChange={(e) => set({ codec: e.target.value as CompressSettings['codec'] })}>
          {COMPRESS_CODECS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </label>
      {codec && <p className="hint">{codec.hint}</p>}

      <label className="field">
        <span>Picture size</span>
        <select
          value={c.maxHeight ?? ''}
          aria-label="Largest picture size"
          onChange={(e) => set({ maxHeight: e.target.value === '' ? null : Number(e.target.value) })}
        >
          <option value="">Keep the original size</option>
          {COMPRESS_HEIGHTS.map((h) => (
            <option key={h} value={h}>
              Down to {h}p if bigger
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Audio</span>
        <select value={c.audioKbps} aria-label="Audio quality" onChange={(e) => set({ audioKbps: Number(e.target.value) })}>
          {COMPRESS_AUDIO_KBPS.map((k) => (
            <option key={k} value={k}>
              {k === 0 ? 'Remove the sound' : `${k} kbps AAC`}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Save as</span>
        <select value={options.container} aria-label="Container" onChange={(e) => onChange({ ...options, container: e.target.value as ConvertOptions['container'] })}>
          <option value="mp4">MP4 (plays everywhere)</option>
          <option value="mkv">MKV</option>
        </select>
      </label>

      {problem && <p className="trim-error">{problem}</p>}
    </div>
  )
}

export default CompressControls
