import { describe, expect, it } from 'vitest'
import { SECRET_RULES } from '../src/secrets/rules'
import { describeSecretFindings, scanForSecrets, shannonEntropy } from '../src/secrets/scan'

const DOLLAR = '$'
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const UPPER_ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'
const BASE64 = `${ALNUM}+/`
const BASE64URL = `${ALNUM}_-`
const HEX = '0123456789abcdef'
const DIGITS = '0123456789'
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

let seed = 0x6B696F6B
function random(alphabet: string, length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    out += alphabet[(((t ^ (t >>> 14)) >>> 0) % alphabet.length)]
  }
  return out
}

function b64url(value: string): string {
  return btoa(value).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function pem(label: string): string {
  const body = Array.from({ length: 4 }, () => random(BASE64, 64)).join('\n')
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----`
}

function rules(text: string): string[] {
  return scanForSecrets(text).map(finding => finding.rule)
}

interface RuleCase {
  rule: string
  positive: string[]
  nearMiss: string[]
}

const jwt = `${b64url('{"alg":"HS256","typ":"JWT"}')}.${b64url('{"sub":"1234567890","name":"Kioku"}')}.${random(BASE64URL, 43)}`

const cases: RuleCase[] = [
  {
    rule: 'private-key',
    positive: [
      pem('RSA PRIVATE KEY'),
      pem('OPENSSH PRIVATE KEY'),
      pem('PGP PRIVATE KEY BLOCK').replace('\n', '\nVersion: GnuPG v2\n\n'),
      `"private_key": "-----BEGIN PRIVATE KEY-----\\n${random(BASE64, 64)}\\n${random(BASE64, 64)}\\n-----END PRIVATE KEY-----\\n"`,
    ],
    nearMiss: [
      '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----',
      'Paste the block that starts with -----BEGIN OPENSSH PRIVATE KEY----- into the agent config.',
      pem('PUBLIC KEY'),
    ],
  },
  {
    rule: 'gcp-service-account',
    positive: [`{"type": "service_account", "project_id": "kioku", "private_key_id": "${random(HEX, 40)}"}`],
    nearMiss: ['{"type": "service_account", "private_key_id": "<key id>"}'],
  },
  {
    rule: 'aws-access-key-id',
    positive: [`aws configure set aws_access_key_id AKIA${random(BASE32, 16)}`],
    nearMiss: ['The AWS docs use AKIAIOSFODNN7EXAMPLE as the sample key ID.'],
  },
  {
    rule: 'aws-secret-access-key',
    positive: [`AWS_SECRET_ACCESS_KEY=${random(BASE64, 40)}`],
    nearMiss: ['aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
  },
  {
    rule: 'github-pat',
    positive: [`Use ghp_${random(ALNUM, 36)} for the backup job.`],
    nearMiss: ['Classic tokens look like ghp_xxxx and expire never.', `ghp_${'x'.repeat(36)}`],
  },
  {
    rule: 'github-fine-grained-pat',
    positive: [`token github_pat_${random(`${ALNUM}_`, 82)}`],
    nearMiss: ['Fine-grained tokens start with github_pat_ and carry repository scopes.'],
  },
  {
    rule: 'github-oauth',
    positive: [`gho_${random(ALNUM, 36)}`],
    nearMiss: ['OAuth apps get gho_ tokens.'],
  },
  {
    rule: 'github-app-token',
    positive: [`ghs_${random(ALNUM, 36)}`, `ghu_${random(ALNUM, 36)}`],
    nearMiss: ['Installation tokens (ghs_) last one hour.'],
  },
  {
    rule: 'github-refresh-token',
    positive: [`ghr_${random(ALNUM, 36)}`],
    nearMiss: ['Refresh tokens use the ghr_ prefix.'],
  },
  {
    rule: 'gitlab-pat',
    positive: [`glpat-${random(BASE64URL, 20)}`],
    nearMiss: [`glpat-${'x'.repeat(20)}`],
  },
  {
    rule: 'gitlab-deploy-token',
    positive: [`gldt-${random(BASE64URL, 20)}`],
    nearMiss: ['gldt-<token>'],
  },
  {
    rule: 'gitlab-pipeline-trigger-token',
    positive: [`glptt-${random(HEX, 40)}`],
    nearMiss: [`glptt-${'0'.repeat(40)}`],
  },
  {
    rule: 'gitlab-runner-registration-token',
    positive: [`GR1348941${random(BASE64URL, 20)}`],
    nearMiss: ['Registration tokens start with GR1348941.'],
  },
  {
    rule: 'slack-bot-token',
    positive: [`SLACK_BOT=xoxb-${random(DIGITS, 10)}-${random(DIGITS, 13)}-${random(ALNUM, 24)}`],
    nearMiss: ['xoxb-your-bot-token'],
  },
  {
    rule: 'slack-user-token',
    positive: [`xoxp-${random(DIGITS, 10)}-${random(DIGITS, 10)}-${random(DIGITS, 12)}-${random(LOWER_ALNUM, 32)}`],
    nearMiss: ['xoxp-...'],
  },
  {
    rule: 'slack-app-token',
    positive: [`xapp-1-A${random(UPPER_ALNUM, 10)}-${random(DIGITS, 13)}-${random(HEX, 64)}`],
    nearMiss: ['Socket Mode needs an xapp- token.'],
  },
  {
    rule: 'slack-webhook-url',
    positive: [`https://hooks.slack.com/services/T${random(UPPER_ALNUM, 8)}/B${random(UPPER_ALNUM, 8)}/${random(ALNUM, 24)}`],
    nearMiss: ['https://hooks.slack.com/services/T000/B000/XXXX'],
  },
  {
    rule: 'stripe-key',
    positive: [`sk_live_${random(ALNUM, 24)}`],
    nearMiss: ['sk_live_...', `sk_test_${'x'.repeat(24)}`],
  },
  {
    rule: 'anthropic-api-key',
    positive: [`ANTHROPIC_API_KEY=sk-ant-api03-${random(BASE64URL, 93)}AA`],
    nearMiss: ['sk-ant-api03-...'],
  },
  {
    rule: 'openai-api-key',
    positive: [`sk-proj-${random(BASE64URL, 74)}T3BlbkFJ${random(BASE64URL, 74)}`],
    nearMiss: ['sk-...', 'OPENAI_API_KEY=sk-proj-...'],
  },
  {
    rule: 'gcp-api-key',
    positive: [`AIza${random(BASE64URL, 35)}`],
    nearMiss: ['Google keys look like AIzaSy...'],
  },
  {
    rule: 'cloudflare-api-token',
    positive: [`CLOUDFLARE_API_TOKEN=${random(BASE64URL, 40)}`],
    nearMiss: [`cloudflare_account_id: ${random(HEX, 32)}`, 'CLOUDFLARE_API_TOKEN=<token>'],
  },
  {
    rule: 'cloudflare-global-api-key',
    positive: [`cloudflare_global_api_key: ${random(HEX, 37)}`],
    nearMiss: [`cloudflare_zone_id: ${random(HEX, 32)}`],
  },
  {
    rule: 'cloudflare-origin-ca-key',
    positive: [`v1.0-${random(HEX, 24)}-${random(HEX, 146)}`],
    nearMiss: ['Released v1.0-beta last week.'],
  },
  {
    rule: 'npm-access-token',
    positive: [`//registry.npmjs.org/:_authToken=npm_${random(LOWER_ALNUM, 36)}`],
    nearMiss: ['npm_config_registry is read from the environment.'],
  },
  {
    rule: 'kioku-pat',
    positive: [`Authorization uses kioku_pat_${random(BASE64URL, 43)}`],
    nearMiss: ['Headless agents send a kioku_pat_ token.', 'kioku_pat_xxxxxxxxxxxxxxxxxxxxxxxx'],
  },
  {
    rule: 'jwt',
    positive: [`The session cookie held ${jwt}.`],
    nearMiss: [`The header ${b64url('{"alg":"HS256"}')} names the algorithm.`],
  },
  {
    rule: 'bearer-token',
    positive: [`curl -H "Authorization: Bearer ${random(BASE64URL, 40)}" https://kioku.test/mcp`],
    nearMiss: ['curl -H "Authorization: Bearer <token>"', 'Authorization: Bearer $TOKEN'],
  },
  {
    rule: 'url-credentials',
    positive: [`DATABASE=postgres://kioku:${random(ALNUM, 16)}@db.internal:5432/kioku`, 'ftp://admin:abc@files.internal'],
    nearMiss: [`postgres://kioku:${DOLLAR}{DB_PASSWORD}@db.internal/kioku`, 'https://user@github.com/org/repo', 'git@github.com:org/repo.git'],
  },
  {
    rule: 'password-assignment',
    positive: [`DB_PASSWORD=${random(ALNUM, 16)}`, `"password": "${random(ALNUM, 12)}"`],
    nearMiss: ['password: correct-horse-battery', 'password_file=/run/secrets/db_password', 'password: changeme123'],
  },
  {
    rule: 'generic-secret-assignment',
    positive: [`api_key = "${random(ALNUM, 32)}"`, `client_secret: ${random(BASE64URL, 40)}`],
    nearMiss: [
      'token: 5f6ec56cfa6f8c67648d863582c7ae2f206d5c1c',
      'auth: fixed in 5f6ec56',
      'session_token_id: 01936f3e-2b7a-7c4e-9d1f-8a2b3c4d5e6f',
      `api_key: ${DOLLAR}{API_KEY}`,
      'api_key: AKIAIOSFODNN7EXAMPLE',
      'API_KEY=<token>',
      'secret: rotate it every quarter',
      'access_token: stored hashed in KV',
      'token_endpoint: https://kioku.test/token',
      'token:= password=api_key:',
    ],
  },
]

