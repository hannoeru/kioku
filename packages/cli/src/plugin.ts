import type { Session } from './session.ts'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePublicOrigin } from './origin.ts'

export interface ChatgptPluginOptions {
  origin: string
  out?: string
  cwd: string
}

const CLAUDE_PLUGIN = fileURLToPath(new URL('../../../integrations/claude/', import.meta.url))
const REPOSITORY = 'https://github.com/hannoeru/kioku'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function manifest() {
  return {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: 'kioku',
    version: '0.1.0',
    description: 'Search, read and save your self-hosted Kioku memory, shared by all your AI tools.',
    author: { name: 'hannoeru', url: 'https://github.com/hannoeru' },
    homepage: REPOSITORY,
    repository: REPOSITORY,
    license: 'MIT',
    keywords: ['memory', 'mcp', 'kioku'],
    extensions: {
      'com.openai': {
        interface: {
          displayName: 'Kioku',
          shortDescription: 'Your long-term memory, shared by all your AI tools',
          longDescription: 'Recall the decisions, preferences and facts that you and your other AI tools saved in your own Kioku, and save new ones.',
          developerName: 'hannoeru',
          category: 'Productivity',
          capabilities: ['Read', 'Write'],
          websiteURL: REPOSITORY,
          defaultPrompt: [
            'What do you remember about my coding preferences?',
            'Remember that I prefer short answers.',
          ],
          brandColor: '#14B8A6',
          composerIcon: './assets/icon.png',
          logo: './assets/icon.png',
        },
      },
    },
  }
}

function mcpServers(origin: string) {
  return {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {
      kioku: {
        type: 'streamable-http',
        url: `${origin}/mcp`,
        extensions: {
          'com.openai': {
            auth: {
              type: 'oauth',
              client: { mode: 'cimd' },
              baseScopes: ['memory:read', 'memory:write'],
            },
          },
        },
      },
    },
  }
}

function marketplace() {
  return {
    name: 'kioku',
    interface: { displayName: 'Kioku' },
    plugins: [
      {
        name: 'kioku',
        source: { source: 'local', path: './plugins/kioku' },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: 'Productivity',
      },
    ],
  }
}

export async function chatgptPlugin(session: Session, options: ChatgptPluginOptions): Promise<string> {
  const origin = parsePublicOrigin(options.origin)
  const root = resolve(options.cwd, options.out ?? 'kioku-chatgpt-plugin')
  const plugin = join(root, 'plugins', 'kioku')
  await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
  await mkdir(plugin, { recursive: true })
  await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), json(marketplace()))
  await writeFile(join(plugin, 'plugin.json'), json(manifest()))
  await writeFile(join(plugin, 'mcp.json'), json(mcpServers(origin)))
  await cp(join(CLAUDE_PLUGIN, 'skills'), join(plugin, 'skills'), { recursive: true })
  await cp(join(CLAUDE_PLUGIN, 'assets'), join(plugin, 'assets'), { recursive: true })
  session.say(`Wrote the Kioku plugin for ${origin}/mcp to ${plugin}`)
  session.say(`Add it to Codex and the ChatGPT desktop app with: codex plugin marketplace add ${root}`)
  session.say('Then restart the ChatGPT desktop app, install Kioku from the Kioku source in Plugins, and sign in with GitHub.')
  return root
}
