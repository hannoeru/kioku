/// <reference types="vite/client" />
import { Hono } from 'hono'

const SETUP_PATH = '/setup'

// Each Markdown file in docs/agents, bundled at build time. setup.md is served at /setup, setup-changelog.md at
// /setup/changelog, README.md at /setup/agents, and every other file at /setup/<file name without .md>, so an agent can read every page without access to the repository.
const pages = import.meta.glob<string>('../../../../docs/agents/*.md', { query: '?raw', import: 'default', eager: true })

function slugOf(file: string): string {
  const name = file.slice(file.lastIndexOf('/') + 1, -'.md'.length)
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

const files = Object.entries(pages).map(([file, text]) => ({
  slug: slugOf(file),
  text,
}))
const slugs = new Map(Object.keys(pages).map(file => [
  file.slice(file.lastIndexOf('/') + 1),
  slugOf(file),
]))

// A link to a sibling page (claude.md, README.md#anchor) points to its served path. Other links stay as they are.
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

export function setupRoutes(publicOrigin: string) {
  const setup = files.find(page => page.slug === '')?.text ?? ''
  const row = setup.match(/^\| (\d+\.\d+\.\d+) [^|]*\| (\d{4}-\d{2}-\d{2}) \|$/m)
  if (!row)
    throw new Error('docs/agents/setup.md has no version row "| <x.y.z> (changelog: ...) | <YYYY-MM-DD> |".')
  const values = { origin: publicOrigin, version: row[1]!, published_date: row[2]! }

  const app = new Hono()
  for (const { slug, text } of files) {
    const body = servedLinks(fill(text, values), publicOrigin)
    app.get(servedPath(slug), () => new Response(body, {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    }))
  }
  return app
}
