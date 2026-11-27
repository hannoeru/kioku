import type { Caller } from './access'
import { McpServer } from '@modelcontextprotocol/server'
import { env } from 'cloudflare:workers'
import { z } from 'zod'
import { noteStatuses } from '../markdown/note'
import { vaultStub } from '../vault/stub'
import { signedIn } from './access'
import { ownerDescription } from './instructions'
import { registerNoteResources } from './resources'
import { registerMemoryTools } from './tools'

const statusOutput = z.object({
  githubId: z.number().int(),
  login: z.string(),
  scopes: z.array(z.string()),
  clientId: z.string(),
  clientName: z.string(),
  clientDomain: z.string().optional(),
  notes: z.object(Object.fromEntries(noteStatuses.map(status => [
    status,
    z.int(),
  ])) as Record<typeof noteStatuses[number], z.ZodInt>),
  waiting_for_vectors: z.int().describe('Notes whose chunk vectors are not current yet; semantic search cannot find them until the Queue embeds them.'),
  collections: z.array(z.object({
    name: z.string(),
    description: z.string(),
    files: z.int(),
  })).describe('Folders of Markdown files that the owner keeps outside Kioku. Their notes have paths "<name>/..." and are read-only.'),
})

// instructions is set only for a request that returns them (initialize, server/discover), because building them costs one vault call.
export function createKiokuServer(caller: Caller | undefined, instructions: string | undefined): McpServer {
  const server = new McpServer({ name: 'kioku', version: '0.1.0' }, instructions === undefined
    ? {}
    : { instructions })

  server.registerTool(
    'memory_status',
    {
      title: 'Memory status',
      description: 'Return the signed-in Kioku user, the scopes of this connection, the note counts by status, the notes still waiting for vectors and the collections. Call it when you need to know why a new note is not in semantic search yet.',
      outputSchema: statusOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const self = signedIn(caller)
      const output = {
        githubId: self.actor.githubId,
        login: self.login,
        scopes: self.scopes,
        clientId: self.actor.clientId,
        clientName: self.actor.clientName,
        ...(self.actor.clientDomain !== undefined && { clientDomain: self.actor.clientDomain }),
        ...await vaultStub(env).status(),
      }
      const client = output.clientDomain === undefined
        ? JSON.stringify(output.clientName)
        : `${JSON.stringify(output.clientName)} (verified domain ${output.clientDomain})`
      const lines = [
        `Signed in as ${output.login} (GitHub ID ${output.githubId}). Scopes: ${output.scopes.join(' ')}. Client: ${client}.`,
        `Notes: ${noteStatuses.map(status => `${output.notes[status]} ${status}`).join(', ')}. Waiting for vectors: ${output.waiting_for_vectors}.`,
        ...output.collections.map(collection => [
          `- Collection ${collection.name} (${collection.files} files, paths ${collection.name}/...). Read-only; the owner changes the files and runs kioku collection sync.`,
          ...ownerDescription(collection.description),
        ].join(' ')),
      ]
      return {
        content: [
          {
            type: 'text',
            text: lines.join('\n'),
          },
        ],
        structuredContent: output,
      }
    },
  )
  registerMemoryTools(server, caller)
  registerNoteResources(server, caller)

  return server
}
