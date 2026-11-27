import type { McpServer } from '@modelcontextprotocol/server'
import type { Caller } from './access'
import { ResourceNotFoundError, ResourceTemplate } from '@modelcontextprotocol/server'
import { env } from 'cloudflare:workers'
import { renderNote } from '../markdown/note'
import { vaultStub } from '../vault/stub'
import { memoryUrl, signedIn } from './access'

const LISTED_NOTES = 100

export function registerNoteResources(server: McpServer, caller: Caller | undefined): void {
  server.registerResource('note', new ResourceTemplate('memory://{+path}', {
    list: async () => {
      const self = signedIn(caller)
      const page = await vaultStub(env).list(self.actor, { limit: LISTED_NOTES })
      return {
        resources: page.items.map(item => ({
          uri: memoryUrl(item.path),
          name: item.title,
          description: `${item.type} note, version ${item.version}`,
          annotations: { lastModified: item.updated_at },
        })),
      }
    },
  }), {
    title: 'Kioku note',
    description: 'One note as a Markdown file with YAML frontmatter. The list holds the 100 most recently updated active notes.',
    mimeType: 'text/markdown',
  }, async (uri, variables) => {
    const self = signedIn(caller)
    const path = decodeURIComponent(String(variables.path))
    const { notes } = await vaultStub(env).read(self.actor, {
      refs: [
        memoryUrl(path),
      ],
      include_links: false,
    })
    const note = notes[0]
    if (!note)
      throw new ResourceNotFoundError(uri.href)
    const { content_hash: _hash, links: _links, lines: _lines, ...mirror } = note
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/markdown',
          text: renderNote(mirror),
        },
      ],
    }
  })
}
