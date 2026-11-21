import type { McpRequestContext } from '@modelcontextprotocol/server'
import type { AuthProps } from '../auth/props'
import { McpServer } from '@modelcontextprotocol/server'
import { getMcpAuthContext } from 'agents/mcp/server'
import { z } from 'zod'
import { callerFrom } from './access'
import { serverInstructions } from './instructions'
import { registerNoteResources } from './resources'
import { registerMemoryTools } from './tools'

const whoamiOutput = z.object({
  githubId: z.number().int(),
  login: z.string(),
  scopes: z.array(z.string()),
  vaults: z.array(z.string()),
  clientId: z.string(),
})

export function createKiokuServer({ authInfo }: McpRequestContext): McpServer {
  const server = new McpServer({ name: 'kioku', version: '0.1.0' }, { instructions: serverInstructions })
  const props = getMcpAuthContext()?.props as AuthProps | undefined
  const caller = callerFrom(authInfo, props)

  server.registerTool(
    'whoami',
    {
      title: 'Who am I',
      description: 'Return the signed-in Kioku user, the scopes of this connection and the vaults it can use.',
      outputSchema: whoamiOutput,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (!props || !authInfo)
        throw new Error('This request has no signed-in user')
      const output = {
        githubId: props.githubId,
        login: props.login,
        scopes: authInfo.scopes,
        vaults: props.vaults,
        clientId: authInfo.clientId,
      }
      return {
        content: [
          { type: 'text', text: `Signed in as ${output.login} (GitHub ID ${output.githubId}). Scopes: ${output.scopes.join(' ')}. Vaults: ${output.vaults.join(', ')}.` },
        ],
        structuredContent: output,
      }
    },
  )
  registerMemoryTools(server, caller)
  registerNoteResources(server, caller)

  return server
}
