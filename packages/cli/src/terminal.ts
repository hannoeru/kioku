import type { Interface } from 'node:readline'
import type { Deps, Io, Run } from './session.ts'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { createInterface } from 'node:readline'

export const run: Run = (command, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: {
      ...process.env,
      ...options.env,
    },
    stdio: options.interactive
      ? 'inherit'
      : ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => stdout += chunk)
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => stderr += chunk)
  child.on('error', reject)
  child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }))
})

let lines: { reader: Interface, next: AsyncIterator<string> } | undefined

export function closeTerminal(): void {
  lines?.reader.close()
  lines = undefined
}

async function question(prompt: string): Promise<string> {
  if (!lines) {
    const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
    lines = {
      reader,
      next: reader[Symbol.asyncIterator](),
    }
  }
  process.stdout.write(prompt)
  const line = await lines.next.next()
  if (line.done)
    throw new Error(`The input ended before an answer to "${prompt.trim()}".`)
  return line.value.trim()
}

function hidden(prompt: string): Promise<string> {
  const { stdin, stdout } = process
  if (!stdin.isTTY)
    return Promise.reject(new Error('A hidden prompt needs a terminal.'))
  closeTerminal()
  stdout.write(prompt)
  stdin.setRawMode(true)
  stdin.setEncoding('utf8')
  stdin.resume()
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = () => {
      stdin.off('data', onData)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write('\n')
    }
    function onData(chunk: string) {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          finish()
          resolve(value)
          return
        }
        if (char === '\u0003') {
          finish()
          reject(new Error('Cancelled.'))
          return
        }
        value = char === '\u007F' || char === '\b'
          ? value.slice(0, -1)
          : value + char
      }
    }
    stdin.on('data', onData)
  })
}

export function terminalIo(yes: boolean): Io {
  return {
    info: message => process.stdout.write(`${message}\n`),
    warn: message => process.stderr.write(`${message}\n`),
    async ask(prompt, fallback) {
      if (yes) {
        if (fallback === undefined)
          throw new Error(`--yes has no default for "${prompt}". Run without --yes, or pass the value as a flag.`)
        process.stdout.write(`${prompt}: ${fallback} (--yes)\n`)
        return fallback
      }
      for (;;) {
        const answer = await question(fallback === undefined
          ? `${prompt}: `
          : `${prompt} [${fallback}]: `)
        if (answer || fallback !== undefined)
          return answer || fallback!
      }
    },
    async confirm(prompt, fallback) {
      if (yes)
        return fallback
      const answer = (await question(`${prompt} ${fallback ? '[Y/n]' : '[y/N]'} `)).toLowerCase()
      return answer
        ? answer.startsWith('y')
        : fallback
    },
    async secret(prompt) {
      if (yes)
        throw new Error(`--yes cannot answer "${prompt}".`)
      return hidden(`${prompt}: `)
    },
  }
}

export function terminalDeps(yes: boolean): Deps {
  return {
    run,
    fetch: globalThis.fetch,
    io: terminalIo(yes),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  }
}
