import { describe, expect, it } from './vitest-shim.ts'
import { BUILT_IN_RULES, CUSTOM_RULE_ID, redact, redactTexts, summarizeRedactions, type RedactionMatch } from './index.ts'
import { SAFE_STRINGS, SECRET_SAMPLES, body, fill, join } from './samples.ts'

describe('redact: known secrets', () => {
  it.each(SECRET_SAMPLES.map((s) => [s.rule, fill(s), s] as const))('%s: %s', (_rule, text, s) => {
    const result = redact(text)

    expect(result.text).toBe(s.template.replace('{}', `[REDACTED:${s.rule}-1]`))
    expect(result.matches).toEqual([
      {
        ruleId: s.rule,
        start: s.template.indexOf('{}'),
        end: s.template.indexOf('{}') + s.secret.length,
        value: s.secret,
        placeholder: `[REDACTED:${s.rule}-1]`,
      },
    ])
  })
})

describe('BUILT_IN_RULES', () => {
  it.each(BUILT_IN_RULES.map((rule) => [rule.id, rule] as const))('%s is well formed and has a sample', (id, rule) => {
    expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(id).not.toBe(CUSTOM_RULE_ID)
    expect(rule.pattern.flags).toContain('g')
    expect(rule.pattern.flags).toContain('d')
    expect(BUILT_IN_RULES.filter((other) => other.id === id)).toHaveLength(1)
    expect(SECRET_SAMPLES.some((s) => s.rule === id)).toBe(true)
  })
})

describe('redact: text around a secret', () => {
  it('keeps a port and the JSON after it when an email follows a URL on the same line', () => {
    const result = redact('{"origin":"http://localhost:5173","email":"qa@example.test"}')

    expect(result.text).toBe('{"origin":"http://localhost:5173","email":"[REDACTED:email-1]"}')
  })

  it.each([
    ['cookie: mailto:alice@example.test', 'cookie: mailto:[REDACTED:email-1]'],
    ['cookie: tel7:+1 415 555 0132', 'cookie: tel7:[REDACTED:phone-1]'],
  ])('keeps the rest of %j, which is not a cookie', (text, expected) => {
    expect(redact(text).text).toBe(expected)
  })

  it('is not thrown off by a rule pattern someone else has used', () => {
    const email = BUILT_IN_RULES.find((rule) => rule.id === 'email')!.pattern
    email.lastIndex = 6
    try {
      expect(redact('a@example.test').text).toBe('[REDACTED:email-1]')
    } finally {
      email.lastIndex = 0
    }
  })
})

describe('redact: known safe strings', () => {
  it.each(SAFE_STRINGS)('leaves %j unchanged', (text) => {
    expect(redact(text)).toEqual({ text, matches: [] })
  })
})

describe('redact: redacting twice gives the same result as once', () => {
  const everything = [...SECRET_SAMPLES.map(fill), ...SAFE_STRINGS].join('\n')

  it.each([...SECRET_SAMPLES.map(fill), everything])('%s', (text) => {
    const once = redact(text)
    const twice = redact(once.text)

    expect(twice.text).toBe(once.text)
    expect(twice.matches).toEqual([])
  })

  it.each([
    ['a phone number right after a redacted token', 'Bearer abcdefg1+(415) 555-0132', {}],
    ['a phone number right before a denied word', '415-555-0132ACME', { deny: ['ACME'] }],
    ['an address right after a denied word', 'ACME10.0.0.1 and ACME.10.0.0.2', { deny: ['ACME'] }],
    ['an email right before a denied word', 'a@example.testACME', { deny: ['ACME'] }],
    ['an email where a cookie would be', 'cookie: mailto:alice@example.test', {}],
    ['an email in brackets where a cookie would be', 'cookie: <alice@example.test>', {}],
    ['a phone number with spaces where a cookie would be', 'cookie: tel7:+1 415 555 0132', {}],
    ['a phone number in brackets where a cookie would be', 'cookie: 7#(415) 555-0132', {}],
    ['a quote that ended a header value, redacted as part of a URL password', 'Authorization: Basic abc x://u:p"w@h tail and more', {}],
  ] as const)('next to a placeholder: %s', (_name, text, options) => {
    const once = redact(text, options)

    expect(redact(once.text, options).text).toBe(once.text)
  })

  it('holds for text built from samples, placeholders and separators in a fixed random order', () => {
    const parts = [
      ...SECRET_SAMPLES.map((s) => s.secret),
      ...SECRET_SAMPLES.map(fill),
      ...SAFE_STRINGS,
      '[REDACTED:email-1]', '[REDACTED:custom-2]', ' ', '\n', '.', '-', ':', '@', '/', '"', '=', ';',
    ]
    let seed = 12345
    const next = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % max
    }
    const failures: string[] = []
    for (let i = 0; i < 2000; i++) {
      const text = Array.from({ length: 1 + next(6) }, () => parts[next(parts.length)]).join('')
      const options = next(4) === 0 ? { deny: ['ACME', /x\d/] } : {}
      const once = redact(text, options).text
      if (redact(once, options).text !== once) failures.push(text)
    }

    expect(failures).toEqual([])
  })

  it('catches every sample when they all share one document', () => {
    const result = redact(everything)

    for (const s of SECRET_SAMPLES) expect(result.text).not.toContain(s.secret)
    expect(result.text).toContain(SAFE_STRINGS[2])
  })
})