describe('rule set', () => {
  it('has unique rule ids and a source for each rule', () => {
    const ids = SECRET_RULES.map(rule => rule.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const rule of SECRET_RULES)
      expect(rule.source).not.toBe('')
  })

  it('has only lowercase keywords, because the scan lowercases the text once', () => {
    for (const rule of SECRET_RULES)
      expect(rule.keywords, rule.id).toEqual(rule.keywords.map(keyword => keyword.toLowerCase()))
  })

  it('has a test case for every rule', () => {
    expect(cases.map(c => c.rule).sort()).toEqual(SECRET_RULES.map(rule => rule.id).sort())
  })
})

describe.each(cases)('$rule', ({ rule, positive, nearMiss }) => {
  it.each(positive)('flags %s', (text) => {
    expect(rules(text)).toContain(rule)
  })

  it.each(nearMiss)('does not flag %s', (text) => {
    expect(scanForSecrets(text)).toEqual([])
  })
})

describe('scanForSecrets', () => {
  it('returns no findings for ordinary prose about tokens', () => {
    const note = [
      '# Kioku auth',
      '- [decision] PATs use the kioku_pat_ prefix and are stored hashed #auth',
      '- [fact] GitHub classic tokens start with ghp_ and Stripe keys with sk_live_',
      '- [fact] Commit 5f6ec56cfa6f8c67648d863582c7ae2f206d5c1c pinned Node 26',
      '- [fact] Note id 01JH5K3QW8X9V2B7N4M6R1T0YZ, request id 01936f3e-2b7a-7c4e-9d1f-8a2b3c4d5e6f',
      '- relation [[Secret scanning]]',
    ].join('\n')
    expect(scanForSecrets(note)).toEqual([])
  })

  it('reports one finding when a specific rule and a generic rule match the same value', () => {
    const findings = scanForSecrets(`GITHUB_TOKEN=ghp_${random(ALNUM, 36)}`)
    expect(findings.map(finding => finding.rule)).toEqual(['github-pat'])
  })

  it('reports each secret with its 1-based line, in text order', () => {
    const text = [
      '# Deploy notes',
      '',
      `Stripe: sk_live_${random(ALNUM, 24)}`,
      'Nothing secret here.',
      `api_key = "${random(ALNUM, 32)}"`,
      `ghp_${random(ALNUM, 36)} and gho_${random(ALNUM, 36)}`,
    ].join('\n')
    expect(scanForSecrets(text).map(({ rule, line }) => ({ rule, line }))).toEqual([
      { rule: 'stripe-key', line: 3 },
      { rule: 'generic-secret-assignment', line: 5 },
      { rule: 'github-pat', line: 6 },
      { rule: 'github-oauth', line: 6 },
    ])
  })

  it('reports the line where a multi-line private key starts its key material', () => {
    const findings = scanForSecrets(`Server key:\n\n${pem('EC PRIVATE KEY')}`)
    expect(findings).toEqual([
      {
        rule: 'private-key',
        description: 'Private key block (PEM, OpenSSH, PGP)',
        line: 4,
        preview: expect.any(String),
      },
    ])
  })

  it('finds a secret inside Japanese text', () => {
    const token = `ghp_${random(ALNUM, 36)}`
    const findings = scanForSecrets(`メモ:\nGitHubのトークンは${token}です。絶対に共有しないこと。`)
    expect(findings).toEqual([
      {
        rule: 'github-pat',
        description: 'GitHub personal access token (classic)',
        line: 2,
        preview: 'ghp_…',
      },
    ])
  })

  it('finds a password assignment with Japanese text around it', () => {
    expect(rules(`本番DBの設定\nDB_PASSWORD=${random(ALNUM, 16)}\n以上`)).toEqual(['password-assignment'])
  })
})

