import type { MemoryScope } from './scopes'
import { z } from 'zod'

export const CONSENT_PATH = '/oauth/consent'
export const RECOVER_PATH = '/api/recover'
export const SIGN_IN_ERROR_PATH = '/sign-in-error'

export type SignInErrorReason = 'return_to' | 'other_browser' | 'expired' | 'cancelled' | 'not_allowed' | 'failed'

export interface ConsentClient {
  id: string
  name: string
  domain: string | null
  redirectHost: string
  redirectIsLoopback: boolean
}

export interface ConsentRedirect {
  kind: 'redirect'
  redirectTo: string
}

export interface ConsentRequest {
  kind: 'consent'
  handle: string
  client: ConsentClient
  scopes: MemoryScope[]
  login: string | null
}

export type ConsentResponse = ConsentRequest | ConsentRedirect

export const consentDecisionBody = z.strictObject({
  handle: z.string().min(1).max(256),
  decision: z.enum(['approve', 'deny']),
  scopes: z.array(z.string().max(64)).max(16),
})

export const recoverBody = z.strictObject({
  token: z.string().max(1024),
})