describe('redact: values of any length', () => {
  const long = body(20_000)

  it.each([
    ['cookie', `Cookie: a=${long}`, 'Cookie: [REDACTED:cookie-1]'],
    ['bearer-token', `Bearer 1${long}`, 'Bearer [REDACTED:bearer-token-1]'],
    ['url-token', `?token=${long}&x=1`, '?token=[REDACTED:url-token-1]&x=1'],
    ['jwt', `jwt ${join('eyJ', long, '.eyJ', long, '.', long)}`, 'jwt [REDACTED:jwt-1]'],
    ['github-token', `${join('gh', 'p_', long)} end`, '[REDACTED:github-token-1] end'],
    ['anthropic-key', `${join('sk', '-ant-', long)} end`, '[REDACTED:anthropic-key-1] end'],
  ])('%s', (_rule, text, expected) => {
    expect(redact(text).text).toBe(expected)
  })
})

describe('redact: placeholders', () => {
  it('gives the same value the same number and the next value the next number, per rule', () => {
    const result = redact('a@example.test b@example.test a@example.test 203.0.113.7')

    expect(result.text).toBe(
      '[REDACTED:email-1] [REDACTED:email-2] [REDACTED:email-1] [REDACTED:ipv4-1]',
    )
    expect(result.matches.map((m) => m.placeholder)).toEqual([
      '[REDACTED:email-1]',
      '[REDACTED:email-2]',
      '[REDACTED:email-1]',
      '[REDACTED:ipv4-1]',
    ])
  })

  it('reports each match at its place in the original text, in order', () => {
    const text = 'x 203.0.113.7 y a@example.test'

    const { matches } = redact(text)

    expect(matches.map((m) => [m.ruleId, m.start, m.end])).toEqual([
      ['ipv4', 2, 13],
      ['email', 16, 30],
    ])
    for (const m of matches) expect(text.slice(m.start, m.end)).toBe(m.value)
  })

  it('skips numbers that placeholders already in the text use', () => {
    const result = redact('[REDACTED:email-1] was earlier; [REDACTED:email-3] too; now c@example.test')

    expect(result.text).toBe(
      '[REDACTED:email-1] was earlier; [REDACTED:email-3] too; now [REDACTED:email-2]',
    )
  })

  it('redacts the rest of a header value that already holds a placeholder', () => {
    const text = 'Cookie: sid=[REDACTED:cookie-1]; other=secret123'

    const once = redact(text)

    expect(once.text).toBe('Cookie: [REDACTED:cookie-2][REDACTED:cookie-1][REDACTED:cookie-3]')
    expect(once.matches.map((m) => m.value)).toEqual(['sid=', '; other=secret123'])
    expect(redact(once.text).text).toBe(once.text)
  })

  it('leaves a token prefix that runs into a placeholder alone', () => {
    // Long enough that, read as `0xx…x`, it would complete a token.
    const text = `${join('gh', 'p_')}[REDACTED:github-token-123456789] ok`

    expect(redact(text)).toEqual({ text, matches: [] })
  })

  it('never matches inside a placeholder, even with a rule that would', () => {
    const result = redact('see [REDACTED:email-1] here', { deny: ['REDACTED'] })

    expect(result).toEqual({ text: 'see [REDACTED:email-1] here', matches: [] })
  })
})

