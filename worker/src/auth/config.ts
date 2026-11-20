import { z } from 'zod'

const publicOriginSchema = z
  .url({ protocol: /^https?$/ })
  .transform(value => new URL(value))
  .refine(url => url.pathname === '/' && !url.search && !url.hash, 'PUBLIC_ORIGIN must be an origin with no path')
  .transform(url => url.origin)

export function parsePublicOrigin(value: unknown): string {
  return publicOriginSchema.parse(value)
}

const allowlistSchema = z
  .string()
  .transform(value => value.split(',').map(entry => entry.trim()).filter(Boolean))
  .pipe(z.array(z.string().regex(/^[1-9]\d*$/, 'ALLOWED_GITHUB_IDS must hold numeric GitHub user IDs')))
  .transform(ids => new Set(ids.map(Number)))

const signInConfigSchema = z.object({
  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
  COOKIE_SECRET: z.string().min(32),
  ALLOWED_GITHUB_IDS: allowlistSchema,
})

export interface SignInConfig {
  githubClientId: string
  githubClientSecret: string
  cookieSecret: string
  allowedGithubIds: ReadonlySet<number>
}

export function parseSignInConfig(env: unknown): SignInConfig {
  const parsed = signInConfigSchema.parse(env)
  return {
    githubClientId: parsed.GITHUB_CLIENT_ID,
    githubClientSecret: parsed.GITHUB_CLIENT_SECRET,
    cookieSecret: parsed.COOKIE_SECRET,
    allowedGithubIds: parsed.ALLOWED_GITHUB_IDS,
  }
}
