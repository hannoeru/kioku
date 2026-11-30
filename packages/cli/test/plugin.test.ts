import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { chatgptPlugin } from '../src/plugin.ts'
import { fake, REPO_ROOT } from './fakes.ts'

const directories: string[] = []

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), 'kioku-plugin-'))
  directories.push(directory)
  return directory
}

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true })
})

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

describe('chatgptPlugin', () => {
  it('writes a local marketplace whose plugin connects to the origin with OAuth', async () => {
    const f = fake()
    const cwd = scratch()
    const root = await chatgptPlugin(f.session, { origin: 'https://kioku.example.com/', cwd })
    expect(root).toBe(join(cwd, 'kioku-chatgpt-plugin'))

    const marketplace = readJson(join(root, '.agents/plugins/marketplace.json'))
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({
        name: 'kioku',
        source: { source: 'local', path: './plugins/kioku' },
      }),
    ])

    const plugin = join(root, 'plugins/kioku')
    expect(readJson(join(plugin, 'plugin.json'))).toMatchObject({
      name: 'kioku',
      extensions: {
        'com.openai': {
          interface: { displayName: 'Kioku' },
        },
      },
    })
    expect(readJson(join(plugin, 'mcp.json')).mcpServers.kioku).toEqual({
      type: 'streamable-http',
      url: 'https://kioku.example.com/mcp',
      extensions: {
        'com.openai': {
          auth: {
            type: 'oauth',
            client: { mode: 'cimd' },
            baseScopes: ['memory:read', 'memory:write'],
          },
        },
      },
    })
    expect(readFileSync(join(plugin, 'skills/kioku-memory/SKILL.md'), 'utf8'))
      .toBe(readFileSync(join(REPO_ROOT, 'integrations/claude/skills/kioku-memory/SKILL.md'), 'utf8'))
    expect(readFileSync(join(plugin, 'assets/icon.png')).subarray(1, 4).toString()).toBe('PNG')
    expect(f.output.join('\n')).toContain(`codex plugin marketplace add ${root}`)
  })

  it('writes to --out relative to the working directory', async () => {
    const cwd = scratch()
    const root = await chatgptPlugin(fake().session, { origin: 'https://kioku.example.com', out: 'mine', cwd })
    expect(root).toBe(join(cwd, 'mine'))
    expect(readJson(join(root, 'plugins/kioku/mcp.json')).mcpServers.kioku.url).toBe('https://kioku.example.com/mcp')
  })

  it('refuses an origin with a path', async () => {
    await expect(chatgptPlugin(fake().session, {
      origin: 'https://kioku.example.com/mcp',
      cwd: scratch(),
    }))
      .rejects
      .toThrow('https origin with no path')
  })
})