describe('redact: overlapping matches', () => {
  it('lets a vendor rule name a key that a broader rule also covers', () => {
    const key = join('AI', 'za', body(35))

    const result = redact(`maps?key=${key}`)

    expect(result.text).toBe('maps?key=[REDACTED:google-api-key-1]')
  })

  it('lets the longer match name the text when two start at the same place', () => {
    const result = redact('to a@example.test!!', { deny: [/a@example\.test!!/] })

    expect(result.text).toBe('to [REDACTED:custom-1]')
    expect(result.matches.map((m) => [m.ruleId, m.value])).toEqual([['custom', 'a@example.test!!']])
  })

  it('joins partly overlapping matches, so nothing either one found is left', () => {
    const result = redact('one two three', { deny: ['one two', 'two three'] })

    expect(result.text).toBe('[REDACTED:custom-1]')
    expect(result.matches).toEqual([
      { ruleId: 'custom', start: 0, end: 13, value: 'one two three', placeholder: '[REDACTED:custom-1]' },
    ])
  })
})

describe('redact: allow and deny patterns', () => {
  it('leaves a value the allow list names exactly', () => {
    const result = redact('a@example.test b@example.test', { allow: ['a@example.test'] })

    expect(result.text).toBe('a@example.test [REDACTED:email-1]')
  })

  it('leaves values an allow pattern matches, and a global pattern keeps working on every value', () => {
    const allow = /@example\.test$/g

    const result = redact('a@example.test b@example.test c@corp.test', { allow: [allow] })

    expect(result.text).toBe('a@example.test b@example.test [REDACTED:email-1]')
  })

  it('redacts each deny string literally, and each deny pattern, with or without the global flag', () => {
    const result = redact('ACME-42 and a.b, not axb, and ORDER-7 order-8', {
      deny: ['a.b', 'ACME-42', /ORDER-\d/i],
    })

    expect(result.text).toBe(
      '[REDACTED:custom-1] and [REDACTED:custom-2], not axb, and [REDACTED:custom-3] [REDACTED:custom-4]',
    )
  })

  it('finds a sticky deny pattern anywhere in the text', () => {
    expect(redact('see ORDER-7', { deny: [/ORDER-\d/y] }).text).toBe('see [REDACTED:custom-1]')
  })

  it('ignores deny patterns that match the empty string', () => {
    expect(redact('abc', { deny: ['', /x*/] })).toEqual({ text: 'abc', matches: [] })
  })

  it('lets allow win over deny', () => {
    expect(redact('ACME-42', { deny: ['ACME-42'], allow: ['ACME-42'] }).text).toBe('ACME-42')
  })

  it('does not change the patterns it was given', () => {
    const deny = /ORDER-\d/
    const allow = /ORDER-2/g

    const result = redact('ORDER-1 ORDER-2 x', { deny: [deny], allow: [allow] })

    expect(result.text).toBe('[REDACTED:custom-1] ORDER-2 x')
    expect([deny.flags, deny.lastIndex, allow.flags, allow.lastIndex]).toEqual(['', 0, 'g', 0])
  })
})

describe('redactTexts: several texts, one numbering', () => {
  it('gives a value the same placeholder in every text, and the next value the next number', () => {
    const results = redactTexts(['from alice@example.test', 'to bob@example.test', 'cc alice@example.test'])

    expect(results.map((r) => r.text)).toEqual([
      'from [REDACTED:email-1]',
      'to [REDACTED:email-2]',
      'cc [REDACTED:email-1]',
    ])
    expect(results[2]!.matches).toEqual([
      { ruleId: 'email', start: 3, end: 21, value: 'alice@example.test', placeholder: '[REDACTED:email-1]' },
    ])
  })

  it('skips a number a placeholder already holds in any of the texts', () => {
    const results = redactTexts(['[REDACTED:email-1] wrote', 'to bob@example.test'])

    expect(results[1]!.text).toBe('to [REDACTED:email-2]')
  })

  it('reads each text on its own, so a match never spans two of them', () => {
    expect(redactTexts(['contact alice@', 'example.test'])).toEqual([
      { text: 'contact alice@', matches: [] },
      { text: 'example.test', matches: [] },
    ])
  })

  it('applies allow and deny to every text', () => {
    const results = redactTexts(['alice@example.test', 'ticket SEC-1 for bob@example.test'], {
      allow: ['alice@example.test'],
      deny: ['SEC-1'],
    })

    expect(results.map((r) => r.text)).toEqual([
      'alice@example.test',
      'ticket [REDACTED:custom-1] for [REDACTED:email-1]',
    ])
  })

  it('gives the same texts back, with no matches, when run on its own output', () => {
    const once = redactTexts(['from alice@example.test', 'to bob@example.test, alice@example.test'])
    const twice = redactTexts(once.map((r) => r.text))

    expect(twice).toEqual(once.map((r) => ({ text: r.text, matches: [] })))
  })

  it('returns nothing for no texts', () => {
    expect(redactTexts([])).toEqual([])
  })
})

