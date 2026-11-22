import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiError } from './contract'
import { TokenTooLargeError } from '../../tokens/store'

const statuses = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid_request: 400,
  conflict: 409,
  rate_limited: 429,
  internal: 500,
} as const satisfies Record<ApiError['error'], ContentfulStatusCode>

export class ApiFailure extends Error {
  constructor(readonly code: ApiError['error'], message: string) {
    super(message)
  }

  get status(): ContentfulStatusCode {
    return statuses[this.code]
  }
}

// Durable Object RPC keeps only the message of a thrown error, so the REST boundary classifies it here.
const vaultErrors: [RegExp, ApiError['error']][] = [
  [/^note \S+ does not exist/u, 'not_found'],
  [/ is in use by note /u, 'conflict'],
  [/^note \S+ (?:was superseded by note \S+, so it cannot be un-archived|is \w+, not archived)/u, 'conflict'],
  [/^(?:invalid input|invalid cursor|note body is|supersedes:|replace_section:|find_replace:)/u, 'invalid_request'],
]

export function toApiFailure(error: unknown): ApiFailure | undefined {
  if (error instanceof ApiFailure)
    return error
  if (error instanceof TokenTooLargeError)
    return new ApiFailure('invalid_request', error.message)
  const message = error instanceof Error
    ? error.message
    : ''
  const code = vaultErrors.find(([pattern]) => pattern.test(message))?.[1]
  return code && new ApiFailure(code, message)
}
