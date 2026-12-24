/**
 * The redaction engine (suite handoff, section 8): deterministic, text only. It returns the
 * redacted text and every match, so the Report preview can show each one.
 *
 * Redaction reduces risk; it can't promise that nothing sensitive remains, and it can't see
 * text inside a screenshot. Whoever shares the output should still read it.
 */

import { BUILT_IN_RULES, type RedactionRule } from './rules.ts'

/** How many matches a rule had. Declared here: the toolkit keeps it in its `finding.ts`. */
export interface RedactionRecord {
  ruleId: string
  count: number
}

export interface RedactionMatch {
  ruleId: string
  /** Where the secret was in the original text: `text.slice(start, end) === value`. */
  start: number
  end: number
  value: string
  /** What replaced it, e.g. `[REDACTED:email-1]`. The same value always gets the same one. */
  placeholder: string
}

export interface RedactionResult {
  text: string
  /** In order of position. */
  matches: RedactionMatch[]
}

export interface RedactOptions {
  /**
   * Values to leave alone, even when a rule (or `deny`) finds them. A string must equal the
   * value; a pattern is tested against it (anchor it to require the whole value).
   * Each match is checked on its own, so an allowed value inside a larger match (an allowed
   * email inside a `Cookie` header) is still redacted with it.
   */
  allow?: ReadonlyArray<string | RegExp>
  /** More text to redact, labelled `custom`. A string is matched literally. */
  deny?: ReadonlyArray<string | RegExp>
}

/**
 * For a text that must keep its form when parts of it are replaced (JSON, see `jsonText`). The
 * rules still read the whole text.
 */
export interface TextShape {
  /** The stretches of [start, end) that can be replaced without breaking the text, in order. */
  within: (start: number, end: number) => ReadonlyArray<readonly [number, number]>
}

/** The id of the rule built from `deny`. */
export const CUSTOM_RULE_ID = 'custom'

const MAX_ROUNDS = 4

// What `redact` writes. See `maskPlaceholders` for how a second pass leaves it alone.
const PLACEHOLDER = /\[REDACTED:([a-z0-9-]{1,64})-(\d{1,9})\]/g

interface Candidate {
  ruleId: string
  start: number
  end: number
  priority: number
}

export function redact(text: string, options: RedactOptions = {}): RedactionResult {
  return redactTexts([text], options)[0]!
}

/**
 * Redacts several texts (the fields of a report) as one: each is read on its own, so a match
 * never spans two, but they share one numbering, so a value reads the same in all of them and a
 * number a placeholder holds in any of them isn't given again. Numbers are given in order:
 * the first text first, and by position within it. `shapes[i]` is the shape of `texts[i]`, when
 * it has one.
 */
export function redactTexts(
  texts: readonly string[],
  options: RedactOptions = {},
  shapes: ReadonlyArray<TextShape | undefined> = [],
): RedactionResult[] {
  const rules = [...BUILT_IN_RULES, ...denyRules(options.deny ?? [])]
  const allowed = allowTest(options.allow ?? [])
  const numbers = new Numbering(texts)
  return texts.map((text, i) => replace(text, find(text, rules, allowed, shapes[i]), numbers))
}

function find(
  text: string,
  rules: readonly RedactionRule[],
  allowed: (value: string) => boolean,
  shape: TextShape | undefined,
): Candidate[] {
  const placeholders = [...text.matchAll(PLACEHOLDER)].map((m): Range => [m.index, m.index + m[0].length])

  // Redacting can change what a rule sees: a header value ends at a quote, and when that quote
  // goes (as part of a URL password, say) a second run would read on to the end of the line.
  // So look again with what was found masked like a placeholder, until a round finds nothing,
  // which is what makes a second run find nothing. Each round covers more text, and the limit
  // keeps hostile input from buying a round per line.
  let found: Candidate[] = []
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const covered = [...placeholders, ...found.map((c): Range => [c.start, c.end])].sort((a, b) => a[0] - b[0])
    const more = merge(scan(text, covered, rules, allowed, shape))
    if (more.length === 0) break
    found = [...found, ...more].sort((a, b) => a.start - b.start)
  }
  return found
}

function replace(text: string, found: readonly Candidate[], numbers: Numbering): RedactionResult {
  const matches = found.map(({ ruleId, start, end }): RedactionMatch => {
    const value = text.slice(start, end)
    return { ruleId, start, end, value, placeholder: numbers.placeholder(ruleId, value) }
  })

  let out = ''
  let at = 0
  for (const m of matches) {
    out += text.slice(at, m.start) + m.placeholder
    at = m.end
  }
  return { text: out + text.slice(at), matches }
}

/** What the rules find in `text` outside `covered` (sorted, separate ranges already redacted). */
function scan(
  text: string,
  covered: readonly Range[],
  rules: readonly RedactionRule[],
  allowed: (value: string) => boolean,
  shape: TextShape | undefined,
): Candidate[] {
  const masked = maskPlaceholders(text, covered, '0x')
  // For `accept`: all spaces, so a placeholder's own digits, or the spaces it took the place
  // of, can't make a value pass on a second run that failed on the first
  // (`cookie: mailto:a@example.test`, `cookie: tel7:+1 415 555 0132`).
  const neutral = maskPlaceholders(text, covered, '  ')

  const candidates: Candidate[] = []
  rules.forEach((rule, priority) => {
    // A copy: a rule's own pattern may be missing a flag, or hold a `lastIndex` from other use.
    const pattern = new RegExp(rule.pattern.source, withFlags(rule.pattern.flags, 'gd', 'y'))
    for (const match of masked.matchAll(pattern)) {
      const [start, end] = secretRange(match)
      if (start === end) continue
      if (rule.accept && !rule.accept(neutral.slice(start, end))) continue
      const pieces = outside(start, end, covered)
      const whole = pieces.length === 1 && pieces[0]![0] === start && pieces[0]![1] === end
      if (!whole && !rule.clip) continue
      // In a text with a shape, only what can be replaced without breaking it.
      for (const [from, to] of shape ? pieces.flatMap(([a, b]) => shape.within(a, b)) : pieces) {
        if (allowed(text.slice(from, to))) continue
        candidates.push({ ruleId: rule.id, start: from, end: to, priority })
      }
    }
  })
  return candidates
}

