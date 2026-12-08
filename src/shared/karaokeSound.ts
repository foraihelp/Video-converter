// Adjustments to the background music of a karaoke: how loud it is, its bass and treble, and the key
// it is in. Plain TypeScript so the app, the screen and the tests share one set of rules.

import type { KaraokeSound } from './types'

export const DEFAULT_KARAOKE_SOUND: KaraokeSound = { volume: 100, bass: 0, treble: 0, key: 0 }

export const KARAOKE_SOUND_RANGES: Record<keyof KaraokeSound, { min: number; max: number; step: number }> = {
  volume: { min: 25, max: 150, step: 5 }, // percent
  bass: { min: -10, max: 10, step: 1 }, // decibels
  treble: { min: -10, max: 10, step: 1 }, // decibels
  key: { min: -6, max: 6, step: 1 } // semitones
}

export function validateKaraokeSound(sound: KaraokeSound | undefined): string | undefined {
  if (!sound || typeof sound !== 'object') return 'The music settings are missing.'
  for (const name of Object.keys(KARAOKE_SOUND_RANGES) as (keyof KaraokeSound)[]) {
    const { min, max } = KARAOKE_SOUND_RANGES[name]
    const value = sound[name]
    if (!Number.isFinite(value) || value < min || value > max) return `The music ${name} setting is out of range.`
  }
  if (!Number.isInteger(sound.key)) return 'The key can only move by whole semitones.'
  return undefined
}

/**
 * The ffmpeg audio filter for these settings, or null when nothing is changed. The volume is not
 * here: it is applied while the music is mixed, so it does not also change the guide singer.
 * Changing the key keeps the speed, so the lyrics stay in time. The limiter at the end stops a
 * boost from distorting.
 */
export function karaokeSoundFilter(sound: KaraokeSound): string | null {
  const unchanged = (Object.keys(DEFAULT_KARAOKE_SOUND) as (keyof KaraokeSound)[]).every(
    (name) => sound[name] === DEFAULT_KARAOKE_SOUND[name]
  )
  if (unchanged) return null
  const filters: string[] = []
  if (sound.bass !== 0) filters.push(`bass=g=${sound.bass}`)
  if (sound.treble !== 0) filters.push(`treble=g=${sound.treble}`)
  if (sound.key !== 0) filters.push(`rubberband=pitch=${Math.pow(2, sound.key / 12).toFixed(6)}:channels=together`)
  filters.push('alimiter=limit=0.98:level=false:latency=true')
  return filters.join(',')
}

/** "+2" → "2 semitones higher", and so on, for the screen. */
export function describeKey(key: number): string {
  if (key === 0) return 'original'
  return `${Math.abs(key)} semitone${Math.abs(key) === 1 ? '' : 's'} ${key > 0 ? 'higher' : 'lower'}`
}
