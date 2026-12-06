import type { KaraokeTheme } from './types'

export interface LyricWord {
  text: string
  startSec: number
}

export interface LyricLine {
  text: string
  /** Missing until the line has been timed. */
  startSec?: number
  endSec?: number
  /** Word starts, when the lyrics came with them (enhanced LRC). */
  words?: LyricWord[]
}

export interface ParsedLyrics {
  lines: LyricLine[]
  /** Every line has a start time. */
  timed: boolean
}

// ---- parsing ------------------------------------------------------------------------------------

const LRC_TAG = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
const LRC_WORD_TAG = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g
const LRC_META = /^\[([a-z]+):([^\]]*)\]$/i

function toSeconds(min: string, sec: string, frac?: string): number {
  const fraction = frac ? Number(frac) / 10 ** frac.length : 0
  return Number(min) * 60 + Number(sec) + fraction
}

function timecode(text: string): number | undefined {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(text.trim())
  if (!m) return undefined
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 10 ** m[4].length
}

function parseCues(text: string): LyricLine[] {
  const lines: LyricLine[] = []
  for (const block of text.split(/\n{2,}/)) {
    const rows = block.split('\n').map((r) => r.trim()).filter(Boolean)
    const at = rows.findIndex((r) => r.includes('-->'))
    if (at < 0) continue
    const [from, to] = rows[at].split('-->').map((s) => s.trim().split(/\s+/)[0])
    const start = timecode(from)
    const end = timecode(to)
    const body = rows
      .slice(at + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (start === undefined || !body) continue
    lines.push({ text: body, startSec: start, endSec: end })
  }
  return lines
}

function parseLrc(text: string): { lines: LyricLine[]; found: boolean } {
  const out: LyricLine[] = []
  let offsetSec = 0
  let found = false
  for (const raw of text.split('\n')) {
    const row = raw.trim()
    if (!row) continue
    const meta = LRC_META.exec(row)
    if (meta && !/^\d/.test(meta[1])) {
      if (meta[1].toLowerCase() === 'offset') {
        const ms = Number(meta[2])
        if (Number.isFinite(ms)) offsetSec = -ms / 1000 // positive offset = lyrics come earlier
      }
      continue
    }
    const starts: number[] = []
    let lastTagEnd = 0
    LRC_TAG.lastIndex = 0
    for (let m = LRC_TAG.exec(row); m && m.index === lastTagEnd; m = LRC_TAG.exec(row)) {
      starts.push(toSeconds(m[1], m[2], m[3]))
      lastTagEnd = LRC_TAG.lastIndex
    }
    if (starts.length === 0) continue
    found = true
    let body = row.slice(lastTagEnd).trim()

    // Enhanced LRC: <mm:ss.xx>word<mm:ss.xx>word
    let words: LyricWord[] | undefined
    if (LRC_WORD_TAG.test(body)) {
      words = []
      LRC_WORD_TAG.lastIndex = 0
      const pieces = body.split(LRC_WORD_TAG)
      // split with 3 capture groups: [text0, min, sec, frac, text1, ...]
      for (let i = 1; i + 3 < pieces.length + 1; i += 4) {
        const t = (pieces[i + 3] ?? '').replace(/\s+/g, ' ')
        if (t.trim()) words.push({ text: t, startSec: toSeconds(pieces[i], pieces[i + 1], pieces[i + 2]) })
      }
      body = (pieces[0] + words.map((w) => w.text).join('')).replace(/\s+/g, ' ').trim()
      if (words.length === 0) words = undefined
    }
    for (const startSec of starts) {
      out.push({
        text: body,
        startSec: startSec + offsetSec,
        words: words?.map((w) => ({ text: w.text, startSec: w.startSec + offsetSec }))
      })
    }
  }
  out.sort((a, b) => a.startSec! - b.startSec!)

  // A timed line with no words only says where the previous line stops.
  const lines: LyricLine[] = []
  for (const line of out) {
    if (line.text) lines.push(line)
    else if (lines.length > 0 && lines[lines.length - 1].endSec === undefined) {
      lines[lines.length - 1].endSec = line.startSec
    }
  }
  return { lines, found }
}

/** Section labels like [Chorus] or (Verse 2) are not words to sing. */
const SECTION_LABEL = /^[[(]\s*(verse|chorus|bridge|intro|outro|hook|pre[- ]?chorus|refrain|interlude|solo|instrumental|break)[^\])]*[\])]:?$/i

