import { describe, expect, it } from 'vite-plus/test'
import changelogSource from '../../../docs/agents/setup-changelog.md?raw'
import setupSource from '../../../docs/agents/setup.md?raw'
import config from '../cloudflare.config.ts?raw'
import { call, origin, patConnection, resource } from './fixtures/mcp'

describe('the setup prompt', () => {
  it('serves docs/agents/setup.md as Markdown without a sign-in, with the origin and the version from its table filled in', async () => {
    const response = await call(`${origin}/setup`)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300')
    const body = await response.text()
    expect(body).not.toContain('{{')
    expect(body).toContain(`Read ${origin}/setup and set up Kioku for me.`)
    expect(body).toContain(`Kioku's MCP server is \`${origin}/mcp\``)
    expect(body).toContain(`| 0.2.0 (changelog: \`${origin}/setup/changelog\`) | 2026-11-29 |`)
    expect(body).toContain('Setup v0.2.0, 2026-11-29.')
    expect(body).toContain('- [version] 0.2.0, published 2026-11-29')
    expect(body).toContain(`https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl=${encodeURIComponent(`${origin}/mcp`)}`)
    expect(body).toBe(setupSource
      .replaceAll('{{origin}}', origin)
      .replaceAll('{{mcp_url_encoded}}', encodeURIComponent(`${origin}/mcp`))
      .replaceAll('{{version}}', '0.2.0')
      .replaceAll('{{published_date}}', '2026-11-29'))
  })

  it('serves the changelog with the origin filled in', async () => {
    const response = await call(`${origin}/setup/changelog`)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    const body = await response.text()
    expect(body).not.toContain('{{')
    expect(body).toContain(`[latest setup prompt](${origin}/setup)`)
    expect(body).toBe(changelogSource.replaceAll('{{origin}}', origin))
  })

  it('serves every page of docs/agents, with links between them pointing to their served paths', async () => {
    const pages = import.meta.glob<string>('../../../docs/agents/*.md', { query: '?raw', import: 'default', eager: true })
    const names = Object.keys(pages).map(file => file.slice(file.lastIndexOf('/') + 1, -'.md'.length))
    expect(names).toContain('claude')
    const paths = names.map(name => name === 'setup'
      ? '/setup'
      : name === 'README'
        ? '/setup/agents'
        : name === 'setup-changelog'
          ? '/setup/changelog'
          : `/setup/${name}`)
    for (const path of paths) {
      const response = await call(`${origin}${path}`)
      expect(response.status, path).toBe(200)
      const body = await response.text()
      expect(body, path).not.toContain('{{')
      expect(body, path).not.toContain('github.com/hannoeru/kioku/blob')
      expect(body, path).not.toMatch(/\]\((?!https?:)[\w.-]+\.md[)#]/)
    }
    const setup = await (await call(`${origin}/setup`)).text()
    expect(setup).toContain(`${origin}/setup/claude`)
    const claude = await (await call(`${origin}/setup/claude`)).text()
    expect(claude).toContain(`https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl=${encodeURIComponent(`${origin}/mcp`)}`)
    expect(claude).toContain(`https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl=${encodeURIComponent(`${origin}/mcp`)}`)
    const index = await (await call(`${origin}/setup/agents`)).text()
    expect(index).toContain(`](${origin}/setup/chatgpt)`)
    expect((await call(`${origin}/setup/missing`)).status).toBe(404)
  })

  it('serves /llms.txt as a short Markdown index with the origin, the setup pages and every MCP tool', async () => {
    expect(config).toMatch(/runWorkerFirst: \[[^\]]*'\/llms\.txt'/)
    const response = await call(`${origin}/llms.txt`)

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/markdown; charset=utf-8')
    const body = await response.text()
    expect(body).toMatch(/^# Kioku\n\n> /)
    expect(body).not.toContain('{{')
    expect(body).toContain(`](${origin}/setup)`)
    expect(body).toContain(`](${origin}/setup/agents)`)
    expect(body).toContain(`\`${origin}/mcp\``)

    const { token } = await patConnection(['memory:read', 'memory:write', 'memory:admin'])
    const listed = await call(resource, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Host': new URL(origin).host,
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    })
    const text = await listed.text()
    const json = listed.headers.get('Content-Type')?.includes('text/event-stream')
      ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).at(-1)!
      : text
    const tools = (JSON.parse(json) as { result: { tools: { name: string }[] } }).result.tools.map(tool => tool.name)
    expect(tools).toHaveLength(8)
    expect([
      ...body.matchAll(/^- `(memory_\w+)`/gm),
    ].map(match => match[1]).sort()).toEqual(tools.sort())
  })
})
