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

function token(rule: Omit<TokenRule, 'kind'>): TokenRule {
  return { kind: 'token', ...rule }
}

export const SECRET_RULES: readonly SecretRule[] = [
  token({
    id: 'private-key',
    description: 'Private key block (PEM, OpenSSH, PGP)',
    source: 'gitleaks:private-key',
    keywords: ['-----begin'],
    pattern: /-----BEGIN[ \w]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,200}?(?<![A-Z0-9+/])([A-Z0-9+/]{40,4096})/dgi,
    entropy: 3,
  }),
  token({
    id: 'gcp-service-account',
    description: 'Google Cloud service account key JSON',
    source: 'kioku',
    keywords: ['private_key_id'],
    pattern: /"private_key_id"[ \t]{0,5}:[ \t]{0,5}"([a-f0-9]{40})"/dg,
    entropy: 3,
  }),
  token({
    id: 'aws-access-key-id',
    description: 'AWS access key ID',
    source: 'gitleaks:aws-access-token',
    keywords: ['a3t', 'akia', 'asia', 'abia', 'acca'],
    pattern: /\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16})\b/dg,
    entropy: 3,
    allow: /EXAMPLE$/,
  }),
  token({
    id: 'github-pat',
    description: 'GitHub personal access token (classic)',
    source: 'gitleaks:github-pat',
    keywords: ['ghp_'],
    pattern: /(ghp_[0-9a-zA-Z]{36})/dg,
    entropy: 3,
  }),
  token({
    id: 'github-fine-grained-pat',
    description: 'GitHub fine-grained personal access token',
    source: 'gitleaks:github-fine-grained-pat',
    keywords: ['github_pat_'],
    pattern: /(github_pat_\w{82})/dg,
    entropy: 3,
  }),
  token({
    id: 'github-oauth',
    description: 'GitHub OAuth access token',
    source: 'gitleaks:github-oauth',
    keywords: ['gho_'],
    pattern: /(gho_[0-9a-zA-Z]{36})/dg,
    entropy: 3,
  }),
  token({
    id: 'github-app-token',
    description: 'GitHub App user or installation token',
    source: 'gitleaks:github-app-token',
    keywords: ['ghu_', 'ghs_'],
    pattern: /((?:ghu|ghs)_[0-9a-zA-Z]{36})/dg,
    entropy: 3,
  }),
  token({
    id: 'github-refresh-token',
    description: 'GitHub refresh token',
    source: 'gitleaks:github-refresh-token',
    keywords: ['ghr_'],
    pattern: /(ghr_[0-9a-zA-Z]{36})/dg,
    entropy: 3,
  }),
  token({
    id: 'gitlab-pat',
    description: 'GitLab personal access token',
    source: 'gitleaks:gitlab-pat, gitlab-pat-routable',
    keywords: ['glpat-'],
    pattern: /(glpat-[\w-]{20,300}(?:\.[0-9a-z]{9})?)/dg,
    entropy: 3,
  }),
  token({
    id: 'gitlab-deploy-token',
    description: 'GitLab deploy token',
    source: 'gitleaks:gitlab-deploy-token',
    keywords: ['gldt-'],
    pattern: /(gldt-[\w-]{20})/dg,
    entropy: 3,
  }),
  token({
    id: 'gitlab-pipeline-trigger-token',
    description: 'GitLab pipeline trigger token',
    source: 'gitleaks:gitlab-ptt',
    keywords: ['glptt-'],
    pattern: /(glptt-[0-9a-f]{40})/dg,
    entropy: 3,
  }),
  token({
    id: 'gitlab-runner-registration-token',
    description: 'GitLab runner registration token',
    source: 'gitleaks:gitlab-rrt',
    keywords: ['gr1348941'],
    pattern: /(GR1348941[\w-]{20})/dg,
    entropy: 3,
  }),
  token({
    id: 'slack-bot-token',
    description: 'Slack bot token',
    source: 'gitleaks:slack-bot-token, slack-legacy-bot-token',
    keywords: ['xoxb-'],
    pattern: /(xoxb-\d{8,14}-[a-zA-Z0-9-]{18,100})/dg,
    entropy: 2,
  }),
  token({
    id: 'slack-user-token',
    description: 'Slack user token',
    source: 'gitleaks:slack-user-token',
    keywords: ['xoxp-', 'xoxe-'],
    pattern: /(xox[pe](?:-\d{10,13}){3}-[a-zA-Z0-9-]{28,34})/dg,
    entropy: 2,
  }),
  token({
    id: 'slack-app-token',
    description: 'Slack app-level token',
    source: 'gitleaks:slack-app-token',
    keywords: ['xapp-'],
    pattern: /(xapp-\d-[A-Z0-9]{1,30}-\d{1,30}-[a-z0-9]{1,100})/dgi,
    entropy: 2,
  }),
  token({
    id: 'slack-webhook-url',
    description: 'Slack webhook URL',
    source: 'gitleaks:slack-webhook-url',
    keywords: ['hooks.slack.com'],
    pattern: /hooks\.slack\.com\/(?:services|workflows|triggers)\/([A-Za-z0-9+/]{43,56})/dg,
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
    pattern: /\b((?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99})(?![\w-])/dg,
    entropy: 2,
  }),
  token({
    id: 'anthropic-api-key',
    description: 'Anthropic API key',
    source: 'gitleaks:anthropic-api-key, anthropic-admin-api-key',
    keywords: ['sk-ant-api03', 'sk-ant-admin01'],
    pattern: /\b(sk-ant-(?:api03|admin01)-[\w-]{93}AA)(?![\w-])/dg,
  }),
  token({
    id: 'openai-api-key',
    description: 'OpenAI API key',
    source: 'gitleaks:openai-api-key',
    keywords: ['t3blbkfj'],
    pattern: /\b(sk-(?:proj|svcacct|admin)-(?:[\w-]{74}|[\w-]{58})T3BlbkFJ(?:[\w-]{74}|[\w-]{58})|sk-[a-zA-Z0-9]{20}T3BlbkFJ[a-zA-Z0-9]{20})(?![\w-])/dg,
    entropy: 3,
  }),
  token({
    id: 'gcp-api-key',
    description: 'Google API key',
    source: 'gitleaks:gcp-api-key',
    keywords: ['aiza'],
    pattern: /\b(AIza[\w-]{35})(?![\w-])/dg,
    entropy: 4,
  }),
  token({
    id: 'cloudflare-origin-ca-key',
    description: 'Cloudflare Origin CA key',
    source: 'gitleaks:cloudflare-origin-ca-key',
    keywords: ['v1.0-'],
    pattern: /\b(v1\.0-[a-f0-9]{24}-[a-f0-9]{146})(?![\w-])/dg,
    entropy: 2,
  }),
  token({
    id: 'npm-access-token',
    description: 'npm access token',
    source: 'gitleaks:npm-access-token',
    keywords: ['npm_'],
    pattern: /\b(npm_[a-z0-9]{36})(?![\w-])/dgi,
    entropy: 2,
  }),
  token({
    id: 'kioku-pat',
    description: 'Kioku personal access token',
    source: 'kioku',
    keywords: ['kioku_pat_'],
    pattern: /(kioku_pat_[\w-]{20,128})/dg,
    entropy: 3,
  }),
  token({
    id: 'jwt',
    description: 'JSON Web Token',
    source: 'gitleaks:jwt',
    keywords: ['eyj'],
    pattern: /\b(eyJ[a-zA-Z0-9]{16,4096}\.eyJ[\w/\\-]{16,8192}\.(?:[\w/\\-]{10,4096}={0,2})?)(?![\w/\\=-])/dg,
    entropy: 3,
  }),
  token({
    id: 'bearer-token',
    description: 'Bearer token in an Authorization header',
    source: 'gitleaks:curl-auth-header (adapted)',
    keywords: ['bearer'],
    pattern: /\bBearer[ \t]{1,5}([\w~+/.-]{20,500}={0,2})(?![\w~+/.=-])/dgi,
    entropy: 3.5,
  }),
  token({
    id: 'url-credentials',
    description: 'Password embedded in a URL',
    source: 'kioku',
    keywords: ['://'],
    pattern: /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/?#@"'<>]{1,100}:([^\s/?#@"'<>]{3,200})@[^\s/?#@"'<>]/dgi,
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
