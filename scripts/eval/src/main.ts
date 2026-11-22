import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { encodeVector, keepOnly, pairKey, readCache, readRerankCache, textKey, writeCache, writeRerankCache } from './cache.ts'
import { replaceResults } from './docs.ts'
import { parseEvalOutput } from './markers.ts'
import { cfEmbed, cfRerank, embedAll, rerankAll } from './workers-ai.ts'

const MAX_ROUNDS = 3

const root = resolve(import.meta.dirname, '../../..')
const cachePath = join(root, 'worker/test/eval/embeddings.json')
const rerankCachePath = join(root, 'worker/test/eval/rerank-scores.json')
const docPath = join(root, 'docs/eval.md')
const cfBinary = join(root, 'worker/node_modules/.bin/cf')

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
  const embed = cfEmbed(cfBinary)
  const rerank = cfRerank(cfBinary)
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    console.log(`eval run ${round}`)
    const run = runEval()
    const output = parseEvalOutput(run.stdout)
    const cache = await readCache(cachePath)
    const rerankCache = await readRerankCache(rerankCachePath)
    if (output.missing.length === 0 && output.rerankMissing.length === 0) {
      await writeCache(cachePath, keepOnly(cache, output.used))
      await writeRerankCache(rerankCachePath, rerankCache, output.rerankUsed)
      if (output.report) {
        await writeFile(docPath, replaceResults(await readFile(docPath, 'utf8'), output.report))
        console.log(`${output.report.modes}\n\n${output.report.negative}${output.report.dedup
          ? `\n\n${output.report.dedup}`
          : ''}`)
        console.log(`wrote the results to ${docPath}`)
      }
      if (run.status !== 0)
        console.log(run.stdout)
      return run.status
    }
    const missing = [
      ...new Set(output.missing),
    ]
    if (missing.length > 0) {
      console.log(`embedding ${missing.length} texts that the cache does not have with ${cfBinary} ai run`)
      const vectors = await embedAll(missing, embed, done => console.log(`  ${done}/${missing.length}`))
      missing.forEach((text, index) => {
        cache.vectors[textKey(text)] = encodeVector(vectors[index]!)
      })
      await writeCache(cachePath, keepOnly(cache, output.used))
      continue
    }
    const pairs = [
      ...new Map(output.rerankMissing.map(pair => [
        pairKey(...pair),
        pair,
      ])).values(),
    ]
    console.log(`scoring ${pairs.length} query and text pairs that the rerank cache does not have with ${cfBinary} ai run`)
    const scores = await rerankAll(pairs, rerank, done => console.log(`  ${done}/${pairs.length}`))
    pairs.forEach((pair, index) => {
      rerankCache.scores[pairKey(...pair)] = scores[index]!
    })
    await writeRerankCache(rerankCachePath, rerankCache, Object.keys(rerankCache.scores))
  }
  console.error(`the cache still misses texts after ${MAX_ROUNDS} runs`)
  return 1
}

process.exitCode = await main()