describe('previews', () => {
  const secrets = [
    `ghp_${random(ALNUM, 36)}`,
    `sk_live_${random(ALNUM, 24)}`,
    `postgres://kioku:${random(ALNUM, 16)}@db.internal/kioku`,
    'ftp://admin:abc@files.internal',
    `api_key = "${random(ALNUM, 32)}"`,
    pem('RSA PRIVATE KEY'),
    jwt,
  ]

  it.each(secrets)('shows at most 4 characters and an ellipsis for %s', (text) => {
    const [finding] = scanForSecrets(text)
    expect(finding).toBeDefined()
    expect(finding!.preview).toMatch(/^.{1,4}…$/u)
  })

  it('never shows more than half of a short secret', () => {
    expect(scanForSecrets('ftp://admin:abc@files.internal')[0]!.preview).toBe('a…')
  })

  it('keeps the secret out of the reason text', () => {
    const token = `ghp_${random(ALNUM, 36)}`
    const reason = describeSecretFindings(scanForSecrets(`line one\n${token}`))
    expect(reason).toContain('line 2: GitHub personal access token (classic) (github-pat, starts with "ghp_…")')
    expect(reason).toContain('replace it with a placeholder')
    expect(reason).not.toContain(token.slice(4))
  })

  it('lists at most 10 findings in the reason text and counts the rest', () => {
    const text = Array.from({ length: 12 }, () => `ghp_${random(ALNUM, 36)}`).join('\n')
    const reason = describeSecretFindings(scanForSecrets(text))
    expect(reason).toContain('12 secrets')
    expect(reason).toContain('line 10:')
    expect(reason).not.toContain('line 11:')
    expect(reason).toContain('and 2 more')
  })
})

