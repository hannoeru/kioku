import type { McpRequestContext } from '@modelcontextprotocol/server'
import type { AuthProps } from '../auth/props'
import { McpServer } from '@modelcontextprotocol/server'
import { getMcpAuthContext } from 'agents/mcp/server'
import { env } from 'cloudflare:workers'
import { z } from 'zod'
import { noteStatuses } from '../markdown/note'
import { callerFrom, signedIn } from './access'
import { ownerDescription } from './instructions'
import { registerNoteResources } from './resources'
import { vaultOverviews } from './status'
import { registerMemoryTools } from './tools'

const statusOutput = z.object({
  githubId: z.number().int(),
  login: z.string(),
  scopes: z.array(z.string()),
  clientId: z.string(),
  clientName: z.string(),
  clientDomain: z.string().optional(),
  vaults: z.array(z.object({
    name: z.string(),
    description: z.string(),
    notes: z.object(Object.fromEntries(noteStatuses.map(status => [
      status,
      z.int(),
    ])) as Record<typeof noteStatuses[number], z.ZodInt>),
    waiting_for_vectors: z.int().describe('Notes whose chunk vectors are not current yet; semantic search cannot find them until the Queue embeds them.'),
    sync: z.string().nullable().describe('The Git repository "<owner>/<repo>@<branch>" that this vault imports from, or null. Notes from Git are read-only.'),
    collections: z.array(z.object({
      name: z.string(),
      description: z.string(),
      files: z.int(),
    })).describe('The collections of this vault: folders of Markdown files that the owner keeps outside Kioku. Their notes have paths "<name>/..." and are read-only.'),
  })).describe('The vaults of this connection; the first one is the default.'),
})

// instructions is set only for a request that returns them (initialize, server/discover), because building them costs one
// vault call for each vault of the connection.
export function createKiokuServer({ authInfo }: McpRequestContext, instructions: string | undefined): McpServer {
  const server = new McpServer({ name: 'kioku', version: '0.1.0' }, instructions === undefined
    ? {}
    : { instructions })
  const props = getMcpAuthContext()?.props as AuthProps | undefined
  const caller = callerFrom(authInfo, props)

  server.registerTool(
    'memory_status',
    {
      title: 'Memory status',
      description: 'Return the signed-in Kioku user, the scopes of this connection, and for each of its vaults the description, the note counts by status, the notes still waiting for vectors, the Git sync repository and the collections. Call it when you need to know which vault to use or why a new note is not in semantic search yet.',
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
        vaults: await vaultOverviews(env, self.vaults),
      }
      const client = output.clientDomain === undefined
        ? JSON.stringify(output.clientName)
        : `${JSON.stringify(output.clientName)} (verified domain ${output.clientDomain})`
      const lines = [
        `Signed in as ${output.login} (GitHub ID ${output.githubId}). Scopes: ${output.scopes.join(' ')}. Client: ${client}.`,
        ...output.vaults.map(vault => [
          [
            `- ${vault.name}.`,
            ...ownerDescription(vault.description),
          ].join(' '),
          `  Notes: ${noteStatuses.map(status => `${vault.notes[status]} ${status}`).join(', ')}. Waiting for vectors: ${vault.waiting_for_vectors}.`,
          ...(vault.sync === null
            ? []
            : [`  Git sync from ${vault.sync}: notes from Git are read-only; change them in the repository.`]),
          ...vault.collections.map(collection => [
            `  Collection ${collection.name} (${collection.files} files, paths ${collection.name}/...). Read-only; the owner changes the files and runs kioku collection sync.`,
            ...ownerDescription(collection.description),
          ].join(' ')),
        ].join('\n')),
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
