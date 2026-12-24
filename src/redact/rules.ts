/**
 * The built-in detection rules (suite handoff, section 8). Each rule is one regular expression.
 *
 * Guarding against slow patterns, because logs are large: a rule starts with a lookbehind on
 * its own characters or with fixed text, so it can start only at the beginning of a run, never
 * at each character inside one, and a failed attempt costs at most one scan of that run. So a
 * secret's own length has no upper bound (a capped one would leave its tail showing), while
 * short, fixed parts (separators, an email's local part) do. Every rule is tested against
 * 100,000-character hostile input in `redact.test.ts`.
 *
 * Separators are spaces and tabs, never `\s`: a header name at the end of a line must not take
 * the next line as its value.
 *
 * Vendor rules key on the documented prefix and accept a wide range of lengths: the vendors
 * document prefixes, but rarely the length or alphabet of what follows, and those change
 * (GitHub's installation tokens grew to about 520 characters in 2026).
 *
 * A rule may capture the secret in a named group starting with `secret` (for instance, an
 * Authorization header keeps its name and scheme); otherwise the whole match is the secret.
 */

export interface RedactionRule {
  /** Kebab-case; the label in `[REDACTED:<id>-1]`. */
  id: string
  /** `redact` works on a copy with the `g` and `d` flags, so its `lastIndex` doesn't matter. */
  pattern: RegExp
  /**
   * A further check on the secret, for what a pattern can't express cheaply. A placeholder
   * already in the value arrives as a run of spaces, so its label and number don't count and a
   * check for one unbroken token fails.
   */
  accept?: (value: string) => boolean
  /**
   * For a value that runs to the end of a line (a header): when it holds a placeholder already
   * in the text, redact the stretches around it. Other rules drop such a match, since a piece
   * of a token (`ghp_`) would read differently on a second pass.
   */
  clip?: boolean
}

const BOUNDARY = String.raw`(?<![\w-])`
// Not `(?![\w-])`: a key followed by a hyphen (`sk_live_…-old`) is still a key, and a rule whose
// body allows `-` and `.` would otherwise fail, after reading the whole run, at every `.`.
const END = String.raw`(?!\w)`

function ipv4IsRedacted(value: string): boolean {
  const octets = value.split('.').map(Number)
  if (octets.some((octet) => octet > 255)) return false
  // Loopback and the unspecified address reveal nothing (owner, 2026-12-12).
  return octets[0] !== 127 && value !== '0.0.0.0'
}

function isDottedQuad(value: string): boolean {
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every((octet) => Number(octet) <= 255)
}

function ipv6IsRedacted(value: string): boolean {
  const groups = value.split(':').filter(Boolean)
  // A digit, and two groups or one of four characters (`2001::`), so `std::abs`, `abc::def`,
  // `f64::` and `10::` aren't addresses. All-zero apart from a last 0 or 1 is the unspecified
  // or loopback address, written out.
  if (!/\d/.test(value) || !(groups.length >= 2 || groups[0]?.length === 4)) return false
  return !(groups.slice(0, -1).every((g) => /^0+$/.test(g)) && /^0*[01]$/.test(groups.at(-1) ?? ''))
}

function digitCount(value: string): number {
  return value.replace(/\D/g, '').length
}

const HEADER_SCHEMES = 'Bearer|Basic|Digest|Token|Negotiate|NTLM|ApiKey|AWS4-HMAC-SHA256'
// A quoted part inside a header value, as in `sid="abc"; Path=/` or a Digest `username="qa",`
// (or `=\"abc\"` inside JSON): right after a `=`, and not starting with a space or with
// punctuation that follows a value, so the quote that closes `"Basic cWE6…=="` isn't read as
// opening one (`"…==", "Accept"` in JSON, `"…==" -d ""` in a curl command).
const QUOTED_PART = String.raw`(?<==\\?)"[^"\s,;:})\]][^"\r\n]*"`
// A header value: up to a closing quote, or to the end of the line, without the space or the
// `,` `;` `}` `)` `]` that ends it in prose or unquoted JSON. A scheme on its own isn't one.
const HEADER_VALUE = String.raw`(?:(?:${HEADER_SCHEMES})[ \t]{1,10})?(?!(?:${HEADER_SCHEMES})(?:\s|$))(?<secret>[^\s"'](?:[^"'\r\n]|${QUOTED_PART})*)(?<![\s,;})\]])`
const HEADER_NAME_END = String.raw`["']?[ \t]{0,5}`

// JSON's empty values, as in `"authorization": null`.
const notEmptyValue = (value: string): boolean => !/^(?:null|true|false|undefined|none)$/i.test(value)

const QUERY_NAMES = [
  'access_token', 'refresh_token', 'id_token', 'token', 'auth', 'code', 'api_key', 'apikey', 'key',
  'secret', 'client_secret', 'password', 'passwd', 'pwd', 'sig', 'signature', 'session',
  'sessionid', 'session_id', 'jsessionid', 'sid', 'x-amz-signature', 'x-amz-credential',
  'x-amz-security-token',
].join('|')