/** The saved summary for a `Finding`: how many matches each rule had, in order of first match. */
export function summarizeRedactions(matches: readonly RedactionMatch[]): RedactionRecord[] {
  const counts = new Map<string, number>()
  for (const m of matches) counts.set(m.ruleId, (counts.get(m.ruleId) ?? 0) + 1)
  return [...counts].map(([ruleId, count]) => ({ ruleId, count }))
}

function denyRules(deny: ReadonlyArray<string | RegExp>): RedactionRule[] {
  // An empty entry, or a pattern that matches nothing but the empty string, finds nothing:
  // `redact` skips empty matches.
  return deny.map((entry) => ({
    id: CUSTOM_RULE_ID,
    pattern: typeof entry === 'string' ? new RegExp(entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : entry,
  }))
}

function allowTest(allow: ReadonlyArray<string | RegExp>): (value: string) => boolean {
  const exact = new Set(allow.filter((entry) => typeof entry === 'string'))
  // Copies without `g` or `y`, so `test` keeps no position between values.
  const patterns = allow
    .filter((entry) => entry instanceof RegExp)
    .map((entry) => new RegExp(entry.source, withFlags(entry.flags, '', 'gy')))
  return (value) => exact.has(value) || patterns.some((pattern) => pattern.test(value))
}

function withFlags(flags: string, add: string, remove: string): string {
  return [...new Set(flags + add)].filter((flag) => !remove.includes(flag)).join('')
}

type Range = readonly [number, number]

/**
 * Redacting twice must give the same result as once. A placeholder changes what's next to the
 * text around it, and the rules look at their neighbours (`(?<![\w-])`, `(?!\w)`), so the
 * rules read each placeholder as `0xx…x`: a word character on each side, a digit first and a
 * letter last, which every rule's lookbehind and lookahead treats as a reason not to match,
 * as the secret it replaced did. A match that reaches into a placeholder is dropped, or, for
 * a header value (`clip`), cut down to the stretches around it.
 * The cost: a secret in the input that touches a placeholder already there, with nothing
 * between them, is left alone.
 */
function maskPlaceholders(text: string, placeholders: readonly Range[], fill: '0x' | '  '): string {
  let out = ''
  let at = 0
  for (const [start, end] of placeholders) {
    out += text.slice(at, start) + fill[0] + fill[1]!.repeat(end - start - 1)
    at = end
  }
  return out + text.slice(at)
}

/**
 * The parts of [start, end) outside the sorted, separate ranges: the whole range when it
 * overlaps none of them.
 */
function outside(start: number, end: number, ranges: readonly Range[]): Range[] {
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid]![1] <= start) lo = mid + 1
    else hi = mid
  }
  const pieces: Range[] = []
  let at = start
  for (let i = lo; i < ranges.length && ranges[i]![0] < end; i++) {
    if (ranges[i]![0] > at) pieces.push([at, ranges[i]![0]])
    at = ranges[i]![1]
  }
  if (at < end) pieces.push([at, end])
  return pieces
}

function secretRange(match: RegExpExecArray): [number, number] {
  const groups = match.indices?.groups ?? {}
  for (const [name, range] of Object.entries(groups)) {
    if (name.startsWith('secret') && range) return range
  }
  return [match.index, match.index + match[0].length]
}

/**
 * One match per stretch of text. Sorted by start, then the longer first, then rule priority:
 * a match inside another is dropped, and one that partly overlaps extends it, so everything
 * any rule found is covered. The first match of a stretch names it.
 */
function merge(candidates: Candidate[]): Candidate[] {
  const sorted = candidates.toSorted(
    (a, b) => a.start - b.start || b.end - a.end || a.priority - b.priority,
  )
  const merged: Candidate[] = []
  for (const c of sorted) {
    const last = merged.at(-1)
    if (last && c.start < last.end) last.end = Math.max(last.end, c.end)
    else merged.push({ ...c })
  }
  return merged
}

/** Numbers each rule's values from 1 in order, skipping numbers already in the texts. */
class Numbering {
  private readonly taken = new Map<string, Set<number>>()
  private readonly given = new Map<string, Map<string, number>>()

  constructor(texts: readonly string[]) {
    for (const text of texts) {
      for (const [, label, n] of text.matchAll(PLACEHOLDER)) this.takenFor(label!).add(Number(n))
    }
  }

  placeholder(ruleId: string, value: string): string {
    let values = this.given.get(ruleId)
    if (!values) this.given.set(ruleId, (values = new Map()))
    let n = values.get(value)
    if (n === undefined) {
      const taken = this.takenFor(ruleId)
      n = 1
      while (taken.has(n)) n++
      taken.add(n)
      values.set(value, n)
    }
    return `[REDACTED:${ruleId}-${n}]`
  }

  private takenFor(label: string): Set<number> {
    let set = this.taken.get(label)
    if (!set) this.taken.set(label, (set = new Set()))
    return set
  }
}