describe('summarizeRedactions', () => {
  it('counts the matches per rule, in the order rules first appear', () => {
    const { matches } = redact('a@example.test 203.0.113.7 a@example.test b@example.test')

    expect(summarizeRedactions(matches)).toEqual([
      { ruleId: 'email', count: 3 },
      { ruleId: 'ipv4', count: 1 },
    ])
  })

  it('is empty when nothing was redacted', () => {
    const none: RedactionMatch[] = []
    expect(summarizeRedactions(none)).toEqual([])
  })
})

describe('redact: long hostile input stays fast', () => {
  const n = 100_000
  const hostile: Record<string, string> = {
    letters: 'a'.repeat(n),
    'at signs': 'a@'.repeat(n / 2),
    'dotted local part': 'a.'.repeat(n / 2) + '@',
    'dotted domain': 'a@' + 'b.'.repeat(n / 2),
    digits: '1'.repeat(n),
    'dotted digits': '1.'.repeat(n / 2),
    colons: 'f:'.repeat(n / 2),
    'double colons': 'f::'.repeat(n / 3),
    'plus digits': '+1 '.repeat(n / 3),
    'paren digits': '(415) '.repeat(n / 6),
    jwt: 'eyJa.'.repeat(n / 5),
    bearer: 'Bearer '.repeat(n / 7),
    authorization: 'Authorization: '.repeat(n / 15),
    cookie: 'Cookie: a'.repeat(n / 9),
    'query tokens': '?token='.repeat(n / 7),
    'long header value': 'Cookie: a=' + 'b'.repeat(n),
    'long query value': '?token=' + 'b'.repeat(n),
    'github dots': join('gh', 'p_') + 'a.'.repeat(n / 2),
    'github prefixes after dots': join('gh', 'p_.').repeat(n / 5),
    'github prefixes before hyphens and dots': join('gh', 'p_-.').repeat(n / 6),
    'unclosed quoted cookie values': 'Cookie: a="'.repeat(n / 11),
    'quoted cookie values': 'Cookie: a="b" '.repeat(n / 14),
    'url password without an at sign': 'a://b:' + 'c'.repeat(n),
    'url passwords with at signs': 'a://b:c@'.repeat(n / 8),
    'email after a url user': ('x://' + 'u'.repeat(250) + ':a@b.co ').repeat(n / 265),
    'url credentials': 'a://b:c'.repeat(n / 7),
    'url users': 'a://' + 'b:'.repeat(n / 2),
    'vendor prefixes': 'ghp_ sk-ant- xoxb- AKIA AIza sk_live_ '.repeat(n / 38),
    'long vendor body': join('gh', 'p_') + 'a'.repeat(n),
    placeholders: '[REDACTED:a-'.repeat(n / 12),
    'slack webhooks': 'hooks.slack.com/services/'.repeat(n / 25),
    'cookie lists': 'Cookie: ['.repeat(n / 9),
    // Four times the length: a pattern that scans to the line's end from each `[` takes about a
    // second at 100,000 characters, too close to the limit to fail reliably.
    'cookie lists with quoted values': 'Cookie:["'.repeat((4 * n) / 9),
    'country codes': '1-'.repeat(n / 2),
    'addresses after slashes': 'a/1.'.repeat(n / 4),
    'emails before hyphens': 'a@b.co-'.repeat(n / 7),
    'encoded plus signs': '%2B'.repeat(n / 3),
    'encoded plus signs in local parts': 'a%2B'.repeat(n / 4),
    'encoded at signs': 'a%2Bb%40'.repeat(n / 8),
  }

  it.each(Object.entries(hostile))('%s', (_name, text) => {
    const started = Date.now()
    redact(text)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
