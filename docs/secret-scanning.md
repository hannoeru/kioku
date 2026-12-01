# Secret scanning

Kioku does not store secrets. The vault Durable Object calls `scanForSecrets(text)` from `packages/worker/src/secrets/scan.ts` on each write, edit, restore, import and collection file. The scan covers every field that the change writes: the title, the body, the path, the topic key, the tags, the source and the extra frontmatter. Each of them goes to the R2 mirror. The scan also covers the `reason` of an archive, a delete and an un-archive, because Kioku keeps it in the audit summary and in the tombstone. If the scan returns findings, the change fails, and `describeSecretFindings(findings)` gives the reason that goes back to the agent. The reason names the rule, the line and the first characters of each secret. It never contains the full secret.

```ts
interface SecretFinding {
  rule: string // rule id, for example 'github-pat'
  description: string // 'GitHub personal access token (classic)'
  line: number // 1-based line where the secret starts
  preview: string // at most 4 characters, then '…'
}
```

A preview shows the first 4 characters of the secret, or half of the secret if it is shorter than 8 characters. A preview of `ghp_…` tells the agent the token type. It does not help an attacker.

## How the scan works

The rules are data in `packages/worker/src/secrets/rules.ts`. A rule has one of two kinds.

- A **token** rule has a regular expression that finds a secret by its own shape, such as `ghp_` followed by 36 characters. Capture group 1 is the secret.
- An **assignment** rule finds a secret by its context: a key such as `DB_PASSWORD` or `api_key`, a separator (`=`, `:`, `:=`, `=>`, `?=`) and a value. One shared regular expression finds all `key = value` pairs. Then each assignment rule tests the key and the value.

The scan follows the gitleaks model.

1. **Keywords first.** The scan lowercases the text one time. A rule runs only if one of its keywords is in the text. Most notes contain no token prefixes, so most token rules do not run.
2. **Regular expression.** The rule's expression runs over the original text.
3. **Filters.** A match is not a finding when the value is a placeholder, when it matches the rule's `allow` expression, or when its Shannon entropy is less than the rule's `entropy` value.
4. **One finding per secret.** When two rules match the same characters, the rule that comes first in `SECRET_RULES` wins. Specific rules come before the generic rules, so `GITHUB_TOKEN=ghp_…` gives one `github-pat` finding.

These values are placeholders for all rules: `true`, `false`, `null` and similar words; one repeated character; values that contain `${`, `$(` or `{{`; `$NAME`, `%NAME%`, `@NAME@` and `<…>`; values that contain `xxxx`, `***`, `...` or `…`; and values that contain `example`, `placeholder`, `redacted`, `changeme`, `dummy` or `your_`.

### Cost bound

JavaScript regular expressions backtrack. Gitleaks uses Go's RE2, which does not. To keep the scan linear, each quantifier in the rules has an upper limit, and the character classes next to each other do not overlap where backtracking could repeat. Each rule is a regular expression literal, so `pnpm lint` checks it with `regexp/no-super-linear-backtracking` and refuses a rule that can backtrack. The `performance` tests in `packages/worker/test/secrets.test.ts` also scan 64 KB inputs that target each rule (repeated prefixes, private key headers with no key, keys with no separator, JWT segments with no end). They do not measure time, because a loaded CI machine can make a correct scan slow.

## Rules

Source: gitleaks `config/gitleaks.toml` at commit `5f6ec56cfa6f8c67648d863582c7ae2f206d5c1c`. "kioku" means that gitleaks has no default rule for this secret.

| Rule id | Finds | Source | Entropy |
| --- | --- | --- | --- |
| `private-key` | PEM, OpenSSH and PGP private key blocks, also with `\n` escapes in JSON | gitleaks `private-key` | 3 |
| `gcp-service-account` | `"private_key_id"` in Google service account JSON | kioku | 3 |
| `aws-access-key-id` | `AKIA…`, `ASIA…` and other AWS access key IDs | gitleaks `aws-access-token` | 3 |
| `github-pat` | `ghp_` tokens | gitleaks `github-pat` | 3 |
| `github-fine-grained-pat` | `github_pat_` tokens | gitleaks `github-fine-grained-pat` | 3 |
| `github-oauth` | `gho_` tokens | gitleaks `github-oauth` | 3 |
| `github-app-token` | `ghu_` and `ghs_` tokens | gitleaks `github-app-token` | 3 |
| `github-refresh-token` | `ghr_` tokens | gitleaks `github-refresh-token` | 3 |
| `gitlab-pat` | `glpat-` tokens, also the routable form | gitleaks `gitlab-pat`, `gitlab-pat-routable` | 3 |
| `gitlab-deploy-token` | `gldt-` tokens | gitleaks `gitlab-deploy-token` | 3 |
| `gitlab-pipeline-trigger-token` | `glptt-` tokens | gitleaks `gitlab-ptt` | 3 |
| `gitlab-runner-registration-token` | `GR1348941` tokens | gitleaks `gitlab-rrt` | 3 |
| `slack-bot-token` | `xoxb-` tokens | gitleaks `slack-bot-token`, `slack-legacy-bot-token` | 2 |
| `slack-user-token` | `xoxp-` and `xoxe-` user tokens | gitleaks `slack-user-token` | 2 |
| `slack-app-token` | `xapp-` tokens | gitleaks `slack-app-token` | 2 |
| `slack-webhook-url` | `hooks.slack.com/services/…` URLs | gitleaks `slack-webhook-url` | none |
| `stripe-key` | `sk_live_`, `rk_test_` and other Stripe keys | gitleaks `stripe-access-token` | 2 |
| `anthropic-api-key` | `sk-ant-api03-` and `sk-ant-admin01-` keys | gitleaks `anthropic-api-key`, `anthropic-admin-api-key` | none |
| `openai-api-key` | OpenAI keys that contain `T3BlbkFJ` | gitleaks `openai-api-key` | 3 |
| `gcp-api-key` | `AIza` Google API keys | gitleaks `gcp-api-key` | 4 |
| `cloudflare-origin-ca-key` | `v1.0-` Origin CA keys | gitleaks `cloudflare-origin-ca-key` | 2 |
| `npm-access-token` | `npm_` tokens | gitleaks `npm-access-token` | 2 |
| `kioku-pat` | Kioku `kioku_pat_` tokens | kioku | 3 |
| `jwt` | JSON Web Tokens | gitleaks `jwt` | 3 |
| `bearer-token` | `Bearer <token>` in headers and curl commands | gitleaks `curl-auth-header`, adapted | 3.5 |
| `url-credentials` | the password in `scheme://user:password@host` | kioku | none |
| `aws-secret-access-key` | 40-character values for keys such as `AWS_SECRET_ACCESS_KEY` | kioku | 4 |
| `cloudflare-api-token` | 40-character values for keys that contain `cloudflare` or `cf_api` | gitleaks `cloudflare-api-key` | 2 |
| `cloudflare-global-api-key` | 37-character hex values for the same keys | gitleaks `cloudflare-global-api-key` | 2 |
| `password-assignment` | values for keys that contain `password`, `passwd`, `pwd` or `passphrase` | gitleaks `generic-api-key`, adapted | 3 |
| `generic-secret-assignment` | values for keys that contain `secret`, `token`, `api_key`, `access_key`, `private_key`, `credential`, `creds` or `auth` | gitleaks `generic-api-key`, adapted | 3.5 |