export function parseLyrics(input: string): ParsedLyrics {
  const text = input.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trim()
  if (!text) return { lines: [], timed: false }

  if (/^WEBVTT/i.test(text) || /\d{1,2}:\d{2}[.,]\d{1,3}\s*-->/.test(text)) {
    const cues = parseCues(text)
    if (cues.length > 0) return { lines: cues, timed: true }
  }

  const lrc = parseLrc(text)
  if (lrc.found && lrc.lines.length > 0) return { lines: lrc.lines, timed: true }

  const plain = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !SECTION_LABEL.test(l) && !LRC_META.test(l))
    .map((l) => ({ text: l }))
  return { lines: plain, timed: false }
}

/** The lyrics as LRC text (what the online lookup returns is already this). */
export function describeLyrics(parsed: ParsedLyrics): string {
  if (parsed.lines.length === 0) return 'No lyrics yet.'
  const n = parsed.lines.length
  const count = `${n} ${n === 1 ? 'line' : 'lines'}`
  return parsed.timed
    ? `${count}, with timing.`
    : `${count}, without timing. They will be timed from the singing, which is approximate.`
}

// ---- timing -------------------------------------------------------------------------------------

export interface Span {
  startSec: number
  endSec: number
}

/**
 * Where the voice is singing, from an energy-per-frame measure of the isolated vocals. Quiet
 * stretches (instrumental breaks, pauses between phrases) are dropped.
 */
export function vocalSpans(energy: Float32Array | number[], frameSec: number): Span[] {
  if (energy.length === 0) return []
  const sorted = Array.from(energy).sort((a, b) => a - b)
  const loud = sorted[Math.floor(sorted.length * 0.95)]
  if (!(loud > 0)) return []
  const threshold = loud * 0.12
  const raw: Span[] = []
  let begin = -1
  for (let i = 0; i <= energy.length; i++) {
    const on = i < energy.length && energy[i] > threshold
    if (on && begin < 0) begin = i
    if (!on && begin >= 0) {
      raw.push({ startSec: begin * frameSec, endSec: i * frameSec })
      begin = -1
    }
  }
  // Breaths and short gaps inside a phrase don't split it; blips shorter than a syllable aren't singing.
  const merged: Span[] = []
  for (const span of raw) {
    const last = merged[merged.length - 1]
    if (last && span.startSec - last.endSec < 0.6) last.endSec = span.endSec
    else merged.push({ ...span })
  }
  return merged.filter((s) => s.endSec - s.startSec >= 0.25)
}

function singable(text: string): number {
  return Math.max(1, text.replace(/[^\p{L}\p{N}]/gu, '').length)
}

/**
 * Gives untimed lyrics start and end times by sharing out the time the voice is actually singing,
 * line by line in proportion to its length. Approximate, but it skips the instrumental breaks.
 */
export function timeLinesFromSpans(lines: LyricLine[], spans: Span[], durationSec: number): LyricLine[] {
  if (lines.length === 0) return []
  const usable = spans.length > 0 ? spans : [{ startSec: 0, endSec: Math.max(1, durationSec) }]
  const total = usable.reduce((sum, s) => sum + (s.endSec - s.startSec), 0)

  const toReal = (active: number, atEnd: boolean): number => {
    let left = active
    for (const s of usable) {
      const len = s.endSec - s.startSec
      if (left < len || (atEnd && left <= len)) return s.startSec + Math.max(0, left)
      left -= len
    }
    return usable[usable.length - 1].endSec
  }

  const weights = lines.map((l) => singable(l.text))
  const sum = weights.reduce((a, b) => a + b, 0)
  let acc = 0
  return lines.map((line, i) => {
    const from = (acc / sum) * total
    acc += weights[i]
    const to = (acc / sum) * total
    return { ...line, startSec: toReal(from, false), endSec: toReal(to, true) }
  })
}

