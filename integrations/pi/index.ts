import type { ExtensionAPI, McpServerConfig } from '@earendil-works/pi-coding-agent'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { getAgentDir } from '@earendil-works/pi-coding-agent'

const SERVER = 'kioku'
const CONTEXT_MESSAGE = 'kioku-context'
const configPath = () => join(getAgentDir(), 'kioku.json')

function parseOrigin(value: string): string {
  const url = URL.parse(value.trim())
  const loopback = url?.hostname === 'localhost' || url?.hostname === '127.0.0.1' || url?.hostname === '[::1]'
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) || url.pathname !== '/' || url.search || url.hash)
    throw new Error(`Kioku origin must be an https origin with no path, for example https://kioku.example.com. Got ${JSON.stringify(value)}.`)
  return url.origin
}

interface Config {
  origin?: string
  instructions?: string
}

async function readConfig(): Promise<Config> {
  const text = await readFile(configPath(), 'utf8').catch(() => undefined)
  return text === undefined
    ? {}
    : JSON.parse(text) as Config
}

async function writeConfig(config: Config): Promise<void> {
  await mkdir(dirname(configPath()), { recursive: true })
  await writeFile(configPath(), `${JSON.stringify(config, null, 2)}\n`)
}

function serverConfig(origin: string): McpServerConfig {
  const base = {
    url: `${origin}/mcp`,
    exposure: 'direct',
    description: 'The user\'s long-term memory, shared by all their AI tools',
  } as const
  return process.env.KIOKU_TOKEN
    ? {
        ...base,
        headers: { Authorization: `Bearer ${process.env.KIOKU_TOKEN}` },
      }
    : {
        ...base,
        oauth: { clientRegistration: 'cimd', scope: 'memory:read memory:write' },
      }
}

async function loadContext(origin: string, cwd: string, signal: AbortSignal | undefined): Promise<string | undefined> {
  const url = new URL('/api/context', origin)
  url.searchParams.set('topic', basename(cwd))
  url.searchParams.set('budget_tokens', '1500')
  const timeout = AbortSignal.timeout(5000)
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${process.env.KIOKU_TOKEN}` },
    signal: signal
      ? AbortSignal.any([signal, timeout])
      : timeout,
  }).catch(() => undefined)
  const text = response?.ok
    ? (await response.text()).trim()
    : undefined
  return text || undefined
}

export default async function kioku(pi: ExtensionAPI) {
  const config = await readConfig()
  let origin = process.env.KIOKU_ORIGIN
    ? parseOrigin(process.env.KIOKU_ORIGIN)
    : config.origin
  let contextLoaded = false

  if (origin)
    pi.registerMcpServer(SERVER, serverConfig(origin))

  // Pi connects direct MCP servers after before_agent_start on the first prompt, so that prompt gets the instructions saved by an earlier run.
  async function refreshInstructions(): Promise<void> {
    const live = pi.getAllTools().find(tool => tool.namespace?.name === `mcp__${SERVER}`)?.namespace?.instructions
    if (live && live !== config.instructions) {
      config.instructions = live
      await writeConfig(config)
    }
  }

  pi.on('agent_end', refreshInstructions)

  pi.on('session_start', (_event, ctx) => {
    contextLoaded = ctx.sessionManager.getBranch().some(entry => entry.type === 'custom_message' && entry.customType === CONTEXT_MESSAGE)
  })

  pi.on('before_agent_start', async (event, ctx) => {
    await refreshInstructions()
    if (origin && config.instructions)
      event.systemPromptOptions.sections.kioku_memory = config.instructions
    if (contextLoaded || !origin || !process.env.KIOKU_TOKEN || event.messageType !== 'user')
      return
    contextLoaded = true
    const context = await loadContext(origin, ctx.cwd, ctx.signal)
    if (context) {
      return {
        message: { customType: CONTEXT_MESSAGE, content: `Kioku memory loaded at session start:\n\n${context}`, display: false },
      }
    }
  })

  pi.registerCommand('kioku', {
    description: 'Show the Kioku connection, or set it with /kioku <origin>',
    handler: async (args, ctx) => {
      if (!args.trim()) {
        ctx.ui.notify(origin
          ? `Kioku: ${origin}/mcp, ${process.env.KIOKU_TOKEN ? 'personal access token from KIOKU_TOKEN' : 'OAuth (run /mcp login kioku to sign in)'}`
          : 'Kioku is not set up. Run /kioku https://<your-kioku-host>', 'info')
        return
      }
      origin = parseOrigin(args)
      config.origin = origin
      await writeConfig(config)
      pi.registerMcpServer(SERVER, serverConfig(origin))
      if (process.env.KIOKU_ORIGIN)
        ctx.ui.notify(`KIOKU_ORIGIN is set to ${process.env.KIOKU_ORIGIN}. It replaces the saved origin when Pi starts again.`, 'warning')
      ctx.ui.notify(process.env.KIOKU_TOKEN
        ? `Kioku set to ${origin}. It uses the token in KIOKU_TOKEN.`
        : `Kioku set to ${origin}. Run /mcp login kioku to sign in with GitHub.`, 'info')
    },
  })
}
