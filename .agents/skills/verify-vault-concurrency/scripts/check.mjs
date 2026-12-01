#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const model = resolve(dirname(fileURLToPath(import.meta.url)), '../model/VaultConcurrency.tla')
const TLC_TOOL = 'http:tla2tools[url=https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar,checksum=sha256:936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88]@1.7.4'
const JAVA_TOOL = 'java@temurin-25'

const expected = {
  CollectionFolderHoldsOnlyCollectionNotes: 'breaks',
  TombstoneStopsContent: 'breaks',
  DeleteTombstonesEveryVersion: 'breaks',
  NoLostUpdate: 'holds',
}

const showTraces = process.argv.includes('--trace')

function mise(...args) {
  return spawnSync('mise', args, { encoding: 'utf8' })
}

function tools() {
  const find = () => [
    mise('where', TLC_TOOL),
    mise('which', 'java', '--tool', JAVA_TOOL),
  ]
  let found = find()
  if (found.some(result => result.status !== 0)) {
    const install = mise('install', JAVA_TOOL, TLC_TOOL)
    if (install.status !== 0) {
      console.error(`mise install failed:\n${install.stderr}`)
      process.exit(2)
    }
    found = find()
  }
  return {
    jar: join(found[0].stdout.trim(), 'tla2tools.jar'),
    java: found[1].stdout.trim(),
  }
}

function check({ jar, java }, dir, invariant) {
  const config = join(dir, `${invariant}.cfg`)
  writeFileSync(config, `INIT Init\nNEXT Next\nINVARIANT ${invariant}\n`)
  const run = spawnSync(java, [
    '-XX:+UseParallelGC',
    '-cp',
    jar,
    'tlc2.TLC',
    '-workers',
    '1',
    '-config',
    config,
    '-metadir',
    join(dir, `meta-${invariant}`),
    'VaultConcurrency.tla',
  ], { cwd: dir, encoding: 'utf8' })
  const output = `${run.stdout}${run.stderr}`
  writeFileSync(join(dir, `${invariant}.out`), output)
  const states = [
    ...output.matchAll(/([\d,]+) distinct states found/g),
  ].at(-1)?.[1] ?? '?'
  if (run.status === 0 && output.includes('No error has been found'))
    return { result: 'holds', states, output }
  if (output.includes(`Invariant ${invariant} is violated`)) {
    const steps = [
      ...output.matchAll(/^State \d+: <(\w+)/gm),
    ].map(match => match[1])
    return {
      result: 'breaks',
      states,
      output,
      steps,
    }
  }
  return { result: 'error', states, output }
}

const found = tools()
const dir = mkdtempSync(join(tmpdir(), 'vault-concurrency-'))
copyFileSync(model, join(dir, 'VaultConcurrency.tla'))

let mismatch = false
let failed = false
for (const [invariant, want] of Object.entries(expected)) {
  const { result, states, output, steps } = check(found, dir, invariant)
  const known = result === want
    ? 'as expected'
    : `EXPECTED ${want}`
  mismatch ||= result !== want
  failed ||= result === 'error'
  console.log(`${invariant}: ${result} (${states} distinct states, ${known})`)
  if (steps)
    console.log(`  shortest path: ${steps.join(' -> ')}`)
  if (result === 'error' || (result === 'breaks' && (showTraces || want !== 'breaks')))
    console.log(output)
}
console.log(`TLC output: ${dir}`)
process.exit(failed
  ? 2
  : mismatch
    ? 1
    : 0)
