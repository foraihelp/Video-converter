import { existsSync } from 'node:fs'
import { extname } from 'node:path'

/**
 * The wanted path, or "name (2).ext", "name (3).ext"… when something is already there, so a
 * conversion never replaces a file: not an earlier result, and not the source itself.
 */
export function freeOutputPath(wanted: string): string {
  const ext = extname(wanted)
  const stem = wanted.slice(0, wanted.length - ext.length)
  let path = wanted
  for (let n = 2; existsSync(path); n++) path = `${stem} (${n})${ext}`
  return path
}
