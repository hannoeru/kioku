export interface RunOptions {
  cwd?: string
  env?: Record<string, string>
  interactive?: boolean
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export type Run = (command: string, args: string[], options?: RunOptions) => Promise<RunResult>

export interface Io {
  info: (message: string) => void
  warn: (message: string) => void
  ask: (question: string, fallback?: string) => Promise<string>
  confirm: (question: string, fallback: boolean) => Promise<boolean>
  secret: (question: string) => Promise<string>
}

export interface Deps {
  run: Run
  fetch: typeof fetch
  io: Io
  sleep: (ms: number) => Promise<void>
}

export class Masker {
  readonly #values = new Set<string>()

  add(value: string): string {
    if (value)
      this.#values.add(value)
    return value
  }

  apply(text: string): string {
    let result = text
    for (const value of this.#values)
      result = result.replaceAll(value, '***')
    return result
  }
}

export interface Session extends Deps {
  dryRun: boolean
  masker: Masker
  say: (message: string) => void
  warn: (message: string) => void
}

export function createSession(deps: Deps, dryRun: boolean): Session {
  const masker = new Masker()
  return {
    ...deps,
    dryRun,
    masker,
    say: message => deps.io.info(masker.apply(message)),
    warn: message => deps.io.warn(masker.apply(message)),
  }
}

export class CommandError extends Error {
  readonly result: RunResult

  constructor(command: string, result: RunResult) {
    super(`${command} failed with exit code ${result.code}.${result.stderr.trim()
      ? `\n${result.stderr.trim()}`
      : ''}`)
    this.result = result
  }
}

export function formatCommand(command: string, args: string[]): string {
  return [
    command,
    ...args.map(arg => /^[\w@%+=:,./-]+$/.test(arg)
      ? arg
      : `'${arg.replaceAll('\'', `'\\''`)}'`),
  ].join(' ')
}
