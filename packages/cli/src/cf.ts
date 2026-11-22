import type { RunOptions, Session } from './session.ts'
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

export function isApiError(error: unknown, code: number): boolean {
  return error instanceof CommandError && error.result.stderr.includes(`[${code}]`)
}
