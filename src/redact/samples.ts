/**
 * Test data for the redaction engine (suite handoff, section 10, step 10). Adding a case is one
 * line. Every value is made up. The repo is public, so anything shaped like a real vendor key is
 * joined from parts at run time (`join`), so the source never holds the whole string and GitHub's
 * secret scanning has nothing to find.
 */

export interface SecretSample {
  /** The rule expected to catch it: the label in `[REDACTED:<rule>-1]`. */
  rule: string
  /** The text around the secret, with `{}` where the secret goes. */
  template: string
  secret: string
}

const sample = (rule: string, template: string, secret: string): SecretSample => ({ rule, template, secret })

/** Joins a fake key from parts, so the whole key never appears in the source. */
export const join = (...parts: string[]): string => parts.join('')

/** `count` characters cycling through `alphabet`: long, made-up key bodies. */
export const body = (count: number, alphabet = 'aB3dE5gH7jK9mN1pQ2sT4vW6yZ8'): string =>
  Array.from({ length: count }, (_, i) => alphabet[(i * 7) % alphabet.length]).join('')

export const fill = (s: SecretSample): string => s.template.replace('{}', s.secret)

export const SECRET_SAMPLES: SecretSample[] = [
  // Email addresses
  sample('email', 'contact {} about the crash', 'alice@example.test'),
  sample('email', 'mailto:{}', 'qa.tester+checkout@mail.example.co.uk'),
  sample('email', '{"user":{"email":"{}"}}', 'Bob_O-Neil@Example.ORG'),
  sample('email', '//TODO:{} fix this', 'dev@example.test'),
  sample('email', 'http://localhost:3000?email={}', 'qa@example.test'),
  sample('email', 'copied to {}-backup', 'alice@example.test'),
  sample('email', 'file {}_old.csv', 'alice@example.test'),
  sample('email', '"https://example.test","mailto:{}"', 'alice@example.test'),
  // Percent-encoded, as a URL's query string carries it (a HAR keeps each request's URL).
  sample('email', 'GET /api/user?email={}&page=2', 'qa%40example.test'),
  sample('email', '"url": "https://shop.example.test/login?next=/cart&user={}"', 'Bob.Tester%40mail.example.co.uk'),
  // Inside a URL that is itself encoded in a query string: the escapes before it aren't the address.
  sample('email', 'GET /login?returnUrl=%2Faccount%2Fsettings%2Fnotifications%2Fpreferences%2Fedit%3Ftab%3Dmain%26email%3D{}&x=1', 'qa%40example.test'),
  sample('email', '/profile%3Femail%3D{}', 'dev%40example.test'),
  // A plus address, as a query string carries it: the `+` is written `%2B`, and is part of the address.
  sample('email', 'GET /api/user?email={}&page=2', 'qa.tester%2Bcheckout%40mail.example.co.uk'),
  sample('email', '"url": "https://shop.example.test/invite?to={}"', '%2Bqa%2bsignup%40example.test'),
  sample('email', '/login%3Fnext%3D%2Fcart%26user%3D{}', 'john.smith%2Btest%40example.test'),

  // IPv4: everything except loopback and 0.0.0.0 (owner, 2026-12-12)
  sample('ipv4', 'connect ECONNREFUSED {}:5432', '203.0.113.7'),
  sample('ipv4', 'upstream {} timed out', '10.0.0.12'),
  sample('ipv4', 'gateway={}', '192.168.1.20'),
  sample('ipv4', 'from {}, port 22', '172.16.4.9'),
  sample('ipv4', 'GET http://{}/admin', '198.51.100.23'),
  sample('ipv4', 'X-Forwarded-For: {}', '255.255.255.254'),
  sample('ipv4', 'GET http://example.test/{}/status', '10.0.0.5'),
  sample('ipv4', 'proxy/{} refused', '120.0.0.1'),
  sample('ipv4', 'subnet/{} unreachable', '10.0.0.07'),
  sample('ipv4', '+{} gateway', '192.168.1.20'),
  sample('ipv4', 'Connection to broker.example.test/{}:9092 failed', '10.1.2.3'),
  sample('ipv4', 'peer Node.Internal/{}:7000 left', '10.1.2.4'),

  // IPv6
  sample('ipv6', 'listening on [{}]:443', '2001:db8::8a2e:370:7334'),
  sample('ipv6', 'peer {} connected', 'fe80::1ff:fe23:4567:890a'),
  sample('ipv6', 'addr {}', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'),
  sample('ipv6', 'route {} default', '2001::'),

  // Phone numbers: strict formats only (owner, 2026-12-12)
  sample('phone', 'call {} for support', '+44 20 7946 0958'),
  sample('phone', 'tel: {}', '+1 (415) 555-0132'),
  sample('phone', 'sms to {}', '+14155550132'),
  sample('phone', 'phone={}', '+1-415-555-0132'),
  sample('phone', 'Phone: {}', '(415) 555-0132'),
  sample('phone', 'phone {} ext 3', '415-555-0132'),
  sample('phone', 'fax {}', '415.555.0132'),
  sample('phone', 'call {} now', '1-415-555-0132'),
  sample('phone', 'call {} now', '1 (415) 555-0132'),
  sample('phone', 'toll free {}', '1.800.555.0132'),
  sample('phone', 'call {} now', '+34.612.345.678'),

  // JWTs (a made-up header, payload and signature)
  sample('jwt', 'token={}', join('eyJ', 'hbGciOiJIUzI1NiJ9', '.', 'eyJ', 'zdWIiOiJxYS0xIn0', '.', body(43))),
  sample('jwt', 'id_token: {}', join('eyJ', 'hbGciOiJub25lIn0', '.', 'eyJ', 'zdWIiOiJxYS0yIn0', '.')),

  // Bearer tokens and Authorization headers
  sample('bearer-token', 'retrying with Bearer {}', body(40)),
  sample('bearer-token', 'Bearer {} sent', body(30) + '=='),
  sample('bearer-token', 'curl -H "Authorization: Bearer {}" https://api.example.test', body(32)),
  sample('authorization', 'Authorization: Basic {}', 'cWE6aHVudGVyMg=='),
  sample('authorization', '{"Authorization": "Token {}"}', body(24)),
  sample('authorization', 'proxy-authorization: {}', 'Negotiate-' + body(20)),
  sample('bearer-token', 'sent bearer {} twice', body(40)),
  sample('authorization', 'Authorization={}', 'cWE6aHVudGVyMg=='),
  sample('authorization', "{'Authorization': 'NTLM {}'}", 'TlRMTVNTUAABAAAAB4IIogAAAAA='),
  sample('authorization', 'Authorization: Digest {}', 'username="qa", realm="example", response="6629fae49393a05397450978507c4ef1"'),
  sample('authorization', 'HTTP_AUTHORIZATION: Basic {}', 'cWE6aHVudGVyMg=='),
  sample('authorization', 'HTTP_PROXY_AUTHORIZATION={}', 'cWE6aHVudGVyMg=='),
  sample('authorization', 'REDIRECT_HTTP_AUTHORIZATION=Basic {}', 'cWE6aHVudGVyMg=='),
  sample('authorization', 'curl -H "Authorization: Basic {}" -d "" https://example.test/login', 'cWE6aHVudGVyMg=='),
  sample('authorization', '["Authorization: Basic {}",""]', 'cWE6aHVudGVyMg=='),
  sample('authorization', '{"Authorization": "Basic {}", "Accept": "*/*"}', 'cWE6aHVudGVyMg=='),
  sample('authorization', 'Authorization: ApiKey {}\r\nHost: example.test', 'k3y-with-no-vendor-prefix'),

  // Cookies
  sample('cookie', 'Cookie: {}', 'session=abc123def; theme=dark'),
  sample('cookie', 'set-cookie: {}', 'sid=Zm9vYmFy; Path=/; HttpOnly; Secure'),
  sample('cookie', '"cookie": "{}"', 'csrftoken=q1w2e3r4'),
  sample('cookie', 'Cookie: {}', 'abc123def456'),
  sample('cookie', 'Set-Cookie: {}', 'sid="s3cr3tvalue"; Path=/'),
  sample('cookie', '{"cookie": "{}", "accept": "*/*"}', String.raw`sid=\"s3cr3tvalue\"; theme=dark`),
  sample('cookie', "'HTTP_COOKIE': '{}',", 'sessionid=abc123def'),
  sample('cookie', "curl -H 'Cookie: {}' https://example.test", 'sid="s3cr3tvalue"'),
  sample('cookie', '{"cookie": "{}"}', String.raw`sid=\"s3cr3tvalue\"`),
  sample('cookie', 'Set-Cookie: {}]', '[sid=abc12345; Path=/], [token=xyz98765; Path=/'),
  sample('cookie', 'Cookie: {}', '[abc]; sid=s3cr3tvalue'),
  sample('cookie', '{"set-cookie": [{}], "accept": "*/*"}', '"sid=Zm9vYmFy"'),
  sample('cookie', 'Set-Cookie: {})', 'sid="s3cr3tvalue" (cached'),
  sample('cookie', 'HTTP_COOKIE={}', 'sessionid=abc123def'),
  sample('cookie', '"set-cookie": [{}]', '"sid=Zm9vYmFy; Path=/", "theme=dark"'),
  sample('cookie', "'set-cookie': [ {} ],", "'sid=Zm9vYmFy'"),

  // Tokens in URL query strings and fragments
  sample('url-token', 'GET /callback?code={}&state=ok', body(20)),
  sample('url-token', 'https://app.example.test/reset?token={}', body(32)),
  sample('url-token', 'redirect to /#access_token={}&expires_in=3600', body(30)),
  sample('url-token', 'https://bucket.example.test/a.png?X-Amz-Date=20261212&X-Amz-Signature={}', body(64, '0123456789abcdef')),
  sample('url-token', 'https://example.test/app;jsessionid={}', body(32, '0123456789ABCDEF')),
  sample('url-token', 'see ?code={}), then', 'abc12345'),

  // Passwords in URLs and connection strings
  sample('url-password', 'DATABASE_URL=postgres://admin:{}@localhost:5432/app', 's3cretPass'),
  sample('url-password', 'redis://:{}@127.0.0.1:6379', 'p4ssw0rd'),
  sample('url-password', 'GET https://alice:{}@example.test/x', 'hunter2'),
  sample('url-password', 'postgres://admin:{}@localhost:5432/app', 'p@ssw0rd'),
  sample('url-password', 'mysql://root:{}@localhost/app', "it's"),
  sample('url-password', 'postgres://user:{}@localhost/app', 'p<a>ss'),

  // Vendor keys (owner, 2026-12-12: AWS, GitHub, Stripe, Slack, Google, OpenAI, Anthropic)
  sample('aws-access-key', 'aws_access_key_id = {}', join('AK', 'IA', body(16, 'ABCDEFGHJKLMNPQRSTUVWXYZ234567'))),
  sample('aws-access-key', 'creds {} expired', join('AS', 'IA', body(16, 'QRSTUVWXYZ234567ABCDEFGHJKLMNP'))),
  sample('github-token', 'GITHUB_TOKEN={}', join('gh', 'p_', body(36))),
  sample('github-token', 'git clone https://{}@github.com/o/r', join('gh', 'o_', body(36))),
  sample('github-token', 'token {}.', join('gh', 's_', '123456_', 'eyJ', body(40), '.', body(60), '.', body(43))),
  sample('github-token', 'pat: {}', join('github', '_pat_', body(22), '_', body(59))),
  sample('github-token', 'push failed.{}', join('gh', 'p_', body(36))),
  sample('github-token', 'cp {}-backup', join('github', '_pat_', body(22), '_', body(59))),
  sample('stripe-key', 'key {}-old', join('sk', '_live_', body(24))),
  sample('stripe-key', 'STRIPE_SECRET_KEY={}', join('sk', '_live_', body(99))),
  sample('stripe-key', 'key "{}"', join('rk', '_test_', body(24))),
  sample('stripe-key', 'org key {}', join('sk', '_org_live_', body(30))),
  sample('slack-token', 'SLACK_BOT_TOKEN={}', join('xo', 'xb-', '1234567890', '-', '9876543210', '-', body(24))),
  sample('slack-token', 'user token {}', join('xo', 'xp-', '1234567890-1234567890-1234567890-', body(32))),
  sample('slack-token', 'app token {}', join('xa', 'pp-1-', 'A0B1C2D3E4-', '1234567890-', body(64, '0123456789abcdef'))),
  sample('slack-token', 'rotating {}', join('xo', 'xe.', 'xo', 'xp-1-', body(80))),
  sample('slack-webhook', 'POST https://hooks.slack.com/services/{}', join('T0', 'A1B2C3D4/', 'B0A1B2C3D4/', body(24))),
  sample('google-api-key', 'maps?key={}&libraries=places', join('AI', 'za', body(35))),
  sample('openai-key', 'OPENAI_API_KEY={}', join('sk', '-proj-', body(64), '_', body(60))),
  sample('openai-key', 'Authorization header was {}', join('sk', '-', body(48))),
  sample('anthropic-key', 'ANTHROPIC_API_KEY={}', join('sk', '-ant-', 'api03-', body(93), 'AA')),
  sample('anthropic-key', 'admin {}', join('sk', '-ant-', 'admin01-', body(93), 'AA')),
]

/** Text that looks a little like a secret and must come back unchanged. */
export const SAFE_STRINGS: string[] = [
  '',
  'Expected 200 but got 500',
  'Server listening on 127.0.0.1:5173',
  'connect to 127.10.0.1 and 0.0.0.0:8080',
  'bound to [::1]:4317',
  'loopback 0:0:0:0:0:0:0:1 and unspecified 0:0:0:0:0:0:0:0',
  'http://localhost:4317/',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
  'version 1.2.3, build v1.2.3.4',
  'at Object.<anonymous> (src/app.ts:120:15)',
  'Error at 2026-12-12T10:30:00.000Z after 10:30:00',
  'request id 1702375800123, order 4155550132',
  'phone 555-0132 is too short',
  'Total: 1,234,567.89',
  'std::vector<int> and Foo::bar()',
  'abc::def is a namespace, not an address',
  'MAC 00:1A:2B:3C:4D:5E',
  'user@localhost',
  'npm install @scope/pkg@1.2.3',
  'IP 999.1.1.1 is not an address',
  'GUID 123e4567-e89b-12d3-a456-426614174000',
  'Missing Authorization header',
  'Bearer token missing',
  'Bearer authentication failed',
  'Missing Authorization:\nGET /api/users 200 OK',
  'auth scheme: Bearer\n2026-12-12T10:30:00Z request',
  'Set-Cookie:\nnext line',
  'a list ending in Cookie\n: a=1 starts the next line',
  'cookie: it expired yesterday',
  'cookie: expired 2 days ago',
  'cookie: [see the list below]',
  '"set-cookie": [],',
  'Set-Cookie: [\nnext line]',
  'Edg/120.0.0.0 and OPR/106.0.0.0',
  'order 21-212-555-0199 and part 1-212-555-01991',
  'a@example.c0m is not an address',
  'Rust paths f64:: and u8::',
  '{"authorization": null, "cookie": null}',
  '{"authorization": false, "Authorization": undefined}',
  'Authorization: Bearer',
  'Authorization: Basic\nHost: example.test',
  'range 10:: is not an address',
  'if (authorization == null) return',
  '{"origin":"http://localhost:5173","build":"qa@7"}',
  '{"http://localhost":"qa@7"}',
  'sk_test_configuration_file',
  'sk_test_configuration-file and rk_live_environment-name',
  'YaBrowser/24.1.0.0 Whale/3.24.223.18 Viber/21.5.0.3',
  'http_cookie = request.cookies',
  'class sk-loading-spinner-container-wrapper',
  'https://qa-user@example.test/x has a user but no password',
  'Set the Cookie header first',
  '?page=2&sort=asc&tokenizer=bpe',
  'eyJ alone is not a token',
  'x+1 = 2',
  'diff +12 34 lines',
  '/api/v1/users/10/posts',
  'pip install scikit-learn; import sk-learn',
  'the AKIA prefix, the ghp_ prefix, and xoxb- tokens',
  'task_live_reload and desk_test_mode',
  'xoxo-gossip-girl',
  'AIza is a prefix',
  // Stripe documents publishable keys as safe to expose.
  `publishable ${join('pk', '_live_', body(24, 'zyxwvu9876'))}`,
]
