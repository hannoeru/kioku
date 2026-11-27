import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { encodeVector, keepOnly, readCache, textKey, writeCache } from './cache.ts'
import { replaceResults } from './docs.ts'
import { parseEvalOutput } from './markers.ts'
import { cfEmbed, embedAll } from './workers-ai.ts'

const MAX_ROUNDS = 3

const root = resolve(import.meta.dirname, '../../..')
const cachePath = join(root, 'packages/worker/test/eval/embeddings.json')
const baselinePath = join(root, 'packages/worker/test/eval/baseline.json')
const docPath = join(root, 'docs/eval.md')
const cfBinary = join(root, 'packages/worker/node_modules/.bin/cf')

function runEval(): { status: number, stdout: string } {
  const run = spawnSync('pnpm', [
    '--filter',
    '@kioku/worker',
    'exec',
    'vitest',
    'run',
    'test/eval/eval.test.ts',
    '--silent=false',
  ], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  return { status: run.status ?? 1, stdout: `${run.stdout}\n${run.stderr}` }
}

async function main(): Promise<number> {
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    console.log(`eval run ${round}`)
    const run = runEval()
    const output = parseEvalOutput(run.stdout)
    if (output.used === null) {
      console.log(run.stdout)
      console.error('the eval run printed no KIOKU_EVAL_USED marker, so the cache is unchanged')
      return run.status || 1
    }
    const cache = await readCache(cachePath)
    if (output.missing.length === 0) {
      await writeCache(cachePath, keepOnly(cache, output.used))
      if (output.report) {
        await writeFile(docPath, replaceResults(await readFile(docPath, 'utf8'), output.report))
        console.log(`${output.report.modes}\n\n${output.report.heldOut ?? ''}\n\n${output.report.negative}${output.report.dedup
          ? `\n\n${output.report.dedup}`
          : ''}`)
        console.log(`wrote the results to ${docPath}`)
      }
      if (output.baseline) {
        await writeFile(baselinePath, `${JSON.stringify(output.baseline, null, 2)}\n`)
        console.log(`wrote the baseline to ${baselinePath}`)
      }
      if (run.status !== 0)
        console.log(run.stdout)
      return run.status
    }
    const missing = [
      ...new Set(output.missing),
    ]
    console.log(`embedding ${missing.length} texts that the cache does not have with ${cfBinary} ai run ${cache.model}`)
    const vectors = await embedAll(missing, cfEmbed(cfBinary, cache.model), done => console.log(`  ${done}/${missing.length}`))
    missing.forEach((text, index) => {
      cache.vectors[textKey(text)] = encodeVector(vectors[index]!)
    })
    await writeCache(cachePath, keepOnly(cache, output.used))
  }
  console.error(`the cache still misses texts after ${MAX_ROUNDS} runs`)
  return 1
}

process.exitCode = await main()