### Differences from gitleaks

- Gitleaks requires many tokens to end before a space, a quote or `;`. Kioku requires only that no word character or `-` follows. Thus a token directly before Japanese text (`…です`) is still found.
- `private-key` finds a header followed by at least 40 base64 characters, and does not need the `-----END` line. A truncated key that someone pastes is still a finding. A block with no key material, such as `-----BEGIN PRIVATE KEY-----\n...`, is not a finding. The label between `BEGIN` and `PRIVATE KEY` cannot contain `-`, so one header cannot extend into the next one.
- `jwt` needs `eyJ` at the start of the first two segments, and the keyword is `eyj`, not `ey`. A JSON header always encodes to `eyJ`, and `ey` is in many ordinary words such as "key".
- The two assignment rules for generic secrets do not use the gitleaks key pattern `[\w.-]{0,50}?(?:keyword)…`. That pattern backtracks badly in JavaScript. Kioku finds each `key = value` pair one time, and then tests the key. They also skip:
  - keys that name metadata, not a secret: `author`, `public`, `csrf`, and keys that end in `id`, `name`, `url`, `endpoint`, `type`, `length`, `size`, `file`, `path`, `count`, `expires`, `ttl`, `header`, `prefix`, `format`, `scope` or `version`;
  - values with only letters, `_`, `.` and `-` (gitleaks does the same);
  - values that contain `://`;
  - for `generic-secret-assignment`: hex values of 40 characters or fewer, such as commit SHAs, and UUIDs.
- `password-assignment` is a separate rule with entropy 3, because passwords are shorter than API keys. With entropy 3.5 a value needs at least 12 characters.

## What is not covered

- Weak passwords. `password: hunter2` has low entropy and is not a finding. A password with only letters and `-`, such as `correct-horse-battery`, is also not a finding.
- A secret that is 40 hex characters or shorter in a generic assignment, such as `api_secret: 9f86d081884c7d659a2feaa0c55ad015`. Commit SHAs look the same.
- Secrets without a known prefix and without a key, such as a random string alone in a sentence.
- Encoded secrets (base64 of a token, a JWT inside base64).
- Secrets split over two lines or with spaces in them.
- Most of the other rules in the gitleaks default configuration, such as the rules for many SaaS products. Add them when a real note needs them.
- Values that the assignment parser stops at the first `(`, `)`, `{`, `}`, `[`, `]`, `<`, `>`, `;`, `,`, quote or space. A password with these characters gives only the part before the character, and that part can be too short or have too little entropy.

## Add a rule

1. Find the rule in the current gitleaks `config/gitleaks.toml` if it has one. Copy its regular expression, keywords and entropy, and record the gitleaks rule id in `source`. If gitleaks has no rule, use `source: 'kioku'`.
2. Add the rule to `SECRET_RULES` in `packages/worker/src/secrets/rules.ts`. Put it before the generic assignment rules, so that it wins when both match.
   - Use a token rule when the secret has its own prefix or shape. Write its `pattern` as a regular expression literal with the `d` and `g` flags. Put the secret in capture group 1. Use `(?![\w-])` instead of the gitleaks end group.
   - Use an assignment rule when only the key tells you that the value is a secret. Give a `key` expression and a `value` expression for the full value.
   - Write the keywords in lowercase.
   - Give each quantifier an upper limit, and do not put a quantified class next to a class that matches the same characters.
3. Add a case to `cases` in `packages/worker/test/secrets.test.ts`, with at least one text that the rule must find and one near miss that it must not find, such as a placeholder or a sentence about the token type. Build test secrets with the `random` helper. Do not put real-looking secrets in the source. The test `has a test case for every rule` fails until the case exists.
4. Add an input that targets the new expression to the `performance` test if it can backtrack.
5. Add a row to the table in this file.
6. Run `pnpm check`.
