#!/usr/bin/env node
import type { CommandDef } from 'citty'
import type { AgentDeps } from './memory.ts'
import type { Session } from './session.ts'
import { resolve } from 'node:path'
import process from 'node:process'
import { defineCommand, runMain } from 'citty'
import { collectionCommand } from './collections.ts'
import { exportVault } from './export.ts'
import { importNotes } from './import.ts'
import { init } from './init.ts'
import { getCommand, originArg, searchCommand, statusCommand } from './memory.ts'
import { chatgptPlugin } from './plugin.ts'
import { createSession } from './session.ts'
import { syncInit } from './sync.ts'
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

function guard<T extends CommandDef<any>>(session: Session, command: T): T {
  return {
    ...command,
    ...(command.run && {
      run: (context: unknown) => guarded(session, () => command.run!(context as never)),
    }),
    ...(command.subCommands && {
      subCommands: Object.fromEntries(Object.entries(command.subCommands).map(([name, sub]) => [
        name,
        guard(session, sub as T),
      ])),
    }),
  }
}

const agent: AgentDeps = {
  session: createSession(terminalDeps(false), false),
  env: process.env,
  cwd: process.env.INIT_CWD ?? process.cwd(),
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
    origin: originArg,
    vault: { type: 'string', description: 'Vault to export (default: the first vault of the token).' },
    out: { type: 'string', description: 'File to write (default: the file name that the server sends).' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(false), false)
    await guarded(session, () => exportVault(session, {
      origin: args.origin ?? process.env.KIOKU_ORIGIN,
      token: process.env.KIOKU_TOKEN,
      vault: args.vault,
      out: args.out,
      cwd: process.env.INIT_CWD ?? process.cwd(),
    }))
  },
})

const importCommand = defineCommand({
  meta: { name: 'import', description: 'Import a folder or zip of Markdown notes (Kioku export, basic-memory or Obsidian). Reads the token from KIOKU_TOKEN.' },
  args: {
    'source': { type: 'positional', required: true, description: 'Folder or zip file to import.' },
    'origin': { ...originArg, description: `${originArg.description} Not needed with --dry-run.` },
    'vault': { type: 'string', description: 'Vault to import into (default: the first vault of the token).' },
    'on-duplicate': {
      type: 'enum',
      options: ['return', 'create'],
      default: 'return',
      description: '"return": skip a note when a similar note exists. "create": import it anyway.',
    },
    'dry-run': { type: 'boolean', description: 'Read the files and show what would be sent, and send nothing.' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(false), args['dry-run'] === true)
    await guarded(session, () => importNotes(session, {
      origin: args.origin ?? process.env.KIOKU_ORIGIN,
      token: process.env.KIOKU_TOKEN,
      source: args.source,
      vault: args.vault,
      onDuplicate: args['on-duplicate'] === 'create'
        ? 'create'
        : 'return',
      dryRun: args['dry-run'] === true,
      cwd: process.env.INIT_CWD ?? process.cwd(),
    }))
  },
})

const syncInitCommand = defineCommand({
  meta: { name: 'init', description: 'Connect a vault to a private GitHub repository for Git sync: each push updates the vault. Reads the token from KIOKU_TOKEN.' },
  args: {
    'vault': { type: 'string', required: true, description: 'Vault to sync, for example personal.' },
    'repo': { type: 'string', required: true, description: 'Private GitHub repository, as <owner>/<name>. kioku sync init creates it when it does not exist (it asks first).' },
    'branch': { type: 'string', default: 'main', description: 'Branch to sync.' },
    'origin': { type: 'string', description: 'Public origin of Kioku (default: ask, with the workers.dev URL as the default answer).' },
    'account': { type: 'string', description: 'Cloudflare account ID (default: ask when cf can reach several).' },
    'private-key-file': { type: 'string', description: 'Private key (.pem) of the sign-in GitHub App. Needed only when the Worker has no GITHUB_SYNC_* App secrets (a Kioku set up before sign-in and sync used one App).' },
    'dry-run': { type: 'boolean', description: 'Print every command and request, with secrets masked, and change nothing.' },
    'yes': { type: 'boolean', description: 'Use the defaults and do not ask questions.' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(args.yes === true), args['dry-run'] === true)
    await guarded(session, () => syncInit(session, {
      cwd: process.cwd(),
      vault: args.vault,
      repo: args.repo,
      branch: args.branch,
      yes: args.yes === true,
      token: process.env.KIOKU_TOKEN,
      origin: args.origin,
      account: args.account,
      privateKeyFile: args['private-key-file'] && resolve(process.env.INIT_CWD ?? process.cwd(), args['private-key-file']),
    }))
  },
})

const syncCommand = defineCommand({
  meta: { name: 'sync', description: 'Set up Git sync from a GitHub repository to a vault.' },
  subCommands: { init: syncInitCommand },
})

const chatgptPluginCommand = defineCommand({
  meta: { name: 'chatgpt', description: 'Write a ChatGPT and Codex plugin for your Kioku, as a local plugin marketplace.' },
  args: {
    origin: { type: 'string', required: true, description: 'Public origin of Kioku, for example https://kioku.example.com.' },
    out: { type: 'string', description: 'Folder to write (default: kioku-chatgpt-plugin).' },
  },
  async run({ args }) {
    const session = createSession(terminalDeps(false), false)
    await guarded(session, () => chatgptPlugin(session, {
      origin: args.origin,
      out: args.out,
      cwd: process.env.INIT_CWD ?? process.cwd(),
    }))
  },
})

const pluginCommand = defineCommand({
  meta: { name: 'plugin', description: 'Write plugins that connect other AI tools to your Kioku.' },
  subCommands: { chatgpt: chatgptPluginCommand },
})

await runMain(defineCommand({
  meta: { name: 'kioku', description: 'Set up, deploy, search, read, export, import and sync a self-hosted Kioku memory server.' },
  subCommands: {
    init: initCommand,
    search: guard(agent.session, searchCommand(agent)),
    get: guard(agent.session, getCommand(agent)),
    status: guard(agent.session, statusCommand(agent)),
    collection: guard(agent.session, collectionCommand(agent)),
    export: exportCommand,
    import: importCommand,
    sync: syncCommand,
    plugin: pluginCommand,
  },
}))
