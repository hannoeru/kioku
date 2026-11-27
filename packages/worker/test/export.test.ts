import type { ExportManifest } from '../src/api/export'
import { describe, expect, it } from 'vitest'
import { parseNoteFile, renderNote } from '../src/markdown/note'
import { call, oauthConnection, origin, patConnection } from './fixtures/mcp'
import { actor, created, note, openVault, testVaultName } from './fixtures/vault'
import { readZip } from './fixtures/zip'

const decoder = new TextDecoder()

function getExport(token: string | undefined, query: Record<string, string> = {}): Promise<Response> {
  const url = new URL(`${origin}/api/export`)
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value)
  return call(url.toString(), {
    headers: token === undefined
      ? {}
      : { Authorization: `Bearer ${token}` },
  })
}

async function files(response: Response): Promise<Map<string, string>> {
  const entries = readZip(new Uint8Array(await response.arrayBuffer()))
  return new Map(entries.map(entry => [
    entry.name,
    decoder.decode(entry.data),
  ]))
}

describe('export endpoint', () => {
  it('downloads every note of the vault, with any status, as mirror files plus a manifest', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const kept = await created(stub, note('Kioku primary store', 'Kioku keeps notes in one Durable Object per vault.', { type: 'decision', topic_key: 'kioku/primary-store' }))
    const replacement = await created(stub, note('Kioku primary store v2', 'Kioku keeps notes in SQLite inside the vault Durable Object.', { type: 'decision', supersedes: kept.id }))
    const archived = await created(stub, note('Old laptop', 'The owner used a 2019 laptop.', { type: 'fact' }))
    await stub.forget(actor, {
      ids: [archived.id],
      mode: 'archive',
      reason: 'sold',
    })
    const japanese = await created(stub, note('日本語のノート', '記憶は Durable Object にあります。', { path: 'メモ/日本語のノート' }))
    const { token } = await patConnection(['memory:read'], [vault])

    const response = await getExport(token)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/zip')
    expect(response.headers.get('Content-Disposition')).toBe(`attachment; filename="kioku-${vault}-${new Date().toISOString().slice(0, 10)}.zip"`)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const zip = await files(response)
    const ids = [
      kept.id,
      replacement.id,
      archived.id,
      japanese.id,
    ]
    const mirrors = await Promise.all(ids.map(id => stub.exportNote(id)))
    expect([
      ...zip.keys(),
    ].sort()).toEqual([
      ...mirrors.map(mirror => `notes/${vault}/${mirror!.path}.md`),
      'manifest.json',
    ].sort())
    for (const mirror of mirrors)
      expect(zip.get(`notes/${vault}/${mirror!.path}.md`), mirror!.path).toBe(renderNote(mirror!))
    expect(parseNoteFile(zip.get(`notes/${vault}/メモ/日本語のノート.md`)!).body).toBe('記憶は Durable Object にあります。')

    const manifest = JSON.parse(zip.get('manifest.json')!) as ExportManifest
    expect(manifest).toMatchObject({ format: 1, vault })
    expect(Date.parse(manifest.exported_at)).not.toBeNaN()
    expect(manifest.notes).toEqual(expect.arrayContaining([
      {
        id: kept.id,
        path: kept.path,
        version: 2,
        status: 'superseded',
      },
      {
        id: replacement.id,
        path: replacement.path,
        version: 1,
        status: 'active',
      },
      {
        id: archived.id,
        path: archived.path,
        version: 2,
        status: 'archived',
      },
      {
        id: japanese.id,
        path: 'メモ/日本語のノート',
        version: 1,
        status: 'active',
      },
    ]))
    expect(manifest.notes).toHaveLength(4)
  })

  it('downloads a zip with only the manifest for an empty vault', async () => {
    const vault = testVaultName()
    const { token } = await patConnection(['memory:read'], [vault])

    const zip = await files(await getExport(token))

    expect([
      ...zip.keys(),
    ]).toEqual(['manifest.json'])
    expect(JSON.parse(zip.get('manifest.json')!).notes).toEqual([])
  })

  it('pages through the vault, so a vault larger than one page exports each note once', async () => {
    const vault = testVaultName()
    const stub = openVault(vault)
    const body = 'The owner keeps long research notes here. '.repeat(1500)
    const ids: string[] = []
    for (let index = 0; index < 70; index++)
      ids.push((await created(stub, note(`Research log ${index}`, `${index} ${body}`, { on_duplicate: 'create' }))).id)
    const first = await stub.exportPage(null)
    expect(first.next, 'about 64 KB notes fill the 4 MiB page before the vault ends').not.toBeNull()
    expect(first.files.length).toBeLessThan(70)
    const { token } = await patConnection(['memory:read'], [vault])

    const zip = await files(await getExport(token))
    const manifest = JSON.parse(zip.get('manifest.json')!) as ExportManifest

    expect(manifest.notes.map(entry => entry.id)).toEqual(ids)
    expect(zip.size).toBe(71)
  })

  it('uses the vault in the query when the token has it', async () => {
    const first = testVaultName()
    const second = testVaultName()
    await created(openVault(second), note('Second vault note', 'Only in the second vault.'))
    const { token } = await patConnection(['memory:read'], [first, second])

    const response = await getExport(token, { vault: second })

    expect(response.headers.get('Content-Disposition')).toContain(`kioku-${second}-`)
    expect(JSON.parse((await files(response)).get('manifest.json')!).vault).toBe(second)
  })

  it('answers 403 for a vault that the token does not have', async () => {
    const { token } = await patConnection(['memory:read'], [
      testVaultName(),
    ])

    const response = await getExport(token, { vault: 'someone-else' })

    expect(response.status).toBe(403)
    expect((await response.json<{ message: string }>()).message).toContain('Vault "someone-else" is not available to this token')
  })

  it('answers 401 with no token, an unknown token or an OAuth access token, like /api/context', async () => {
    const { token: oauth } = await oauthConnection(['memory:read'])
    for (const token of [undefined, `kioku_pat_${'a'.repeat(43)}`, oauth]) {
      const response = await getExport(token)
      expect(response.status, String(token)).toBe(401)
      expect(response.headers.get('WWW-Authenticate')).toBe('Bearer realm="kioku", error="invalid_token"')
    }
  })
})
