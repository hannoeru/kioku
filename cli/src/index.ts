#!/usr/bin/env node
import type { Session } from './session.ts'
import process from 'node:process'
import { defineCommand, runMain } from 'citty'
import { exportVault } from './export.ts'
import { init } from './init.ts'
import { createSession } from './session.ts'
import { closeTerminal, terminalDeps } from './terminal.ts'

async function guarded(session: Session, task: () => Promise<unknown>): Promise<void> {
  try {
    await task()
  }
  catch (error) {
    process.stderr.write(`\n${session.masker.apply((error as Error).message)}\n`)
    process.exitCode = 1
  }
  finally {
    closeTerminal()
  }
}

const initCommand = defineCommand({
  meta: { name: 'init', description: 'Set up and deploy Kioku to your Cloudflare account.' },
  args: {
    'dry-run': { type: 'boolean', description: 'Print every command and request, with secrets masked, and change nothing.' },
    'yes': { type: 'boolean', description: 'Use the defaults and do not ask questions.' },
    'rotate-github': { type: 'boolean', description: 'Create a new GitHub App even when the Worker has GitHub secrets.' },
    'builds': { type: 'boolean', description: 'Also connect Workers Builds, so each push to the default branch deploys.' },
    'account': { type: 'string', description: 'Cloudflare account ID (default: ask when cf can reach several).' },
    'origin': { type: 'string', description: 'Public origin, for example https://kioku.example.com (default: the workers.dev URL).' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(args.yes === true), args['dry-run'] === true)
    await guarded(session, () => init(session, {
      cwd: process.cwd(),
      yes: args.yes === true,
      rotateGithub: args['rotate-github'] === true,
      builds: args.builds === true,
      account: args.account,
      origin: args.origin,
    }))
  },
})

const exportCommand = defineCommand({
  meta: { name: 'export', description: 'Download a vault as a zip of Markdown notes. Reads the token from KIOKU_TOKEN.' },
  args: {
    origin: { type: 'string', required: true, description: 'Public origin of Kioku, for example https://kioku.example.com.' },
    vault: { type: 'string', description: 'Vault to export (default: the first vault of the token).' },
    out: { type: 'string', description: 'File to write (default: the file name that the server sends).' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(false), false)
    await guarded(session, () => exportVault(session, {
      origin: args.origin,
      token: process.env.KIOKU_TOKEN,
      vault: args.vault,
      out: args.out,
      cwd: process.env.INIT_CWD ?? process.cwd(),
    }))
  },
})

await runMain(defineCommand({
  meta: { name: 'kioku', description: 'Set up, deploy and export a self-hosted Kioku memory server.' },
  subCommands: { init: initCommand, export: exportCommand },
}))
