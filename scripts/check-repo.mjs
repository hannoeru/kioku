#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { parse as parseYaml } from 'yaml'

const exactVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-z-][0-9a-z-]*))*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i
const npmAlias = /^npm:(@?[^@]+)@(.+)$/
const dependencyFields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]
const workerConfig = 'packages/worker/cloudflare.config.ts'
const nodePackages = new Set(['packages/cli', 'packages/eval', 'integrations/pi'])

const replacedPackages = {
  'valibot': 'zod, the one schema library (the MCP SDK requires it)',
  'yup': 'zod, the one schema library (the MCP SDK requires it)',
  'joi': 'zod, the one schema library (the MCP SDK requires it)',
  'superstruct': 'zod, the one schema library (the MCP SDK requires it)',
  'arktype': 'zod, the one schema library (the MCP SDK requires it)',
  '@sinclair/typebox': 'zod, the one schema library (the MCP SDK requires it)',
  'typebox': 'zod, the one schema library (the MCP SDK requires it)',
  'agents': '`createMcpHandler` from `@modelcontextprotocol/server` (MCP SDK v2), which replaced `McpAgent`',
  '@modelcontextprotocol/sdk': '`@modelcontextprotocol/server` (MCP SDK v2)',
  '@cloudflare/vitest-pool-workers': '`@cloudflare/vitest-plugin`',
  'wrangler': 'the `cf` CLI with `packages/worker/cloudflare.config.ts`',
}

export function checkPackageJson(file, json) {
  const failures = []
  const dir = path.posix.dirname(file)
  for (const field of dependencyFields) {
    for (const [key, specifier] of Object.entries(json[field] ?? {})) {
      const [, name, version] = npmAlias.exec(specifier) ?? [undefined, key, specifier]
      if (field !== 'peerDependencies' && version !== 'workspace:*' && !exactVersion.test(version)) {
        const instruction = typeof version === 'string' && version.startsWith('workspace:')
          ? 'Use `workspace:*`, the only allowed workspace version.'
          : 'Pin it to an exact version, such as the one in pnpm-lock.yaml.'
        failures.push(`${file}: ${field}.${name} is \`${version}\`. ${instruction}`)
      }
      if (name === '@types/node' && !nodePackages.has(dir))
        failures.push(`${file}: @types/node goes only in the packages that run in Node (${[...nodePackages].join(', ')}). The worker gets its types from \`cf workers types\`.`)
      if (Object.hasOwn(replacedPackages, name))
        failures.push(`${file}: do not add ${name}. Use ${replacedPackages[name]}.`)
    }
  }
  return failures
}

export function stripComments(source) {
  const stringsAndComments = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|(\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)/g
  return source.replace(stringsAndComments, (match, comment) => comment
    ? comment.replace(/[^\r\n]/g, ' ')
    : match)
}