/** Fills in end times and keeps the lines in order, so the sweep of one line never runs into the next. */
export function finishLines(lines: LyricLine[], durationSec: number): LyricLine[] {
  // Lines that start after the song is over (a big shift) can never be sung.
  const timed = lines
    .filter((l) => l.startSec !== undefined && l.startSec < durationSec - 0.1)
    .sort((a, b) => a.startSec! - b.startSec!)
  return timed.map((line, i) => {
    const start = Math.max(0, line.startSec!)
    const nextStart = i + 1 < timed.length ? timed[i + 1].startSec! : durationSec
    // How long singing this should take, for lines whose end the lyrics file doesn't give.
    const guess = Math.min(7, Math.max(1.2, singable(line.text) * 0.09))
    let end = line.endSec ?? start + guess
    end = Math.min(end, nextStart - 0.05, durationSec)
    if (!(end > start + 0.2)) end = Math.min(start + 0.6, Math.max(durationSec, start + 0.6))
    return { ...line, startSec: start, endSec: end }
  })
}

// ---- the picture --------------------------------------------------------------------------------

export interface ThemeColors {
  label: string
  /** Gradient corners, as ffmpeg colours (0xRRGGBB). */
  from: string
  to: string
  /** Colour of the words already sung, as ASS &HBBGGRR. */
  sung: string
}

export const KARAOKE_THEMES: Record<KaraokeTheme, ThemeColors> = {
  midnight: { label: 'Midnight', from: '0x14102e', to: '0x3b3a8f', sung: '00D7FF' },
  sunset: { label: 'Sunset', from: '0x4a1230', to: '0xe8743b', sung: '4CE0FF' },
  ocean: { label: 'Ocean', from: '0x06223a', to: '0x1b8fa8', sung: 'A6FF5C' },
  forest: { label: 'Forest', from: '0x0e2a1c', to: '0x3f7d4a', sung: '7BE8FF' },
  neon: { label: 'Neon', from: '0x16001e', to: '0xb0147a', sung: 'FFFF3D' }
}

const cs = (sec: number): number => Math.max(0, Math.round(sec * 100))

