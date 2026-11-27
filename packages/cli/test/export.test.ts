import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { exportVault } from '../src/export.ts'
import { fake } from './fakes.ts'

const zip = new Uint8Array([
  0x50,
  0x4B,
  0x05,
  0x06,
  ...Array.from({ length: 18 }).fill(0) as number[],
])

const directories: string[] = []

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kioku-export-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function zipResponse() {
  return new Response(zip, {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': 'attachment; filename="kioku-personal-2026-11-21.zip"',
    },
  })
}

describe('exportVault', () => {
  it('downloads /api/export with the token and writes the zip under the server file name', async () => {
    const f = fake()
    f.http('/api/export', zipResponse)
    const cwd = scratch()
    const path = await exportVault(f.session, { origin: 'https://kioku.example.com', token: 'kioku_pat_secret', cwd })
    expect(path).toBe(join(cwd, 'kioku-personal-2026-11-21.zip'))
    expect(new Uint8Array(readFileSync(path))).toEqual(zip)
    expect(f.requests[0]!.url).toBe('https://kioku.example.com/api/export')
    expect(new Headers(f.requests[0]!.init?.headers).get('authorization')).toBe('Bearer kioku_pat_secret')
    expect(f.output.join('\n')).not.toContain('kioku_pat_secret')
  })

  it('passes the vault and writes to --out', async () => {
    const f = fake()
    f.http('/api/export', zipResponse)
    const cwd = scratch()
    const path = await exportVault(f.session, {
      origin: 'https://kioku.example.com',
      token: 't',
      vault: 'work',
      out: 'backup.zip',
      cwd,
    })
    expect(f.requests[0]!.url).toBe('https://kioku.example.com/api/export?vault=work')
    expect(path).toBe(join(cwd, 'backup.zip'))
  })

  it('fails clearly on 401 and writes no file', async () => {
    const f = fake()
    f.http('/api/export', () => new Response('{"error":"invalid_token"}', { status: 401 }))
    const cwd = scratch()
    await expect(exportVault(f.session, { origin: 'https://kioku.example.com', token: 't', cwd })).rejects.toThrow(/refused KIOKU_TOKEN \(401\).*memory:read.*https:\/\/kioku\.example\.com\/settings\/tokens/)
  })

  it('shows the message of a JSON error, not the raw body', async () => {
    const f = fake()
    f.http('/api/export', () => Response.json({ error: 'forbidden', message: 'Vault "work" is not available to this token. Available vaults: personal.' }, { status: 403 }))
    await expect(exportVault(f.session, {
      origin: 'https://kioku.example.com',
      token: 't',
      vault: 'work',
      cwd: scratch(),
    })).rejects.toThrow('GET https://kioku.example.com/api/export?vault=work returned HTTP 403: Vault "work" is not available to this token. Available vaults: personal.')
  })

  it('needs KIOKU_TOKEN', async () => {
    const f = fake()
    await expect(exportVault(f.session, {
      origin: 'https://kioku.example.com',
      token: undefined,
      cwd: tmpdir(),
    })).rejects.toThrow(/Set KIOKU_TOKEN/)
    expect(f.requests).toEqual([])
  })

  it('does not overwrite an existing file', async () => {
    const f = fake()
    f.http('/api/export', zipResponse)
    const cwd = scratch()
    writeFileSync(join(cwd, 'backup.zip'), 'keep me')
    await expect(exportVault(f.session, {
      origin: 'https://kioku.example.com',
      token: 't',
      out: 'backup.zip',
      cwd,
    })).rejects.toThrow(/exists/)
    expect(readFileSync(join(cwd, 'backup.zip'), 'utf8')).toBe('keep me')
  })

  it('refuses a response that is not a zip', async () => {
    const f = fake()
    f.http('/api/export', () => new Response('<html>', {
      headers: { 'content-type': 'text/html' },
    }))
    await expect(exportVault(f.session, {
      origin: 'https://kioku.example.com',
      token: 't',
      cwd: tmpdir(),
    })).rejects.toThrow(/not application\/zip/)
  })
})
