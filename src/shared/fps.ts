// The frame rate a conversion can be changed to. Frames are dropped or repeated to reach it: the video
// keeps its length and speed, and no in-between frames are invented.

export const FPS_PRESETS: Array<{ value: number; label: string }> = [
  { value: 23.976, label: '23.976 fps (film, NTSC)' },
  { value: 24, label: '24 fps (cinema)' },
  { value: 25, label: '25 fps (PAL TV)' },
  { value: 29.97, label: '29.97 fps (NTSC TV)' },
  { value: 30, label: '30 fps' },
  { value: 50, label: '50 fps' },
  { value: 59.94, label: '59.94 fps' },
  { value: 60, label: '60 fps' }
]

export const MIN_FPS = 1
export const MAX_FPS = 240

export function isValidFps(fps: number): boolean {
  return Number.isFinite(fps) && fps >= MIN_FPS && fps <= MAX_FPS
}

/** What ffmpeg is told. The "NTSC" rates are exact fractions, not the rounded numbers people write. */
export function fpsArg(fps: number): string {
  if (fps === 23.976) return '24000/1001'
  if (fps === 29.97) return '30000/1001'
  if (fps === 59.94) return '60000/1001'
  return String(fps)
}
