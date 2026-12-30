import type { RunOptions, Session } from './session.ts'
import { z } from 'zod'
import { CommandError, formatCommand } from './session.ts'

export interface CfCallOptions {
  env?: Record<string, string>
  interactive?: boolean
}

export interface Cf {
  read: <T>(args: string[], options?: CfCallOptions) => Promise<T>
  change: (args: string[], options?: CfCallOptions) => Promise<string>
}

export interface CfTarget {
  bin: string
  cwd: string
  accountId?: string
}

export function createCf(session: Session, target: CfTarget): Cf {
  async function call(args: string[], options: CfCallOptions = {}) {
    session.say(`$ ${formatCommand('cf', args)}`)
    const env = {
      ...(target.accountId
        ? { CLOUDFLARE_ACCOUNT_ID: target.accountId }
        : {}),
      ...options.env,
    }
    const runOptions: RunOptions = { cwd: target.cwd, env, interactive: options.interactive }
    const result = await session.run(target.bin, args, runOptions)
    if (result.code !== 0)
      throw new CommandError(formatCommand('cf', args), result)
    return result.stdout
  }
  return {
    async read<T>(args: string[], options?: CfCallOptions) {
      return JSON.parse(await call(args, options)) as T
    },
    async change(args, options) {
      return call(session.dryRun
        ? [...args, '--dry-run']
        : args, options)
    },
  }
}

const errorRecord = z.object({
  error: z.object({
    errors: z.array(z.object({
      code: z.number().optional(),
    })).default([]),
  }),
})

function apiErrorCodes(stderr: string): (number | undefined)[] {
  const lastLine = stderr.trim().split('\n').at(-1)!
  try {
    return errorRecord.parse(JSON.parse(lastLine)).error.errors.map(error => error.code)
  }
  catch {
    return []
  }
}

export function isApiError(error: unknown, code: number): boolean {
  return error instanceof CommandError && apiErrorCodes(error.result.stderr).includes(code)
}
