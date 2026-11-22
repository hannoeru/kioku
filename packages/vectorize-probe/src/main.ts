import type { Send } from './api.ts'
import process from 'node:process'
import { assertProbeIndex, deleteIndex, dryRunSend, liveSend, probeIndexName } from './api.ts'
import { costTable, freeLimits } from './cost.ts'
import { DIMENSIONS } from './fixtures.ts'
import { formatResults, runProbe } from './probe.ts'

const USAGE = `usage:
  node src/main.ts probe [--run]          create, check and delete a kioku-probe-* index (dry run without --run)
  node src/main.ts cleanup <name> [--run] delete one leftover kioku-probe-* index
  node src/main.ts cost                   print the cost tables for 5,000 vectors at ${DIMENSIONS} dimensions`

const print = (line: string) => console.log(line)

function transport(run: boolean): Send {
  if (!run) {
    print('DRY RUN: nothing is sent. Add --run to send these requests.\n')
    return dryRunSend(print)
  }
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const token = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !token)
    throw new Error('set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Account > Vectorize > Edit) to run the probe')
  return liveSend(accountId, token)
}

async function main(args: string[]): Promise<number> {
  const run = args.includes('--run')
  const [command, ...rest] = args.filter(a => a !== '--run')

  if (command === 'probe') {
    const name = probeIndexName(new Date(), crypto.randomUUID().slice(0, 8))
    const results = await runProbe({
      send: transport(run),
      name,
      print,
      timeoutMs: 120_000,
      pollIntervalMs: 2_000,
    })
    if (!run) {
      print('\nDRY RUN: query checks skipped.')
      return 0
    }
    print(`\n${formatResults(results)}`)
    const failed = results.filter(r => r.problems.length > 0).length
    print(failed === 0
      ? `\nALL ${results.length} CHECKS PASSED`
      : `\n${failed} OF ${results.length} CHECKS FAILED`)
    return failed === 0
      ? 0
      : 1
  }

  if (command === 'cleanup' && rest.length === 1) {
    const name = assertProbeIndex(rest[0]!)
    await deleteIndex(transport(run), name)
    if (run)
      print(`deleted ${name}`)
    return 0
  }

  if (command === 'cost') {
    const storedVectors = 5_000
    const rows = [50, 200, 1_000].map(searchesPerDay => ({
      storedVectors,
      dimensions: DIMENSIONS,
      searchesPerDay,
      writesPerDay: 20,
      daysPerMonth: 30,
    }))
    print(costTable(rows))
    const limits = freeLimits(DIMENSIONS, storedVectors, 30)
    print(`\nFree plan at ${DIMENSIONS} dimensions: at most ${limits.maxStoredVectors.toLocaleString('en-US')} stored vectors; with ${storedVectors.toLocaleString('en-US')} stored, at most ${limits.maxQueriesPerMonth.toLocaleString('en-US')} queries a month (${limits.maxQueriesPerDay} a day).`)
    return 0
  }

  print(USAGE)
  return 2
}

process.exitCode = await main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error
    ? error.message
    : error)
  return 1
})
