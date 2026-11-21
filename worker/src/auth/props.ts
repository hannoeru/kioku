import type { GithubIdentity } from './github'

export interface AuthProps extends GithubIdentity {
  scopes: string[]
  vaults: string[]
  tokenId?: string
}

export const defaultVaults = ['personal']

export function subjectFor(identity: GithubIdentity): string {
  return `github:${identity.githubId}`
}

// workers-oauth-provider forbids ':' in grant user IDs, so the subject is percent-encoded.
export function grantUserIdFor(identity: GithubIdentity): string {
  return encodeURIComponent(subjectFor(identity))
}
