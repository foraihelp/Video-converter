import type {
  CodecDefinition,
  ConvertOptions,
  Effects,
  OutputContainer,
  ProcessingMode
} from '../../../shared/types'
import { DEFAULT_EFFECTS, describeEffects, hasActiveEffects } from '../../../shared/compose'
import { DEFAULT_COMPRESS } from '../../../shared/compress'
import CompressControls from './CompressControls'
import { CONTAINERS, codecsForContainer, audioCodecsForContainer, isAudioContainer } from '../../../shared/codecDefinitions'
import FrameRateField from './FrameRateField'

interface Props {
  options: ConvertOptions
  onChange: (options: ConvertOptions) => void
  onEditEffects: () => void
  /** Why the current effects can't be used, if they can't. */
  effectsError?: string
}

const GROUP_ORDER: CodecDefinition['group'][] = [
  'ProRes',
  'DNx',
  'Delivery (H.26x)',
  'Web (VPx)',
  'Legacy / Compatibility',
  'Uncompressed / Lossless'
]

function OptionsPanel({ options, onChange, onEditEffects, effectsError }: Props): React.JSX.Element {
  const update = (patch: Partial<ConvertOptions>): void => onChange({ ...options, ...patch })

  const availableCodecs = codecsForContainer(options.container)
  const availableAudio = audioCodecsForContainer(options.container)
  const selectedCodecDef = availableCodecs.find((c) => c.id === options.codec)
  const selectedAudioDef = availableAudio.find((a) => a.id === options.audioCodec)
  const [crfMin, crfMax] = selectedCodecDef?.crfRange ?? [0, 51]
  const crfValue = options.crf ?? selectedCodecDef?.defaultCrf ?? crfMin
  const bitrateValue = options.bitrateKbps ?? selectedCodecDef?.defaultBitrateKbps ?? 8000
  const audioBitrateValue = options.audioBitrateKbps ?? selectedAudioDef?.defaultBitrateKbps ?? 192

  const copyMode = options.processingMode === 'copy'
  const compressMode = options.processingMode === 'compress'
  const soundOnly = isAudioContainer(options.container)
  const effectsActive = hasActiveEffects(options.effects)
  const effectSummary = describeEffects(options.effects)

  const handleModeChange = (processingMode: ProcessingMode): void => {
    // Matroska accepts almost any source codec, so it's the safest container for a stream copy.
    if (processingMode === 'copy') {
      update({ processingMode, container: 'mkv' })
    } else if (processingMode === 'compress') {
      update({
        processingMode,
        compress: options.compress ?? DEFAULT_COMPRESS,
        container: options.container === 'mkv' ? 'mkv' : 'mp4'
      })
    } else {
      // Back to a normal conversion: make sure the codec and audio still suit the container.
      const validCodecs = codecsForContainer(options.container)
      const validAudio = audioCodecsForContainer(options.container)
      update({
        processingMode,
        codec: validCodecs.some((c) => c.id === options.codec) ? options.codec : validCodecs[0].id,
        audioCodec: validAudio.some((a) => a.id === options.audioCodec) ? options.audioCodec : validAudio[0].id
      })
    }
  }

  const handleContainerChange = (container: OutputContainer): void => {
    // Sound only: the video codec is kept for when a video container is chosen again.
    if (isAudioContainer(container)) {
      update({
        container,
        audioCodec: container === 'mp3' ? 'mp3' : options.audioCodec === 'pcm_s24le' ? 'pcm_s24le' : 'pcm_s16le'
      })
      return
    }
    const validCodecs = codecsForContainer(container)
    const validAudio = audioCodecsForContainer(container)
    const codec = validCodecs.some((c) => c.id === options.codec) ? options.codec : validCodecs[0].id
    const audioCodec = validAudio.some((a) => a.id === options.audioCodec)
      ? options.audioCodec
      : validAudio[0].id
    update({ container, codec, audioCodec })
  }

  return (
    <div className="panel">
      <h2>Output Settings</h2>

      <label className="field">
        <span>Processing</span>
        <select
          value={options.processingMode}
          onChange={(e) => handleModeChange(e.target.value as ProcessingMode)}
        >
          <option value="reencode">Convert (re-encode)</option>
          <option value="compress">Compress (smaller file)</option>
          <option value="copy">Fast copy (lossless)</option>
        </select>
      </label>
      {copyMode && (
        <p className="hint">
          Video and audio are copied untouched, so it&rsquo;s fast and lossless. A trim starts at the
          nearest keyframe before your start time. The container is locked to Matroska (.mkv), since
          it tolerates a raw stream copy from almost any source &mdash; other containers are far more
          likely to reject the result or produce a broken file.
        </p>
      )}

      {compressMode && <CompressControls options={options} onChange={onChange} />}

      {!compressMode && (
      <label className="field">
        <span>Container</span>
        <select
          value={options.container}
          disabled={copyMode}
          title={copyMode ? 'Locked to Matroska while Fast copy is on' : undefined}
          onChange={(e) => handleContainerChange(e.target.value as OutputContainer)}
        >
          {CONTAINERS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      )}

      {soundOnly && (
        <>
          {options.container === 'mp3' ? (
            <label className="field">
              <span>MP3 quality</span>
              <select
                value={options.audioBitrateKbps ?? 320}
                onChange={(e) => update({ audioBitrateKbps: Number(e.target.value) })}
              >
                {[...new Set([320, 256, 192, 128, 96, options.audioBitrateKbps ?? 320])]
                  .sort((a, b) => b - a)
                  .map((kbps) => (
                    <option key={kbps} value={kbps}>
                      {kbps} kbps
                    </option>
                  ))}
              </select>
            </label>
          ) : (
            <label className="field">
              <span>WAV quality</span>
              <select
                value={options.audioCodec === 'pcm_s24le' ? 'pcm_s24le' : 'pcm_s16le'}
                onChange={(e) => update({ audioCodec: e.target.value as ConvertOptions['audioCodec'] })}
              >
                <option value="pcm_s16le">16-bit (CD quality)</option>
                <option value="pcm_s24le">24-bit (studio)</option>
              </select>
            </label>
          )}
          <p className="hint">
            Saves only the sound, from a video or an audio file. A video with several sound tracks gives its first one.
            Trimming works as usual.
          </p>
        </>
      )}

      {!copyMode && !compressMode && !soundOnly && (
        <>
      <label className="field">
        <span>Codec</span>
        <select
          value={options.codec}
          onChange={(e) => update({ codec: e.target.value as ConvertOptions['codec'] })}
        >
          {GROUP_ORDER.map((group) => {
            const inGroup = availableCodecs.filter((c) => c.group === group)
            if (inGroup.length === 0) return null
            return (
              <optgroup key={group} label={group}>
                {inGroup.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </optgroup>
            )
          })}
        </select>
      </label>
      {selectedCodecDef && <p className="hint">{selectedCodecDef.description}</p>}

      <label className={`field checkbox ${selectedCodecDef?.supportsAlpha ? '' : 'disabled'}`}>
        <input
          type="checkbox"
          checked={options.includeAlpha}
          disabled={!selectedCodecDef?.supportsAlpha}
          onChange={(e) => update({ includeAlpha: e.target.checked })}
        />
        <span>Include alpha channel {!selectedCodecDef?.supportsAlpha && '(not supported by this codec)'}</span>
      </label>

      {selectedCodecDef?.qualityControl === 'crf' && (
        <label className="field">
          <span>Quality (CRF, lower = better): {crfValue}</span>
          <input
            type="range"
            min={crfMin}
            max={crfMax}
            value={crfValue}
            onChange={(e) => update({ crf: Number(e.target.value) })}
          />
        </label>
      )}

      {selectedCodecDef?.qualityControl === 'bitrate' && (
        <label className="field">
          <span>Bitrate (kbps)</span>
          <input
            type="number"
            min={500}
            step={500}
            value={bitrateValue}
            onChange={(e) => update({ bitrateKbps: Number(e.target.value) })}
          />
        </label>
      )}

      <hr />

      <label className="field">
        <span>Audio codec</span>
        <select
          value={options.audioCodec}
          onChange={(e) => update({ audioCodec: e.target.value as ConvertOptions['audioCodec'] })}
        >
          {availableAudio.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </label>
      {selectedAudioDef?.description && <p className="hint">{selectedAudioDef.description}</p>}

      {selectedAudioDef?.hasBitrate && (
        <label className="field">
          <span>Audio bitrate (kbps)</span>
          <input
            type="number"
            min={64}
            step={32}
            value={audioBitrateValue}
            onChange={(e) => update({ audioBitrateKbps: Number(e.target.value) })}
          />
        </label>
      )}
        </>
      )}

      {!copyMode && !soundOnly && <FrameRateField fps={options.fps} onChange={(fps) => update({ fps })} />}

      {!soundOnly && (
        <>
      <hr />

      <div className="fx-summary">
        <div className="fx-summary-head">
          <span>Effects</span>
          {effectsActive && !copyMode && (
            <button
              className="fx-reset"
              onClick={() => update({ effects: JSON.parse(JSON.stringify(DEFAULT_EFFECTS)) as Effects })}
            >
              Reset
            </button>
          )}
        </div>
        {copyMode ? (
          <p className="hint">
            Effects need the video to be re-encoded. Switch Processing to Convert to use them.
          </p>
        ) : (
          <>
            <p className="hint">
              {effectsActive
                ? effectSummary.join(' · ')
                : 'Resize, change the shape, blur, or add an image.'}
            </p>
            <p className="hint">Applies to every file. Use Edit on a file to give just that file its own.</p>
            <button onClick={onEditEffects}>{effectsActive ? 'Edit effects…' : 'Add effects…'}</button>
            {effectsError && <p className="trim-error">{effectsError}</p>}
            {effectsActive && options.codec === 'dnxhd' && (
              <p className="trim-error">
                Legacy DNxHD only allows a few fixed frame sizes. Use a DNxHR profile with effects.
              </p>
            )}
          </>
        )}
      </div>

        </>
      )}

      <label className="field checkbox">
        <input
          type="checkbox"
          checked={options.preserveMetadata}
          onChange={(e) => update({ preserveMetadata: e.target.checked })}
        />
        <span>Preserve metadata</span>
      </label>

      {!soundOnly && (
        <label className={`field checkbox ${options.container === 'mov' ? '' : 'disabled'}`}>
          <input
            type="checkbox"
            checked={options.preserveTimecode}
            disabled={options.container !== 'mov'}
            onChange={(e) => update({ preserveTimecode: e.target.checked })}
          />
          <span>
            Preserve timecode track {options.container !== 'mov' && '(QuickTime-only)'}
            {options.container === 'mov' && !copyMode && options.fps !== undefined && '(not kept with a new frame rate)'}
          </span>
        </label>
      )}
    </div>
  )
}

export default OptionsPanel
