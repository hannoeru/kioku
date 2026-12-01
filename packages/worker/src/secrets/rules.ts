interface RuleBase {
  id: string
  description: string
  source: string
  keywords: readonly string[]
  entropy?: number
  allow?: RegExp
}

export interface TokenRule extends RuleBase {
  kind: 'token'
  pattern: RegExp
}

export interface AssignmentRule extends RuleBase {
  kind: 'assignment'
  key: RegExp
  value: RegExp
  ignoreKey?: RegExp
}

export type SecretRule = TokenRule | AssignmentRule

const IGNORED_KEY = /author|(?:id|ids|name|url|uri|endpoint|type|length|size|file|path|count|expiry|expires|ttl|header|prefix|format|scope|version)$|public|csrf|tokeniz/i

const END = String.raw`(?![\w-])`

function token(rule: Omit<TokenRule, 'kind' | 'pattern'> & { pattern: string, flags?: string }): TokenRule {
  const { pattern, flags = '', ...rest } = rule
  return {
    kind: 'token',
    // eslint-disable-next-line no-restricted-syntax -- SECRET_RULES patterns are constants, not caller input, and secrets.test.ts bounds their backtracking. Expires 2027-06-01.
    pattern: new RegExp(pattern, `dg${flags}`),
    ...rest,
  }
}

