import type { Send } from './api.ts'
import type { CaseResult } from './checks.ts'
import { createIndex, createMetadataIndex, deleteIndex, indexInfo, insertVectors, listMetadataIndexes, query } from './api.ts'
import { checkCase } from './checks.ts'
import { QUERY_CASES } from './filters.ts'
import { METADATA_INDEXES, probeVectors, QUERY_VECTOR_SEED, seededUnitVector, toNdjson } from './fixtures.ts'

export interface ProbeOptions {
  send: Send
  name: string
  print: (line: string) => void
  timeoutMs: number
  pollIntervalMs: number
}

async function poll<T>(options: ProbeOptions, read: () => Promise<T>, describe: (value: T) => string, done: (value: T) => boolean): Promise<void> {
  const started = Date.now()
  for (let attempt = 1; ; attempt++) {
    const value = await read()
    options.print(`  poll ${attempt}: ${describe(value)}`)
    if (done(value))
      return
    if (Date.now() - started > options.timeoutMs)
      throw new Error(`condition not met after ${options.timeoutMs} ms`)
    await new Promise(resolve => setTimeout(resolve, options.pollIntervalMs))
  }
}

export async function runProbe(options: ProbeOptions): Promise<CaseResult[]> {
  const { send, name, print } = options
  const vectors = probeVectors()
  const results: CaseResult[] = []

  print(`step 1: create index ${name}`)
  await createIndex(send, name)
  try {
    print('step 2: create metadata indexes before any insert')
    for (const property of METADATA_INDEXES)
      await createMetadataIndex(send, name, property)
    await poll(
      options,
      () => listMetadataIndexes(send, name),
      indexed => `metadata indexes [${indexed.join(', ')}]`,
      indexed => METADATA_INDEXES.every(p => indexed.includes(p)),
    )

    print(`step 3: insert ${vectors.length} vectors into namespaces personal and work`)
    const insertMutation = await insertVectors(send, name, toNdjson(vectors), vectors.length)

    print('step 4: poll index info until the insert mutation is processed')
    await poll(
      options,
      () => indexInfo(send, name, vectors.length),
      state => `processedUpToMutation=${state.processedUpToMutation ?? 'none'} vectorCount=${state.vectorCount}`,
      state => state.processedUpToMutation === insertMutation && state.vectorCount === vectors.length,
    )

    print('step 5: query and check')
    const queryVector = seededUnitVector(QUERY_VECTOR_SEED)
    for (const queryCase of QUERY_CASES) {
      const result = await query(send, name, queryVector, queryCase.namespace, queryCase.filter)
      results.push(checkCase(queryCase, vectors, result.matches))
    }
  }
  finally {
    print(`step 6: delete index ${name}`)
    await deleteIndex(send, name)
  }
  return results
}

export function formatResults(results: CaseResult[]): string {
  return results.map((r) => {
    const status = r.problems.length === 0
      ? 'PASS'
      : 'FAIL'
    const lines = [`${status} ${r.name}`, `  expected (${r.expected.length}): ${r.expected.join(' ')}`, `  returned (${r.returned.length}): ${r.returned.join(' ')}`]
    for (const problem of r.problems)
      lines.push(`  problem: ${problem}`)
    return lines.join('\n')
  }).join('\n')
}
