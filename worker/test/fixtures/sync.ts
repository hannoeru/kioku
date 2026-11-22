import type { GitSync } from '../../src/sync/durable-object'
import type { VaultDurableObject } from '../../src/vault'
import { createExecutionContext, runDurableObjectAlarm, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { onTestFinished } from 'vitest'
import worker from '../../src/index'
import { gitSyncStub } from '../../src/sync/stub'
import { vaultRegistry } from '../../src/vault/registry'
import { fakeGitHub } from '../github'
import { openVault, testVaultName } from './vault'

export const repoOwner = 'owner'
export const webhookSecret = '{{SECRET_ggmqctx2}}'
export const syncOwnerId = 1001

const encoder = new TextEncoder()
let privateKey: Promise<string> | undefined

async function pkcs8Pem(): Promise<string> {
  const pair = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  }, true, ['sign', 'verify']) as CryptoKeyPair
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer)
  const base64 = btoa(String.fromCharCode(...der)).match(/.{1,64}/g)!.join('\n')
  return `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----\n`
}

// Sets env keys for this test only. The test Worker and the Durable Objects share the same env object.
export function setEnv(values: Record<string, string>): void {
  const target = env as unknown as Record<string, string | undefined>
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, target[key]]))
  Object.assign(target, values)
  onTestFinished(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined)
        delete target[key]
      else
        target[key] = value
    }
  })
}

export function signInEnv(): Record<string, string> {
  return {
    GITHUB_CLIENT_ID: 'Iv1.test-client',
    GITHUB_CLIENT_SECRET: 'test-github-secret',
    COOKIE_SECRET: 'test-cookie-secret-with-enough-length',
    ALLOWED_GITHUB_IDS: `${syncOwnerId}, 42`,
  }
}

export interface SyncedVault {
  vault: string
  repo: string
  notes: DurableObjectStub<VaultDurableObject>
  sync: DurableObjectStub<GitSync>
}

// A vault with Git sync on, and its repository in the fake GitHub with one commit that holds `files`.
export async function syncedVault({ files = { '.gitignore': '.obsidian/workspace*.json\n' }, empty = false, vault = testVaultName() }: { files?: Record<string, string>, empty?: boolean, vault?: string } = {}): Promise<SyncedVault> {
  privateKey ??= pkcs8Pem()
  const repo = `kioku-${vault}`
  await vaultRegistry(env).create(vault)
  await fakeGitHub().createRepository(repoOwner, repo, { files, empty })
  setEnv({
    ...signInEnv(),
    GITHUB_SYNC_APP_ID: '12345',
    GITHUB_SYNC_PRIVATE_KEY: await privateKey,
    GITHUB_SYNC_WEBHOOK_SECRET: webhookSecret,
    GITHUB_SYNC_REPOS: JSON.stringify({ [vault]: `${repoOwner}/${repo}@main` }),
  })
  return {
    vault,
    repo,
    notes: openVault(vault),
    sync: gitSyncStub(env, vault),
  }
}

export function push(synced: SyncedVault, files: Record<string, string | null>, parent?: string): Promise<string> {
  return fakeGitHub().push(repoOwner, synced.repo, {
    files,
    ...(parent !== undefined && { parent }),
  })
}

export function repoFiles(synced: SyncedVault): Promise<Record<string, string>> {
  return fakeGitHub().files(repoOwner, synced.repo)
}

// Runs every alarm the object sets, and stops after a failed run, which schedules its own retry.
export async function runAlarms(synced: SyncedVault): Promise<void> {
  while (await runDurableObjectAlarm(synced.sync)) {
    if ((await synced.sync.status()).last_error !== null)
      return
  }
}

export async function deliver(synced: SyncedVault, after: string): Promise<void> {
  await synced.sync.notify(after)
  await runAlarms(synced)
}

export async function signature(body: string, secret = webhookSecret): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body)))
  return `sha256=${[...mac].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export async function callWorker(input: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext()
  const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, env, ctx)
  await waitOnExecutionContext(ctx)
  return response
}