export const SECRET_RULES: readonly SecretRule[] = [
  token({
    id: 'private-key',
    description: 'Private key block (PEM, OpenSSH, PGP)',
    source: 'gitleaks:private-key',
    keywords: ['-----begin'],
    pattern: String.raw`-----BEGIN[ A-Z0-9_]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,200}?(?<![A-Za-z0-9+/])([A-Za-z0-9+/]{40,4096})`,
    flags: 'i',
    entropy: 3,
  }),
  token({
    id: 'gcp-service-account',
    description: 'Google Cloud service account key JSON',
    source: 'kioku',
    keywords: ['private_key_id'],
    pattern: String.raw`"private_key_id"[ \t]{0,5}:[ \t]{0,5}"([a-f0-9]{40})"`,
    entropy: 3,
  }),
  token({
    id: 'aws-access-key-id',
    description: 'AWS access key ID',
    source: 'gitleaks:aws-access-token',
    keywords: ['a3t', 'akia', 'asia', 'abia', 'acca'],
    pattern: String.raw`\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b`,
    entropy: 3,
    allow: /EXAMPLE$/,
  }),
  token({
    id: 'github-pat',
    description: 'GitHub personal access token (classic)',
    source: 'gitleaks:github-pat',
    keywords: ['ghp_'],
    pattern: String.raw`(ghp_[0-9a-zA-Z]{36})`,
    entropy: 3,
  }),
  token({
    id: 'github-fine-grained-pat',
    description: 'GitHub fine-grained personal access token',
    source: 'gitleaks:github-fine-grained-pat',
    keywords: ['github_pat_'],
    pattern: String.raw`(github_pat_\w{82})`,
    entropy: 3,
  }),
  token({
    id: 'github-oauth',
    description: 'GitHub OAuth access token',
    source: 'gitleaks:github-oauth',
    keywords: ['gho_'],
    pattern: String.raw`(gho_[0-9a-zA-Z]{36})`,
    entropy: 3,
  }),
  token({
    id: 'github-app-token',
    description: 'GitHub App user or installation token',
    source: 'gitleaks:github-app-token',
    keywords: ['ghu_', 'ghs_'],
    pattern: String.raw`((?:ghu|ghs)_[0-9a-zA-Z]{36})`,
    entropy: 3,
  }),
  token({
    id: 'github-refresh-token',
    description: 'GitHub refresh token',
    source: 'gitleaks:github-refresh-token',
    keywords: ['ghr_'],
    pattern: String.raw`(ghr_[0-9a-zA-Z]{36})`,
    entropy: 3,
  }),
  token({
    id: 'gitlab-pat',
    description: 'GitLab personal access token',
    source: 'gitleaks:gitlab-pat, gitlab-pat-routable',
    keywords: ['glpat-'],
    pattern: String.raw`(glpat-[\w-]{20,300}(?:\.[0-9a-z]{9})?)`,
    entropy: 3,
  }),
  token({
    id: 'gitlab-deploy-token',
    description: 'GitLab deploy token',
    source: 'gitleaks:gitlab-deploy-token',
    keywords: ['gldt-'],
    pattern: String.raw`(gldt-[0-9a-zA-Z_-]{20})`,
    entropy: 3,
  }),
  token({
    id: 'gitlab-pipeline-trigger-token',
    description: 'GitLab pipeline trigger token',
    source: 'gitleaks:gitlab-ptt',
    keywords: ['glptt-'],
    pattern: String.raw`(glptt-[0-9a-f]{40})`,
    entropy: 3,
  }),
  token({
    id: 'gitlab-runner-registration-token',
    description: 'GitLab runner registration token',
    source: 'gitleaks:gitlab-rrt',
    keywords: ['gr1348941'],
    pattern: String.raw`(GR1348941[\w-]{20})`,
    entropy: 3,
  }),
  token({
    id: 'slack-bot-token',
    description: 'Slack bot token',
    source: 'gitleaks:slack-bot-token, slack-legacy-bot-token',
    keywords: ['xoxb-'],
    pattern: String.raw`(xoxb-[0-9]{8,14}-[a-zA-Z0-9-]{18,100})`,
    entropy: 2,
  }),
  token({
    id: 'slack-user-token',
    description: 'Slack user token',
    source: 'gitleaks:slack-user-token',
    keywords: ['xoxp-', 'xoxe-'],
    pattern: String.raw`(xox[pe](?:-[0-9]{10,13}){3}-[a-zA-Z0-9-]{28,34})`,
    entropy: 2,
  }),
  token({
    id: 'slack-app-token',
    description: 'Slack app-level token',
    source: 'gitleaks:slack-app-token',
    keywords: ['xapp-'],
    pattern: String.raw`(xapp-\d-[A-Z0-9]{1,30}-\d{1,30}-[a-z0-9]{1,100})`,
    flags: 'i',
    entropy: 2,
  }),
  token({
    id: 'slack-webhook-url',
    description: 'Slack webhook URL',
    source: 'gitleaks:slack-webhook-url',
    keywords: ['hooks.slack.com'],
    pattern: String.raw`hooks\.slack\.com/(?:services|workflows|triggers)/([A-Za-z0-9+/]{43,56})`,
  }),
  token({
    id: 'stripe-key',
    description: 'Stripe secret or restricted key',
    source: 'gitleaks:stripe-access-token',
    keywords: [
      'sk_test',
      'sk_live',
      'sk_prod',
      'rk_test',
      'rk_live',
      'rk_prod',
    ],
    pattern: String.raw`\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})${END}`,
    entropy: 2,
  }),
  token({
    id: 'anthropic-api-key',
    description: 'Anthropic API key',
    source: 'gitleaks:anthropic-api-key, anthropic-admin-api-key',
    keywords: ['sk-ant-api03', 'sk-ant-admin01'],
    pattern: String.raw`\b(sk-ant-(?:api03|admin01)-[a-zA-Z0-9_-]{93}AA)${END}`,
  }),
  token({
    id: 'openai-api-key',
    description: 'OpenAI API key',
    source: 'gitleaks:openai-api-key',
    keywords: ['t3blbkfj'],
    pattern: String.raw`\b(sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})${END}`,
    entropy: 3,
  }),
  token({
    id: 'gcp-api-key',
    description: 'Google API key',
    source: 'gitleaks:gcp-api-key',
    keywords: ['aiza'],
    pattern: String.raw`\b(AIza[\w-]{35})${END}`,
    entropy: 4,
  }),
  token({
    id: 'cloudflare-origin-ca-key',
    description: 'Cloudflare Origin CA key',
    source: 'gitleaks:cloudflare-origin-ca-key',
    keywords: ['v1.0-'],
    pattern: String.raw`\b(v1\.0-[a-f0-9]{24}-[a-f0-9]{146})${END}`,
    entropy: 2,
  }),
  token({
    id: 'npm-access-token',
    description: 'npm access token',
    source: 'gitleaks:npm-access-token',
    keywords: ['npm_'],
    pattern: String.raw`\b(npm_[a-z0-9]{36})${END}`,
    flags: 'i',
    entropy: 2,
  }),
  token({
    id: 'kioku-pat',
    description: 'Kioku personal access token',
    source: 'kioku',
    keywords: ['kioku_pat_'],
    pattern: String.raw`(kioku_pat_[A-Za-z0-9_-]{20,128})`,
    entropy: 3,
  }),
  token({
    id: 'jwt',
    description: 'JSON Web Token',
    source: 'gitleaks:jwt',
    keywords: ['eyj'],
    pattern: String.raw`\b(eyJ[a-zA-Z0-9]{16,4096}\.eyJ[a-zA-Z0-9/\\_-]{16,8192}\.(?:[a-zA-Z0-9/\\_-]{10,4096}={0,2})?)(?![\w/\\=-])`,
    entropy: 3,
  }),
  token({
    id: 'bearer-token',
    description: 'Bearer token in an Authorization header',
    source: 'gitleaks:curl-auth-header (adapted)',
    keywords: ['bearer'],
    pattern: String.raw`\bBearer[ \t]{1,5}([\w~+/.-]{20,500}={0,2})(?![\w~+/.=-])`,
    flags: 'i',
    entropy: 3.5,
  }),
  token({
    id: 'url-credentials',
    description: 'Password embedded in a URL',
    source: 'kioku',
    keywords: ['://'],
    pattern: String.raw`(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}://[^\s:/?#@"'<>]{1,100}:([^\s/?#@"'<>]{3,200})@[^\s/?#@"'<>]`,
    flags: 'i',
  }),
  {
    kind: 'assignment',
    id: 'aws-secret-access-key',
    description: 'AWS secret access key',
    source: 'kioku',
    keywords: ['aws', 'secret_access_key', 'secretaccesskey'],
    key: /aws[\w.-]{0,20}secret|secret[_.-]?access[_.-]?key/i,
    value: /^[A-Z0-9/+]{40}$/i,
    entropy: 4,
  },
  {
    kind: 'assignment',
    id: 'cloudflare-api-token',
    description: 'Cloudflare API token',
    source: 'gitleaks:cloudflare-api-key',
    keywords: ['cloudflare', 'cf_api', 'cf-api'],
    key: /cloudflare|(?:^|[_.-])cf[_.-]api/i,
    value: /^[\w-]{40}$/,
    entropy: 2,
  },
  {
    kind: 'assignment',
    id: 'cloudflare-global-api-key',
    description: 'Cloudflare global API key',
    source: 'gitleaks:cloudflare-global-api-key',
    keywords: ['cloudflare', 'cf_api', 'cf-api'],
    key: /cloudflare|(?:^|[_.-])cf[_.-]api/i,
    value: /^[a-f0-9]{37}$/,
    entropy: 2,
  },
  {
    kind: 'assignment',
    id: 'password-assignment',
    description: 'Password assigned to a variable or setting',
    source: 'gitleaks:generic-api-key (adapted)',
    keywords: [
      'passwd',
      'password',
      'pwd',
      'passphrase',
    ],
    key: /passw(?:or)?d|pwd|passphrase/i,
    value: /^(?![a-z_.-]+$)(?!.*:\/\/)/i,
    ignoreKey: IGNORED_KEY,
    entropy: 3,
  },
  {
    kind: 'assignment',
    id: 'generic-secret-assignment',
    description: 'Secret, token or API key assigned to a variable or setting',
    source: 'gitleaks:generic-api-key (adapted)',
    keywords: [
      'secret',
      'token',
      'api',
      'key',
      'auth',
      'credential',
      'creds',
    ],
    key: /secret|token|api[_.-]?key|access[_.-]?key|private[_.-]?key|credential|creds|auth/i,
    value: /^(?![a-z_.-]+$)(?![0-9a-f]{1,40}$)(?![0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)(?:[\w.-]{10,150}|[a-z0-9][a-z0-9+/]{11,149})={0,3}$/i,
    ignoreKey: IGNORED_KEY,
    entropy: 3.5,
  },
]
