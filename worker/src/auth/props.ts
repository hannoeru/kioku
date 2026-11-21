import type { GithubIdentity } from './github'

export interface AuthProps extends GithubIdentity {
  scopes: string[]
  vaults: string[]
  tokenId?: string
  clientName?: string
  clientDomain?: string
}

export type GrantMetadata = Pick<AuthProps, 'clientName' | 'clientDomain'>

const CLIENT_NAME_MAX_LENGTH = 80

export function normalizeClientName(name: string): string | undefined {
  const words = name.replace(/\p{Cf}/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()
  const capped = [...words].slice(0, CLIENT_NAME_MAX_LENGTH).join('').trim()
  return capped || undefined
}

export const defaultVaults = ['personal']

export function subjectFor(identity: GithubIdentity): string {
  return `github:${identity.githubId}`
}

// workers-oauth-provider forbids ':' in grant user IDs, so the subject is percent-encoded.
export function grantUserIdFor(identity: GithubIdentity): string {
  return encodeURIComponent(subjectFor(identity))
}
