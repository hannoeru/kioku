import type { GitSync } from '../../src/sync/durable-object'
import type { VaultDurableObject } from '../../src/vault'
import { createExecutionContext, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test'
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
  const sync = gitSyncStub(env, vault)
  // A vault name such as `personal` can be in more than one test, and the object keeps its state between tests.
  await runInDurableObject(sync, (_instance, state) => {
    state.storage.sql.exec('DELETE FROM files')
    state.storage.sql.exec('DELETE FROM issues')
    for (const [key] of state.storage.kv.list())
      state.storage.kv.delete(key)
  })
  return {
    vault,
    repo,
    notes: openVault(vault),
    sync,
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

// The first run: with no synced commit, it imports every note file of the branch head.
export async function imported(synced: SyncedVault): Promise<void> {
  await synced.sync.run()
  await runAlarms(synced)
  if ((await synced.sync.status()).last_error !== null)
    throw new Error(`the import failed: ${(await synced.sync.status()).last_error}`)
}

// Every request to the fake GitHub that is not a read. Kioku asks for installation tokens, and makes no other POST, PUT or PATCH.
export async function gitWrites(): Promise<string[]> {
  return (await fakeGitHub().stats()).requests.filter(request => !request.startsWith('GET ') && !/^POST \/app\/installations\/\d+\/access_tokens$/u.test(request))
}

// Same value as `git hash-object`.
export async function blobSha(text: string): Promise<string> {
  const content = encoder.encode(text)
  const header = encoder.encode(`blob ${content.byteLength}\0`)
  const object = new Uint8Array(header.byteLength + content.byteLength)
  object.set(header)
  object.set(content, header.byteLength)
  return [
    ...new Uint8Array(await crypto.subtle.digest('SHA-1', object)),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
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