describe('shannonEntropy', () => {
  it('is 0 for a repeated character and log2(n) for n distinct characters', () => {
    expect(shannonEntropy('aaaa')).toBe(0)
    expect(shannonEntropy('abcd')).toBe(2)
  })
})

describe('performance', () => {
  const size = 64 * 1024
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size)
  const inputs: Record<string, string> = {
    'one long word': fill('a'),
    'repeated token prefixes': fill('ghp_github_pat_glpat-xoxb-AKIA'),
    'private key headers without key material': fill('-----BEGIN RSA PRIVATE KEY-----'),
    'assignments without values': fill('password=api_key: token:= '),
    'assignment keys without separators': fill(`${'secret_'.repeat(20)} `),
    'unterminated JWT segments': fill(`eyJ${'a'.repeat(30)}.`),
    'URLs without an @': fill('https://user:pass'),
    'bearer headers': fill('Bearer '),
    'slack token fragments': fill('xoxb-1234567890-'),
    'random base64 lines': Array.from({ length: 1024 }, () => random(BASE64, 63)).join('\n'),
    'many short URL credentials': fill('a://b:abc@c '),
    'many real secrets': Array.from({ length: 1500 }, () => `ghp_${random(ALNUM, 36)} `).join(''),
  }

  it.each(Object.entries(inputs))('scans 64 KB of %s', (_, text) => {
    expect(() => scanForSecrets(text)).not.toThrow()
  })
})