export function assTime(sec: number): string {
  const total = cs(sec)
  const h = Math.floor(total / 360000)
  const m = Math.floor((total % 360000) / 6000)
  const s = Math.floor((total % 6000) / 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(total % 100).padStart(2, '0')}`
}

/** ASS reads { and \ as commands, so lyrics can't carry them. */
function assText(text: string, trim = true): string {
  const clean = text.replace(/[{}]/g, '').replace(/\\/g, '/').replace(/\s+/g, ' ')
  return trim ? clean.trim() : clean
}

/** Splits a line into the pieces the sweep moves through, with how long each one lasts. */
function sweepPieces(line: LyricLine, lineStart: number, lineEnd: number): Array<{ text: string; cs: number }> {
  const totalCs = Math.max(1, cs(lineEnd - lineStart))
  let tokens: Array<{ text: string; startSec?: number }>
  if (line.words && line.words.length > 0) {
    // Word text keeps its trailing space, which is what separates it from the next word.
    tokens = line.words.map((w) => ({ text: assText(w.text, false), startSec: w.startSec }))
  } else {
    const text = assText(line.text)
    const parts = /\s/.test(text) ? text.match(/\S+\s*/g) ?? [text] : Array.from(text)
    tokens = parts.map((p) => ({ text: p }))
  }
  tokens = tokens.filter((t) => t.text.trim() !== '')
  if (tokens.length === 0) return []

  if (tokens.every((t) => t.startSec !== undefined)) {
    return tokens.map((t, i) => {
      const from = t.startSec!
      const to = i + 1 < tokens.length ? tokens[i + 1].startSec! : lineEnd
      return { text: t.text, cs: Math.max(1, cs(to) - cs(from)) }
    })
  }

  const weights = tokens.map((t) => singable(t.text))
  const sum = weights.reduce((a, b) => a + b, 0)
  let given = 0
  let acc = 0
  return tokens.map((t, i) => {
    acc += weights[i]
    const upto = i === tokens.length - 1 ? totalCs : Math.round((acc / sum) * totalCs)
    const piece = { text: t.text, cs: Math.max(1, upto - given) }
    given += piece.cs
    return piece
  })
}

export interface AssOptions {
  title: string
  artist: string
  theme: KaraokeTheme
  fontName?: string
  durationSec: number
}

const ROW_Y = [400, 640]
const MAX_LEAD_SEC = 4

/**
 * The karaoke subtitles: two rows that take turns so the next line is already on screen, words
 * that fill with colour as they are sung, a title card at the start and a 3-2-1 before a long wait.
 */
export function buildAss(input: LyricLine[], options: AssOptions): string {
  const lines = finishLines(input, options.durationSec)
  const font = options.fontName ?? 'Segoe UI'
  const sung = options.theme in KARAOKE_THEMES ? KARAOKE_THEMES[options.theme].sung : KARAOKE_THEMES.midnight.sung

  const out: string[] = [
    '[Script Info]',
    'ScriptType: v4.00+',
    'PlayResX: 1920',
    'PlayResY: 1080',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Lyric,${font},86,&H00${sung},&H00FFFFFF,&H00281414,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,5,140,140,60,1`,
    `Style: Title,${font},96,&H00FFFFFF,&H00FFFFFF,&H00281414,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,5,140,140,60,1`,
    `Style: Artist,${font},60,&H00${sung},&H00${sung},&H00281414,&H80000000,0,0,0,0,100,100,0,0,1,4,2,5,140,140,60,1`,
    `Style: Count,${font},120,&H00${sung},&H00${sung},&H00281414,&H80000000,-1,0,0,0,100,100,0,0,1,5,2,5,140,140,60,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  const event = (start: number, end: number, style: string, text: string): void => {
    if (end - start < 0.05) return
    out.push(`Dialogue: 0,${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}`)
  }

  // When each line is on screen: a few seconds early, and it lingers a moment after being sung.
  // Lines take turns on two rows, so a line must leave before the one two after it needs its row.
  const shownFrom: number[] = []
  const shownTo: number[] = lines.map((line, i) => {
    const lingerUntil = line.endSec! + 0.5
    if (i + 2 >= lines.length) return lingerUntil
    return Math.min(lingerUntil, Math.max(line.endSec!, lines[i + 2].startSec! - 1))
  })
  lines.forEach((line, i) => {
    const rowFree = i >= 2 ? shownTo[i - 2] : 0
    shownFrom[i] = Math.min(line.startSec!, Math.max(rowFree, line.startSec! - MAX_LEAD_SEC, i >= 1 ? shownFrom[i - 1] : 0))
  })

  // The title card gives way to the first line (and its countdown).
  const titleEnd = Math.min(7, (lines.length > 0 ? shownFrom[0] : options.durationSec) - 0.2)
  if (titleEnd > 1.5 && (options.title || options.artist)) {
    if (options.title) event(0.3, titleEnd, 'Title', `{\\an5\\pos(960,470)\\fad(400,400)}${assText(options.title)}`)
    if (options.artist) event(0.3, titleEnd, 'Artist', `{\\an5\\pos(960,600)\\fad(400,400)}${assText(options.artist)}`)
  }

  lines.forEach((line, i) => {
    const pieces = sweepPieces(line, line.startSec!, line.endSec!)
    if (pieces.length === 0) return
    const lead = Math.max(0, line.startSec! - shownFrom[i])
    const body = `{\\k${cs(lead)}}` + pieces.map((p) => `{\\kf${p.cs}}${p.text}`).join('')
    event(shownFrom[i], shownTo[i], 'Lyric', `{\\an5\\pos(960,${ROW_Y[i % 2]})}${body}`)

    // 3-2-1 before the first line and after a long instrumental break.
    const before = i === 0 ? 0 : lines[i - 1].endSec!
    if (line.startSec! - before >= 6) {
      for (let n = 3; n >= 1; n--) {
        const at = line.startSec! - n
        if (at >= before + 0.5) event(at, at + 1, 'Count', `{\\an5\\pos(960,200)}${'● '.repeat(n).trim()}`)
      }
    }
  })
  return out.join('\n') + '\n'
}
