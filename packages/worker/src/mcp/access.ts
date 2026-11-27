import type { AuthInfo } from '@modelcontextprotocol/server'
import type { AuthProps } from '../auth/props'
import type { MemoryScope } from '../auth/scopes'
import type { Actor } from '../vault/model'
import { hasScopes } from '../auth/scopes'

export interface Caller {
  actor: Actor
  login: string
  scopes: string[]
}

export function callerFrom(authInfo: AuthInfo | undefined, props: AuthProps | undefined): Caller | undefined {
  if (!authInfo || !props)
    return undefined
  return {
    actor: {
      clientId: authInfo.clientId,
      clientName: props.clientName ?? authInfo.clientId,
      ...(props.clientDomain !== undefined && { clientDomain: props.clientDomain }),
      githubId: props.githubId,
      ...(props.tokenId !== undefined && { tokenId: props.tokenId }),
    },
    login: props.login,
    scopes: authInfo.scopes,
  }
}

export function signedIn(caller: Caller | undefined): Caller {
  if (!caller)
    throw new Error('This request has no signed-in user')
  return caller
}

export function requireScope(caller: Caller, scope: MemoryScope, action: string): void {
  if (!hasScopes(caller.scopes, [scope]))
    throw new Error(`Refused: ${action} needs the ${scope} scope, and this connection has only ${caller.scopes.join(' ') || 'no scopes'}. Ask the user to reconnect Kioku with ${scope}, or to use a personal access token that has it.`)
}

const MEMORY_URL = 'memory://'

export function memoryUrl(path: string): string {
  return `${MEMORY_URL}${path}`
}
