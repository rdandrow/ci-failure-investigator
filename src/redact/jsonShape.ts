/**
 * Redacting JSON so that it's still JSON afterwards (a HAR in a report).
 *
 * The rules don't read the file as it's written: they read it with every escape in a string
 * replaced by the character it stands for (`said`), so they find what they would in plain text.
 * A token ends at a quote, a header's value at the end of its line, and a secret after a line
 * break is found, where in the written form the `n` of a line break's escape is a letter in
 * front of it. A key is still read with its value (`"Authorization": "Token …"`), since
 * everything between the strings is as written.
 *
 * What they find is then cut down to what can be replaced without breaking the file (`within`):
 * the inside of a string, never its quotes or the punctuation between strings, and a number
 * (or `true`, `false`, `null`) whole, which is written back as a string. A character is one
 * position in `said` however many it takes in the file, so no match can hold half an escape.
 *
 * Read as plain text, a token that ended at an escaped quote took the backslash and left a bare
 * quote, and the file no longer opened.
 */

import type { TextShape } from './redact.ts'

type Range = readonly [number, number]

export interface JsonText {
  /** The text with each escape in a string replaced by its character: what the rules read. */
  said: string
  /** What may be replaced, by position in `said`. */
  shape: TextShape
  /** Where a position in `said` is in the text as written. */
  written: (index: number) => number
  /** The text as written, with each match (positions in `said`, in order) replaced. */
  replace: (matches: ReadonlyArray<{ start: number; end: number; placeholder: string }>) => string
}

/** The index of the first range that ends after `at`, in sorted, separate ranges. */
function firstEndingAfter(ranges: readonly Range[], at: number): number {
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid]![1] <= at) lo = mid + 1
    else hi = mid
  }
  return lo
}

// A file may start with a byte-order mark, which JSON itself doesn't allow.
const BOM = String.fromCharCode(0xfeff)
const BACKSLASH = String.fromCharCode(92)
const SHORT_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }

// Outside a string, anything that isn't space or punctuation is part of a number or a literal.
const inScalar = (char: string | undefined) => char !== undefined && !/[\s,:[\]{}"]/.test(char)

/** `text` as JSON to redact; null when it isn't JSON. */
export function jsonText(text: string): JsonText | null {
  try {
    JSON.parse(text.startsWith(BOM) ? text.slice(1) : text)
  } catch {
    return null
  }

  // One pass: what the text says, the inside of every string in it (keys too), and where each
  // escape was. In JSON a quote outside a string opens one, and inside one only an escaped
  // quote isn't its end.
  const parts: string[] = []
  const strings: Range[] = []
  // For each escape: the position of its character in `said`, and how much longer it's written.
  const escapes: { at: number; extra: number }[] = []
  let copied = 0
  let shift = 0
  for (let i = text.indexOf('"'); i !== -1; i = text.indexOf('"', i)) {
    const start = ++i - shift
    while (text[i] !== '"') {
      if (text[i] !== BACKSLASH) {
        i++
        continue
      }
      const code = text[i + 1]
      const length = code === 'u' ? 6 : 2
      parts.push(text.slice(copied, i), code === 'u' ? String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16)) : (SHORT_ESCAPES[code!] ?? code!))
      escapes.push({ at: i - shift, extra: length - 1 })
      shift += length - 1
      i += length
      copied = i
    }
    strings.push([start, i - shift])
    i++
  }
  parts.push(text.slice(copied))
  const said = parts.join('')

  // How much further on a position is in the text than in `said`: the escapes before it.
  const extraBefore: number[] = [0]
  for (const escape of escapes) extraBefore.push(extraBefore[extraBefore.length - 1]! + escape.extra)
  function written(index: number): number {
    let lo = 0
    let hi = escapes.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (escapes[mid]!.at < index) lo = mid + 1
      else hi = mid
    }
    return index + extraBefore[lo]!
  }

  /** The numbers and literals with a character in [from, to), each whole. Outside any string. */
  function scalars(from: number, to: number): Range[] {
    const found: Range[] = []
    for (let i = from; i < to; i++) {
      if (!inScalar(said[i])) continue
      let start = i
      while (inScalar(said[start - 1])) start--
      while (inScalar(said[i + 1])) i++
      found.push([start, i + 1])
    }
    return found
  }

  /** Whether `at` is inside a string. */
  function inString(at: number): boolean {
    const string = strings[firstEndingAfter(strings, at)]
    return string !== undefined && string[0] <= at
  }

  return {
    said,
    written,
    shape: {
      within(start, end) {
        const pieces: Range[] = []
        let at = start
        while (at < end) {
          // The first string that ends after `at`: `at` is inside it, or in the gap before it.
          const next = strings[firstEndingAfter(strings, at)]
          if (next && next[0] <= at) {
            pieces.push([at, Math.min(end, next[1])])
            at = next[1] + 1
          } else {
            // Up to the quote that opens the next string, or the end of the text.
            const gapEnd = next ? next[0] - 1 : said.length
            pieces.push(...scalars(at, Math.min(end, gapEnd)))
            at = next ? next[0] : end
          }
        }
        return pieces
      },
    },
    replace(matches) {
      let out = ''
      let at = 0
      for (const match of matches) {
        const start = written(match.start)
        out += text.slice(at, start) + (inString(match.start) ? match.placeholder : `"${match.placeholder}"`)
        at = written(match.end)
      }
      return out + text.slice(at)
    },
  }
}
