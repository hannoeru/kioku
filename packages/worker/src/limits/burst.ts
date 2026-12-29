import { CONSENT_PATH, RECOVER_PATH } from '../auth/contract'
import { tooManyRequests } from './response'

const burstRoutes = new Set([
  '/oauth/register',
  CONSENT_PATH,
  '/login',
  RECOVER_PATH,
  '/api/health',
])
const periodSeconds = 60

export async function burstLimit(request: Request, env: Env): Promise<Response | undefined> {
  const { pathname } = new URL(request.url)
  /** Cloudflare sets `cf-connecting-ip` on every request from the internet; only local and test requests lack it. https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip */
  const ip = request.headers.get('cf-connecting-ip')
  if (!burstRoutes.has(pathname) || !ip)
    return undefined
  const { success } = await env.BURST_LIMITER.limit({ key: `${pathname} ${ip}` })
  if (success)
    return undefined
  return tooManyRequests(pathname, periodSeconds, 'Too many requests from this address. Try again in a minute.')
}
