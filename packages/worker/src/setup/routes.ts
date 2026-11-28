/// <reference types="vite/client" />
import { Hono } from 'hono'

const SETUP_PATH = '/setup'

const pages = import.meta.glob<string>('../../../../docs/agents/*.md', { query: '?raw', import: 'default', eager: true })

function slugOf(file: string): string {
  const name = file.slice(0, -'.md'.length)
  if (name === 'setup')
    return ''
  if (name === 'README')
    return 'agents'
  if (name === 'setup-changelog')
    return 'changelog'
  return name
}

function servedPath(slug: string): string {
  return slug === ''
    ? SETUP_PATH
    : `${SETUP_PATH}/${slug}`
}

const files = Object.entries(pages).map(([path, text]) => {
  const file = path.slice(path.lastIndexOf('/') + 1)
  return {
    file,
    slug: slugOf(file),
    text,
  }
})
const slugs = new Map(files.map(({ file, slug }) => [file, slug]))

function servedLinks(markdown: string, origin: string): string {
  return markdown.replaceAll(/\]\(([\w.-]+\.md)(#[^)]*)?\)/g, (link, file: string, anchor = '') => {
    const slug = slugs.get(file)
    return slug === undefined
      ? link
      : `](${origin}${servedPath(slug)}${anchor})`
  })
}

function fill(markdown: string, values: Record<string, string>): string {
  return markdown.replaceAll(/\{\{(\w+)\}\}/g, (placeholder, name: string) => values[name] ?? placeholder)
}

function llmsIndex(origin: string): string {
  return `# Kioku

> Kioku is a self-hosted memory server for AI agents. One owner keeps notes (facts, decisions, preferences and more) that every connected agent can search, read and save over MCP.

## Setup

- [Setup guide](${origin}/setup): read it and set up Kioku for the user.
- [Agent pages](${origin}/setup/agents): how to connect each AI app and agent.

## MCP server

The server is \`${origin}/mcp\` (Streamable HTTP, OAuth sign-in with GitHub). Its tools:

- \`memory_context\`: load pinned, recent and topic notes at the start of a session.
- \`memory_search\`: find notes by keywords and by meaning.
- \`memory_read\`: read full notes by ID, path, URL or glob.
- \`memory_list\`: browse notes by path, type, status or time.
- \`memory_write\`: save a new note.
- \`memory_edit\`: change part of a note.
- \`memory_forget\`: archive or delete notes when the user asks.
- \`memory_status\`: show the connection, its scopes and the note counts.
`
}

export function setupRoutes(publicOrigin: string) {
  const setup = files.find(page => page.slug === '')?.text ?? ''
  const row = setup.match(/^\| (\d+\.\d+\.\d+) [^|]*\| (\d{4}-\d{2}-\d{2}) \|$/m)
  if (!row)
    throw new Error('docs/agents/setup.md has no version row "| <x.y.z> (changelog: ...) | <YYYY-MM-DD> |".')
  const values = {
    origin: publicOrigin,
    mcp_url_encoded: encodeURIComponent(`${publicOrigin}/mcp`),
    version: row[1]!,
    published_date: row[2]!,
  }

  const app = new Hono()
  const markdown = {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Cache-Control': 'public, max-age=300',
  }
  const llms = llmsIndex(publicOrigin)
  app.get('/llms.txt', () => new Response(llms, { headers: markdown }))
  for (const { slug, text } of files) {
    const body = servedLinks(fill(text, values), publicOrigin)
    app.get(servedPath(slug), () => new Response(body, { headers: markdown }))
  }
  return app
}
