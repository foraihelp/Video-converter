import { useState } from 'react'
import { FPS_PRESETS, isValidFps, MAX_FPS, MIN_FPS } from '../../../shared/fps'

interface Props {
  fps: number | undefined
  onChange: (fps: number | undefined) => void
}

/** Keep the source's frame rate, pick a common one, or type one. */
function FrameRateField({ fps, onChange }: Props): React.JSX.Element {
  // Remembered separately, so typing "24" in the box does not make the box vanish.
  const [typing, setTyping] = useState(fps !== undefined && !FPS_PRESETS.some((p) => p.value === fps))
  const value = typing ? 'custom' : fps === undefined ? 'source' : String(fps)

  return (
    <>
      <label className="field">
        <span>Frame rate (FPS)</span>
        <select
          aria-label="Frame rate"
          value={value}
          onChange={(e) => {
            const chosen = e.target.value
            setTyping(chosen === 'custom')
            if (chosen === 'source') onChange(undefined)
            else if (chosen === 'custom') onChange(fps ?? 15)
            else onChange(Number(chosen))
          }}
        >
          <option value="source">Same as the source</option>
          {FPS_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom…</option>
        </select>
      </label>
      {typing && (
        <label className="field">
          <span>Frames per second</span>
          <input
            type="number"
            aria-label="Custom frames per second"
            min={MIN_FPS}
            max={MAX_FPS}
            step="any"
            value={fps === undefined || Number.isNaN(fps) ? '' : fps}
            onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
          />
        </label>
      )}
      {fps !== undefined && !isValidFps(fps) && (
        <p className="trim-error">
          The frame rate must be between {MIN_FPS} and {MAX_FPS}.
        </p>
      )}
      {fps !== undefined && isValidFps(fps) && (
        <p className="hint">
          Frames are dropped or repeated to reach this rate. The video keeps its length and speed; a higher rate does
          not make motion smoother.
        </p>
      )}
    </>
  )
}

export default FrameRateField
