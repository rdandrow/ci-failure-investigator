// The few parts of Vitest's API that redact.test.ts uses, on node:test and node:assert, so
// the copied test file runs here with only its import lines changed (see README.md).
// Not a general shim: add a matcher only when a re-copied test needs it.
import assert from 'node:assert/strict'
import { describe, it as nodeIt } from 'node:test'
import { format } from 'node:util'

type Fn = (...args: any[]) => void | Promise<void>

/** Like Vitest, a title uses as many values as it has placeholders (`%s`, `%j`, ...). */
function title(template: string, args: readonly unknown[]): string {
  const used = (template.match(/%[sdifjoO]/g) ?? []).length
  return format(template, ...args.slice(0, used))
}

function it(name: string, fn: Fn): void {
  nodeIt(name, () => fn())
}
it.each = (rows: readonly unknown[]) => (template: string, fn: Fn): void => {
  for (const row of rows) {
    const args = Array.isArray(row) ? row : [row]
    nodeIt(title(template, args), () => fn(...args))
  }
}

function matchers(actual: any, negate: boolean) {
  const check = (pass: boolean, message: string): void => {
    assert.ok(negate ? !pass : pass, `expected ${format('%o', actual)} ${negate ? 'not ' : ''}${message}`)
  }
  return {
    toBe(expected: unknown): void {
      if (negate) assert.notStrictEqual(actual, expected)
      else assert.strictEqual(actual, expected)
    },
    toEqual(expected: unknown): void {
      if (negate) assert.notDeepStrictEqual(actual, expected)
      else assert.deepStrictEqual(actual, expected)
    },
    toContain(expected: unknown): void {
      check(actual.includes(expected), `to contain ${format('%o', expected)}`)
    },
    toHaveLength(expected: number): void {
      check(actual.length === expected, `to have length ${expected}`)
    },
    toMatch(expected: RegExp): void {
      check(expected.test(actual), `to match ${expected}`)
    },
    toBeLessThan(expected: number): void {
      check(actual < expected, `to be less than ${expected}`)
    },
  }
}

function expect(actual: unknown) {
  return { ...matchers(actual, false), not: matchers(actual, true) }
}

export { describe, expect, it }