const H = '[0-9A-Fa-f]{1,4}'
// A quote or angle bracket inside a URL's user or password, not one that closes the URL.
const URL_QUOTE = String.raw`["'<>](?![\s,:;)\]}>]|$)`

/** In priority order: when two rules find the same text, the earlier one names it. */
export const BUILT_IN_RULES: readonly RedactionRule[] = [
  {
    id: 'anthropic-key',
    pattern: new RegExp(String.raw`${BOUNDARY}sk-ant-[A-Za-z0-9_-]{20,}${END}`, 'gd'),
  },
  {
    id: 'openai-key',
    pattern: new RegExp(String.raw`${BOUNDARY}sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}${END}`, 'gd'),
    // A digit, so a kebab-case name such as `sk-loading-spinner-container` stays.
    accept: (value) => /\d/.test(value),
  },
  {
    id: 'aws-access-key',
    pattern: new RegExp(String.raw`(?<![A-Za-z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16,}(?![A-Za-z0-9])`, 'gd'),
  },
  {
    // `ghs_` installation tokens now hold a JWT, so dots are allowed, but not as the last
    // character: a token at the end of a sentence keeps its full stop.
    id: 'github-token',
    pattern: new RegExp(
      String.raw`${BOUNDARY}(?:gh[pousr]_[A-Za-z0-9_.-]{29,}[A-Za-z0-9_]|github_pat_[A-Za-z0-9_]{30,})${END}`,
      'gd',
    ),
  },
  {
    // Publishable keys (`pk_`) are left alone: Stripe documents them as safe to expose.
    id: 'stripe-key',
    pattern: new RegExp(String.raw`${BOUNDARY}(?:sk|rk)_(?:org_)?(?:live|test)_[A-Za-z0-9]{10,}${END}`, 'gd'),
    // A digit, so a name such as `sk_test_configuration-file` stays.
    accept: (value) => /\d/.test(value),
  },
  {
    id: 'slack-token',
    pattern: new RegExp(
      String.raw`(?<![\w.-])(?:xoxe\.)?(?:xox[abprse]|xapp)-[A-Za-z0-9-]{9,}[A-Za-z0-9]${END}`,
      'gd',
    ),
  },
  {
    id: 'slack-webhook',
    pattern: new RegExp(
      String.raw`hooks\.slack\.com/(?:services|workflows|triggers)/(?<secret>[A-Za-z0-9+/_-]{20,})`,
      'gd',
    ),
  },
  {
    id: 'google-api-key',
    pattern: new RegExp(String.raw`${BOUNDARY}AIza[A-Za-z0-9_-]{30,}${END}`, 'gd'),
  },
  {
    id: 'jwt',
    pattern: new RegExp(
      String.raw`${BOUNDARY}eyJ[\w-]{4,}\.eyJ[\w-]{4,}\.[\w-]*${END}`,
      'gd',
    ),
  },
  {
    // A digit is required, so prose like "Bearer token missing" stays.
    id: 'bearer-token',
    pattern: new RegExp(String.raw`${BOUNDARY}Bearer[ \t]{1,10}(?<secret>[A-Za-z0-9._~+/-]{8,}=*)`, 'gdi'),
    accept: (value) => /\d/.test(value),
  },
  {
    // `Authorization: Basic x`, `"authorization": "Token x"` in JSON, or `HTTP_AUTHORIZATION`
    // (and Apache's `REDIRECT_HTTP_AUTHORIZATION`) in a server's environment dump. Not
    // `authorization == null` in code.
    id: 'authorization',
    pattern: new RegExp(String.raw`${BOUNDARY}(?:REDIRECT_)?(?:HTTP_)?(?:Proxy[-_])?Authorization${HEADER_NAME_END}[:=](?!=)[ \t]{0,5}["']?${HEADER_VALUE}`, 'gdi'),
    accept: notEmptyValue,
    clip: true,
  },
  {
    // A `name=value`, or one opaque token with a digit, so `cookie: it expired` stays.
    // Several `Set-Cookie` headers logged as a list on one line (`"set-cookie": ["a=1", "b=2"]`,
    // as Node prints them) go as one: everything between the brackets, when the `]` ends the
    // value (not `[a]; b=1` or `[a=1], [b=2]`, which go whole). No `[` inside, so a run of
    // `Cookie: [` on one line can't make each one scan to the line's end. `HTTP_COOKIE` in an
    // environment dump may have `=` after it.
    id: 'cookie',
    pattern: new RegExp(
      String.raw`${BOUNDARY}(?:(?:REDIRECT_)?HTTP_COOKIE${HEADER_NAME_END}[:=]|(?:Set-)?Cookie${HEADER_NAME_END}:)[ \t]{0,5}` +
        String.raw`(?:\[[ \t]{0,5}(?<secretList>[^\s[\]][^[\]\r\n]*)(?<![ \t])[ \t]{0,5}\](?=[ \t]*(?:$|[\r\n}"']|,(?![ \t]*\[)))|["']?${HEADER_VALUE})`,
      'gdi',
    ),
    accept: (value) => value.includes('=') || (/^\S{8,}$/.test(value) && /\d/.test(value)),
    clip: true,
  },
  {
    id: 'url-token',
    // Without punctuation that ends a sentence or a bracket: `see ?code=abc), then`.
    pattern: new RegExp(String.raw`[?&#;](?:${QUERY_NAMES})=(?<secret>[^&#\s"'<>]+)(?<![.,;:!?)\]])`, 'gdi'),
  },
  {
    // The password in `scheme://user:password@host`, as in a database URL, up to the last `@`
    // before the path, query or fragment: a password may hold a raw `@`. A raw `/` ends it
    // (a URL must encode one), so `user:ab/cd@host` isn't caught. So does a quote or an angle
    // bracket that closes the URL (one before a space, `,`, `:`, a bracket or the line's end):
    // in `"http://localhost:5173","email":"qa@example.test"` the port isn't a password, and in
    // `mysql://root:it's@localhost` the password is `it's`.
    id: 'url-password',
    pattern: new RegExp(String.raw`(?<![\w+.-])[A-Za-z][A-Za-z0-9+.-]*://(?:[^\s/:@"'<>]|${URL_QUOTE})*:(?<secret>(?:[^\s/?#"'<>]|${URL_QUOTE})+)@`, 'gd'),
  },
  {
    // Not after `//` or `scheme://user:`: in `https://user@host` or `https://user:password@host`
    // that's part of the URL (`url-password` takes the password), not an email address.
    // It ends where the top-level domain's letters do: `a@example.test-backup` and
    // `a@example.test_old.csv` hold an address, `a@example.c0m` doesn't. The `@` may be
    // percent-encoded (`qa%40example.test`), as a URL's query string carries it, and an address
    // may start right after an escape (`%3Dqa%40example.test`, in a URL encoded inside another):
    // the escape is a delimiter, not part of the address, so `%` isn't taken in the local part.
    // All but `%2B`, an encoded `+`, which is part of a plus address (`qa%2Bcheckout%40…`):
    // without it the name before the plus was left in a HAR's URL (found by an audit of #40).
    id: 'email',
    pattern: new RegExp(
      String.raw`(?<!(?<!%[0-9A-Fa-f])[\w.+-]|%[0-9A-Fa-f]?|//|[A-Za-z][A-Za-z0-9+.-]{0,30}://[^\s/:@"'<>]{0,256}:)(?:[A-Za-z0-9._+-]|%2[Bb]){1,64}(?:@|%40)(?:[A-Za-z0-9-]{1,63}\.){1,10}[A-Za-z]{2,24}(?![A-Za-z0-9]|\.[A-Za-z0-9])`,
      'gd',
    ),
  },
  {
    // A user agent's product version stays (`Chrome/120.0.0.0`, `Whale/3.24.223.18`): after a
    // capitalised word of letters and a slash. Any other address after a slash goes, as in
    // `http://example.test/10.0.0.5/status` or Java's `broker.example.test/10.1.2.3:9092`.
    id: 'ipv4',
    pattern: new RegExp(String.raw`(?<![\w.]|(?<![\w./:-])[A-Z][A-Za-z]{1,30}/)(?:\d{1,3}\.){3}\d{1,3}(?!\w|\.\d)`, 'gd'),
    accept: ipv4IsRedacted,
  },
  {
    id: 'ipv6',
    pattern: new RegExp(
      String.raw`(?<![\w:])(?:(?:${H}:){7}${H}|(?:${H}(?::${H}){0,6})?::(?:${H}(?::${H}){0,6})?)(?![\w:])`,
      'gd',
    ),
    accept: ipv6IsRedacted,
  },
  {
    // Strict formats only (owner, 2026-12-12): international with a `+`, or North American
    // with separators, with or without the country code (`1-415-555-0132`). Bare digit runs
    // are IDs and timestamps far more often than phones.
    id: 'phone',
    pattern: new RegExp(
      String.raw`(?<![\w+])\+(?:\d{8,15}|\d{1,3}(?:[ .-]?\(\d{1,4}\))?(?:[ .-]\d{1,5}){1,5})(?!\w)` +
        String.raw`|(?<![\w+(.-])(?:1[ .-])?(?:\(\d{3}\) ?|\d{3}[-.])\d{3}[-.]\d{4}(?![\w-]|\.\d)`,
      'gd',
    ),
    // `+192.168.1.20` is an added line in a diff, and `ipv4`'s to name; `+34.612.345.678`,
    // with a group over 255, is a phone number.
    accept: (value) =>
      value.startsWith('+')
        ? digitCount(value) >= 8 && digitCount(value) <= 15 && !isDottedQuad(value.slice(1))
        : true,
  },
]