function readsCloudflareEnv(source) {
  if (/\bprocess\s*\.\s*env\s*(?:\.\s*CLOUDFLARE_|\[\s*['"]CLOUDFLARE_)/.test(source))
    return true
  for (const [, fields] of source.matchAll(/\{([^{}]*)\}\s*=\s*process\s*\.\s*env\b/g)) {
    if (/(?:^|,)\s*['"]?CLOUDFLARE_/.test(fields))
      return true
  }
  if (!/\benv\s*(?:\.\s*CLOUDFLARE_|\[\s*['"]CLOUDFLARE_)/.test(source))
    return false
  if (/\b(?:const|let|var)\s+env\s*=\s*process\s*\.\s*env\b/.test(source))
    return true
  const processBindings = /\{([^{}]*)\}\s*(?:from\s*['"](?:node:)?process['"]|=\s*process\b(?!\s*[.[]))/g
  return [
    ...source.matchAll(processBindings),
  ].some(([, fields]) => /(?:^|,)\s*env\s*(?:,|$)/.test(fields))
}

export function checkWorkerConfig(files, read) {
  const failures = []
  for (const file of files) {
    if (/(?:^|\/)wrangler\.(?:toml|json|jsonc)$/.test(file))
      failures.push(`${file}: do not add a Wrangler configuration file. packages/worker/cloudflare.config.ts is the only Worker configuration, and the \`cf\` CLI reads it.`)
  }
  if (!files.includes(workerConfig))
    failures.push(`${workerConfig} is missing. It is the only Worker configuration.`)
  const vitestConfigFile = 'packages/worker/vitest.config.ts'
  if (!files.includes(vitestConfigFile)) {
    failures.push(`${vitestConfigFile} is missing. It configures Worker tests to run without a Cloudflare account or network access.`)
    return failures
  }
  const vitestConfig = stripComments(read(vitestConfigFile))
  if (!/\bremoteBindings\s*:\s*false\b/.test(vitestConfig))
    failures.push('packages/worker/vitest.config.ts: keep `remoteBindings: false` in cloudflareTest(), so that tests need no Cloudflare account. Give a binding with no local simulation (such as Workers AI) a fake in miniflare.serviceBindings.')
  if (!/\boutboundService\s*:\s*['"]outbound['"]/.test(vitestConfig))
    failures.push('packages/worker/vitest.config.ts: keep `outboundService: \'outbound\'` (test/fakes/outbound.mjs), so that no worker test reaches the network.')
  const [, outbound] = vitestConfig.match(/\{([^{}]*\bname\s*:\s*['"]outbound['"][^{}]*)\}/) ?? []
  const [, scriptPath] = outbound?.match(/\bscriptPath\s*:\s*['"]([^'"]+)['"]/) ?? []
  if (!scriptPath || !files.includes(path.posix.join('packages/worker', scriptPath)))
    failures.push('packages/worker/vitest.config.ts: set `scriptPath` for the `outbound` fake to a file that exists.')
  for (const file of files.filter(file => /^packages\/[^/]+\/test\/.*\.[cm]?[jt]sx?$/.test(file))) {
    if (readsCloudflareEnv(stripComments(read(file))))
      failures.push(`${file}: a test must not read a CLOUDFLARE_* variable. Tests run with no Cloudflare account; use a fake binding.`)
  }
  return failures
}

export function checkSecrets(files, read, isIgnored) {
  const failures = []
  for (const file of ['packages/worker/.dev.vars', 'packages/worker/.dev.vars.production']) {
    if (!isIgnored(file))
      failures.push(`.gitignore: ${file} must be ignored, because it holds local secrets.`)
  }
  const exampleFile = 'packages/worker/.dev.vars.example'
  if (isIgnored(exampleFile, false))
    failures.push('.gitignore: packages/worker/.dev.vars.example must not be ignored. It lists the secret names.')
  if (!files.includes(exampleFile)) {
    failures.push(`${exampleFile} is missing. It lists the secret names that cloudflare.config.ts declares; add it with one \`NAME=\` line per secret.`)
    return failures
  }
  const example = read(exampleFile)
  const listed = new Set([
    ...example.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm),
  ].map(match => match[1]))
  if (!files.includes(workerConfig))
    return failures
  const config = stripComments(read(workerConfig))
  const declared = new Set([
    ...config.matchAll(/\bbindings\.secret\(\s*['"]([A-Z0-9_]+)['"]/g),
    ...config.matchAll(/\b([A-Z][A-Z0-9_]*):[^,;{}]*?\bbindings\.secret\(\s*\)/g),
  ].map(match => match[1]))
  for (const name of declared) {
    if (!listed.has(name))
      failures.push(`packages/worker/.dev.vars.example: add \`${name}=\` (or \`# ${name}=\` when it is optional). cloudflare.config.ts declares it as a secret.`)
  }
  return failures
}

const htmlBinding = /^(?:v-html|(?::|v-bind:|\.)(?:inner|outer)-?html|(?::|v-bind:|\.)?srcdoc)(?:\.|$)/i
const templateHtmlProperty = /^(?:(?:inner|outer)-html|srcdoc)$/i
const htmlProperties = new Set(['innerHTML', 'outerHTML'])
const htmlMethods = new Set([
  'insertAdjacentHTML',
  'setHTMLUnsafe',
  'setHTML',
  'createContextualFragment',
  'parseFromString',
])
const assignmentOperators = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
])

function bindingObjectRendersHtml(prop) {
  const expression = prop.exp?.ast
  if (prop.name !== 'bind' || prop.arg || expression?.type !== 'ObjectExpression')
    return false
  return expression.properties.some(({ key, computed }) => {
    if (computed && key?.type === 'TemplateLiteral' && key.expressions.length === 0)
      return isTemplateHtmlProperty(key.quasis[0].value.cooked)
    const name = key?.type === 'Identifier' && !computed
      ? key.name
      : key?.value
    return isTemplateHtmlProperty(name)
  })
}

function isTemplateHtmlProperty(name) {
  return typeof name === 'string' && (htmlProperties.has(name) || templateHtmlProperty.test(name))
}

function templateRendersHtml(node) {
  return node.props?.some(prop => htmlBinding.test(prop.rawName ?? prop.name) || bindingObjectRendersHtml(prop))
    || node.children?.some(templateRendersHtml)
}

function staticPropertyName(node) {
  if (!node)
    return undefined
  if (ts.isComputedPropertyName(node))
    return staticPropertyName(node.expression)
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return node.text
  return undefined
}

function scriptRendersHtml(file, source) {
  const script = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  function visit(node) {
    if (ts.isBinaryExpression(node) && assignmentOperators.has(node.operatorToken.kind)) {
      const { left } = node
      if (ts.isPropertyAccessExpression(left) && htmlProperties.has(left.name.text))
        return true
      if (ts.isElementAccessExpression(left) && htmlProperties.has(staticPropertyName(left.argumentExpression)))
        return true
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && callee.text === 'insertAdjacentHTML')
        return true
      if (ts.isPropertyAccessExpression(callee) && (htmlMethods.has(callee.name.text)
        || (callee.name.text === 'write' && ts.isIdentifier(callee.expression) && callee.expression.text === 'document'))) {
        return true
      }
    }
    if (ts.isObjectLiteralExpression(node) && node.properties.some(({ name }) => htmlProperties.has(staticPropertyName(name))))
      return true
    return ts.forEachChild(node, visit)
  }
  return visit(script)
}

export function checkDashboardHtml(files, read) {
  return files
    .filter((file) => {
      if (!file.startsWith('packages/dashboard/src/') || !/\.(?:vue|[cm]?[jt]s|[jt]sx)$/.test(file))
        return false
      const source = read(file)
      if (!file.endsWith('.vue'))
        return scriptRendersHtml(file, source)
      const { descriptor } = parse(source, { filename: file })
      return (descriptor.template?.ast && templateRendersHtml(descriptor.template.ast))
        || [descriptor.script, descriptor.scriptSetup].some(block => block && scriptRendersHtml(`${file}.${block.lang ?? 'js'}`, block.content))
    })
    .map(file => `${file}: do not render HTML from a string. Note text is untrusted: build the page from the Markdown syntax tree, as packages/dashboard/src/components/notes/MarkdownBody.ts does.`)
}

function grantsContents(permissions) {
  if (permissions === undefined || permissions === null)
    return true
  if (typeof permissions === 'string')
    return permissions === 'read-all' || permissions === 'write-all'
  return permissions.contents === 'read' || permissions.contents === 'write'
}

export function checkWorkflowPermissions(files, read) {
  const failures = []
  for (const file of files.filter(file => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))) {
    const workflow = parseYaml(read(file))
    for (const [name, job] of Object.entries(workflow?.jobs ?? {})) {
      const checksOut = (job?.steps ?? []).some(step => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'))
      const permissions = job?.permissions === undefined
        ? workflow.permissions
        : job.permissions
      if (checksOut && !grantsContents(permissions))
        failures.push(`${file}: the job \`${name}\` uses actions/checkout but its permissions give no \`contents\`. Add \`contents: read\` to the permissions of the job (or of the workflow), so the checkout does not depend on the repository being public.`)
    }
  }
  return failures
}

const flagCheckFiles = new Set(['scripts/check-repo.mjs', 'scripts/check-repo.test.mjs'])
const suppressionFlag = /--suppress(?:ions-location|-all|-rule)(?![\w-])/g
const sourceFile = /\.(?:vue|[cm]?[jt]s|[jt]sx)$/
const directiveComments = [
  /(?=\/\*\s*(eslint(?:-disable(?:-next-line|-line)?)?(?=\s|\*\/)[\s\S]*?)\*\/)/g,
  /(?=\/\/\s*(eslint-disable.*))/g,
  /(?=<!--\s*(eslint-disable[\s\S]*?)(?:--!?>|$))/g,
  /(?=<(?:!|\/\s)\s*(eslint-disable[^>]*))/g,
]

function directivesIn(source) {
  return directiveComments.flatMap(comment => Array.from(source.matchAll(comment), ([, directive]) => directive))
}

function disablesEveryRule(directive) {
  const [names] = directive.split(/\s-{2,}\s/)
  return /^eslint-disable(?:-next-line|-line)?[\s,]*$/.test(names)
}

export function checkSuppressions(files, read) {
  const failures = []
  for (const file of files) {
    if (path.posix.basename(file) === 'eslint-suppressions.json') {
      failures.push(`${file}: do not suppress narrative comments. Delete the comment, encode the constraint in the code, or keep a comment with a source URL, then delete this file.`)
      continue
    }
    if (file.endsWith('.md'))
      continue
    const source = read(file)
    if (!flagCheckFiles.has(file)) {
      for (const flag of new Set(source.match(suppressionFlag)))
        failures.push(`${file}: do not pass ${flag}. Fix each ESLint error at its line instead of suppressing it.`)
    }
    const directives = sourceFile.test(file)
      ? directivesIn(source)
      : []
    if (file.endsWith('.vue') && directives.some(disablesEveryRule))
      failures.push(`${file}: name the rule in each eslint-disable comment, as in \`<!-- eslint-disable-next-line <rule> -->\`. A comment without a rule name turns off every rule.`)
    if (directives.some(directive => /kioku\/no-narrative-comment|eslint-comments\//.test(directive)))
      failures.push(`${file}: do not turn off kioku/no-narrative-comment or an eslint-comments rule in a comment. Delete the narrative comment, or give it a source URL.`)
  }
  return failures
}

export function checkSecretRulesDocumented(read) {
  const ids = [
    ...read('packages/worker/src/secrets/rules.ts').matchAll(/^\s+id: '([\w-]+)'/gm),
  ].map(match => match[1])
  const doc = read('docs/secret-scanning.md')
  const section = doc.split(/^## /m).find(section => /^Rules[ \t]*\r?\n/.test(section)) ?? ''
  const table = section.split(/\r?\n\r?\n/).find(block => block.startsWith('| Rule id |')) ?? ''
  const rows = new Set([
    ...table.matchAll(/^\| `([\w-]+)` \|/gm),
  ].map(match => match[1]))
  const failures = ids
    .filter(id => !rows.has(id))
    .map(id => `docs/secret-scanning.md: add a row for the secret rule \`${id}\` to the table in "Rules".`)
  const known = new Set(ids)
  for (const row of rows) {
    if (!known.has(row))
      failures.push(`docs/secret-scanning.md: the table lists \`${row}\`, but SECRET_RULES in packages/worker/src/secrets/rules.ts has no such rule.`)
  }
  return failures
}

function main() {
  const root = path.resolve(import.meta.dirname, '..')
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'))
  const untracked = execFileSync('git', [
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
  ], { cwd: root, encoding: 'utf8' }).split('\0')
  const files = [
    ...tracked,
    ...untracked,
  ].filter(file => file && statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile())
  const read = file => readFileSync(path.join(root, file), 'utf8')
  function isIgnored(file, trackedOnly = true) {
    try {
      const [source, , pattern] = execFileSync('git', [
        'check-ignore',
        '-v',
        '-z',
        '--no-index',
        '--stdin',
      ], { cwd: root, encoding: 'utf8', input: `${file}\0` }).split('\0')
      return !pattern.startsWith('!') && (!trackedOnly || (path.posix.basename(source) === '.gitignore' && tracked.has(source)))
    }
    catch {
      return false
    }
  }
  const failures = [
    ...files.filter(file => file.endsWith('package.json')).flatMap(file => checkPackageJson(file, JSON.parse(read(file)))),
    ...checkWorkerConfig(files, read),
    ...checkSecrets(files, read, isIgnored),
    ...checkDashboardHtml(files, read),
    ...checkSecretRulesDocumented(read),
    ...checkWorkflowPermissions(files, read),
    ...checkSuppressions(files, read),
  ]
  if (failures.length) {
    console.error(failures.join('\n'))
    console.error(`\ncheck-repo: ${failures.length} failures.`)
    process.exitCode = 1
  }
  else {
    console.log('check-repo: pass.')
  }
}

if (import.meta.main)
  main()
