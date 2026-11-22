import type { ClientRegistrationCallbackResult } from '@cloudflare/workers-oauth-provider'
import type { MiddlewareHandler } from 'hono'
import type { AuthBindings } from '../auth/routes'
import { DurableObject } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { readSession } from '../auth/session'
import { tooManyRequests } from './response'

export const dailyCaps = {
  'registration': 20,
  'sign-in': 100,
} as const

export type DailyCounter = keyof typeof dailyCaps

interface DayCount {
  day: string
  count: number
}

export class DailyLimits extends DurableObject<Env> {
  take(counter: DailyCounter, day: string): boolean {
    const stored = this.ctx.storage.kv.get<DayCount>(counter)
    const count = stored?.day === day
      ? stored.count
      : 0
    if (count >= dailyCaps[counter])
      return false
    this.ctx.storage.kv.put<DayCount>(counter, { day, count: count + 1 })
    return true
  }
}

async function takeDaily(env: Env, counter: DailyCounter): Promise<number | undefined> {
  const now = new Date()
  const day = now.toISOString().slice(0, 10)
  if (await env.DAILY_LIMITS.getByName('global').take(counter, day))
    return undefined
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  return Math.ceil((nextDay - now.getTime()) / 1000)
}

export async function registrationCap(env: Env): Promise<ClientRegistrationCallbackResult | undefined> {
  if (await takeDaily(env, 'registration') === undefined)
    return undefined
  return {
    status: 429,
    code: 'temporarily_unavailable',
    description: `This server accepts ${dailyCaps.registration} new client registrations per UTC day. Try again after 00:00 UTC.`,
  }
}

export const signInCap: MiddlewareHandler<{ Bindings: AuthBindings }> = async (c, next) => {
  if (await readSession(c, parseSignInConfig(c.env)))
    return next()
  const retryAfter = await takeDaily(c.env, 'sign-in')
  if (retryAfter === undefined)
    return next()
  return tooManyRequests(c.req.path, retryAfter, `This server accepts ${dailyCaps['sign-in']} new sign-in attempts per UTC day. Try again after 00:00 UTC.`)
}
