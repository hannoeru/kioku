import type { AuthInfo } from '@modelcontextprotocol/server'
import type { AuthProps } from '../auth/props'
import type { MemoryScope } from '../auth/scopes'
import type { Actor } from '../vault/model'
import { hasScopes } from '../auth/scopes'

export interface Caller {
  actor: Actor
  login: string
  scopes: string[]
  vaults: string[]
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
    vaults: props.vaults,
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

export function vaultFor(caller: Caller, vault: string | undefined): string {
  const name = vault ?? caller.vaults[0]
  if (name === undefined || !caller.vaults.includes(name))
    throw new Error(`Refused: vault ${JSON.stringify(name ?? '')} is not available to this connection. Available vaults: ${caller.vaults.join(', ') || 'none'}.`)
  return name
}

export const ALL_VAULTS = '*'

export function vaultsFor(caller: Caller, vault: string | undefined, vaults: readonly string[] | typeof ALL_VAULTS | undefined): string[] {
  if (vault !== undefined && vaults !== undefined)
    throw new Error('Refused: pass vault or vaults, not both.')
  if (vaults === ALL_VAULTS)
    return caller.vaults
  if (vaults === undefined) {
    return [
      vaultFor(caller, vault),
    ]
  }
  return [
    ...new Set(vaults),
  ].map(name => vaultFor(caller, name))
}

const MEMORY_URL = 'memory://'

export function memoryUrl(vault: string, path: string): string {
  return `${MEMORY_URL}${vault}/${path}`
}

export function urlVault(ref: string): string | undefined {
  if (!ref.startsWith(MEMORY_URL))
    return undefined
  const rest = ref.slice(MEMORY_URL.length)
  const slash = rest.indexOf('/')
  return slash < 0
    ? rest
    : rest.slice(0, slash)
}
