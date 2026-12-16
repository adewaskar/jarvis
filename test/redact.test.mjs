import { test } from 'node:test'
import assert from 'node:assert/strict'
import { redact } from '../bridge/redact.mjs'

const leaks = (line, secret) => assert.ok(!redact(line).includes(secret), redact(line))

test('hides bearer tokens and API key headers', () => {
  leaks('curl -H "Authorization: Bearer abc123def456ghi" https://api.x.com', 'abc123def456ghi')
  leaks("curl -H 'xi-api-key: 9f8e7d6c5b4a' https://api.elevenlabs.io", '9f8e7d6c5b4a')
  assert.match(redact('Authorization: Bearer abc123def456ghi'), /Authorization: Bearer \[redacted\]/)
})

// Built from pieces so this file never holds anything shaped like a real key.
const fake = (prefix, n) => prefix + 'Fake0'.repeat(Math.ceil(n / 5)).slice(0, n)

test('hides well-known key formats on their own', () => {
  const anthropic = fake('sk-ant-api03-', 24)
  const github = fake('ghp_', 30)
  const google = fake('AIza', 32)
  leaks(`export KEY=${anthropic}`, anthropic.slice(13))
  leaks(`git push https://${github}@github.com/x`, github.slice(4))
  leaks(`key ${google}`, google.slice(4))
  const telegram = `123456789:AA${'Fake0'.repeat(7)}`
  leaks(`bot token ${telegram}`, telegram.slice(12))
})

test('hides named secrets, flags and URL logins', () => {
  leaks('ELEVENLABS_API_KEY=abcd1234efgh', 'abcd1234efgh')
  leaks('{"password": "hunter22"}', 'hunter22')
  leaks('mysql -u root --password s3cr3tpw db', 's3cr3tpw')
  leaks('fetch https://me:pa55word@example.com/feed', 'pa55word')
  leaks('https://api.x.com/v1?token=qwerty12345&q=1', 'qwerty12345')
})

test('leaves ordinary lines alone', () => {
  for (const line of [
    '▶ what is a token used for in a language model',
    '→ Bash npm test',
    '✓ WebSearch 5 results for weather in Ghent',
    '◀ It is 14 degrees, sir. (3.2s, $0.04)',
  ]) {
    assert.equal(redact(line), line)
  }
})

test('hides every cookie, not just the first pair', () => {
  const line = redact('curl -H "Cookie: session=alpha123; refresh=beta456" https://x.com')
  assert.ok(!line.includes('alpha123') && !line.includes('beta456'), line)
  assert.match(line, /https:\/\/x\.com/)
})

test('hides headers and secrets serialised as JSON or quoted', () => {
  leaks('{"headers":{"Authorization":"Basic opaque12345"}}', 'opaque12345')
  leaks('{"headers":{"x-api-key":"k9k9k9"}}', 'k9k9k9')
  leaks('API_KEY="abc def ghi"', 'def ghi')
  leaks("SECRET='two words'", 'two words')
  leaks('password=abc', 'abc')
})

test('hides a Telegram token inside a Bot API URL', () => {
  const token = `123456789:AA${'Fake0'.repeat(7)}`
  leaks(`curl https://api.telegram.org/bot${token}/getMe`, token.slice(12))
})

test('hides scheme-prefixed, half-redacted and cut-off secrets', () => {
  leaks('token=Bearer opaque12345', 'opaque12345')
  leaks('{"token":"Bearer opaque12345"}', 'opaque12345')
  const shaped = `sk-ant-api03-${'Fake0'.repeat(5)}`
  leaks(`PASSWORD="${shaped} tail-secret"`, 'tail-secret')
  leaks('PASSWORD="correct horse batt', 'horse batt')
  assert.match(redact('PASSWORD="[redacted]"'), /PASSWORD="\[redacted\]"/)
})
