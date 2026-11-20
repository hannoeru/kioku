import type { SignInConfig } from './config'
import { z } from 'zod'

export interface GithubIdentity {
  githubId: number
  login: string
}

const authorizeUrl = 'https://github.com/login/oauth/authorize'
const tokenUrl = 'https://github.com/login/oauth/access_token'
const userUrl = 'https://api.github.com/user'

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
})
const userSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
})

export function githubAuthorizeUrl(config: SignInConfig, redirectUri: string, state: string, codeChallenge: string): string {
  const url = new URL(authorizeUrl)
  url.search = new URLSearchParams({
    client_id: config.githubClientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    allow_signup: 'false',
  }).toString()
  return url.toString()
}

export async function fetchGithubIdentity(config: SignInConfig, redirectUri: string, code: string, codeVerifier: string): Promise<GithubIdentity> {
  const tokenResponse = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: config.githubClientId,
      client_secret: config.githubClientSecret,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  })
  if (!tokenResponse.ok)
    throw new Error(`GitHub token exchange failed with status ${tokenResponse.status}`)
  const token = tokenResponseSchema.safeParse(await tokenResponse.json())
  if (!token.success)
    throw new Error('GitHub token exchange returned no access token')

  const userResponse = await fetch(userUrl, {
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token.data.access_token}`,
      'User-Agent': 'kioku',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  })
  if (!userResponse.ok)
    throw new Error(`GitHub user lookup failed with status ${userResponse.status}`)
  const user = userSchema.parse(await userResponse.json())
  return { githubId: user.id, login: user.login }
}

export async function createPkcePair(): Promise<{ verifier: string, challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return {
    verifier,
    challenge: base64url(new Uint8Array(digest)),
  }
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
