import type { SyncRemote } from './model'
import { z } from 'zod'
import { VAULT_NAME } from '../vault/stub'

export interface SyncConfig {
  app: { appId: string, privateKey: string }
  webhookSecret: string
  remotes: SyncRemote[]
}

const REMOTE = /^([\w.-]+)\/([\w.-]+)@(\S+)$/u

const reposSchema = z.string().transform((value, ctx) => {
  try {
    return JSON.parse(value) as unknown
  }
  catch {
    ctx.addIssue({ code: 'custom', message: 'GITHUB_SYNC_REPOS is not JSON' })
    return z.NEVER
  }
}).pipe(z.record(
  z.string().regex(VAULT_NAME),
  z.string().regex(REMOTE, 'each GITHUB_SYNC_REPOS value is "<owner>/<repo>@<branch>"'),
).refine((remotes) => {
  const repos = Object.values(remotes).map(spec => spec.slice(0, spec.indexOf('@')).toLowerCase())
  return new Set(repos).size === repos.length
}, 'each GITHUB_SYNC_REPOS repository syncs with one vault only'))

const syncEnvSchema = z.object({
  GITHUB_SYNC_APP_ID: z.string().regex(/^\d+$/u, 'GITHUB_SYNC_APP_ID is the numeric App ID'),
  GITHUB_SYNC_PRIVATE_KEY: z.string().includes('-----BEGIN PRIVATE KEY-----', { message: 'GITHUB_SYNC_PRIVATE_KEY is a PKCS#8 PEM key' }),
  GITHUB_SYNC_WEBHOOK_SECRET: z.string().min(16),
  GITHUB_SYNC_REPOS: reposSchema,
})

const secretNames = Object.keys(syncEnvSchema.shape)

export function syncConfig(env: object): SyncConfig | null {
  const values = env as Record<string, unknown>
  if (secretNames.some(name => !values[name]))
    return null
  const parsed = syncEnvSchema.safeParse(env)
  if (!parsed.success) {
    console.error('Git sync is off: its secrets are not valid', z.prettifyError(parsed.error))
    return null
  }
  const { GITHUB_SYNC_APP_ID, GITHUB_SYNC_PRIVATE_KEY, GITHUB_SYNC_WEBHOOK_SECRET, GITHUB_SYNC_REPOS } = parsed.data
  return {
    app: { appId: GITHUB_SYNC_APP_ID, privateKey: GITHUB_SYNC_PRIVATE_KEY },
    webhookSecret: GITHUB_SYNC_WEBHOOK_SECRET,
    remotes: Object.entries(GITHUB_SYNC_REPOS).map(([vault, spec]) => {
      const [, owner, repo, branch] = REMOTE.exec(spec)!
      return {
        vault,
        owner: owner!,
        repo: repo!,
        branch: branch!,
      }
    }),
  }
}

export function syncRemote(env: object, vault: string): SyncRemote | null {
  return syncConfig(env)?.remotes.find(remote => remote.vault === vault) ?? null
}

export function remoteName(remote: SyncRemote): string {
  return `${remote.owner}/${remote.repo}@${remote.branch}`
}
