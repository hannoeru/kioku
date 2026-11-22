export const PLAN = {
  free: { queriedDimensions: 30_000_000, storedDimensions: 5_000_000 },
  paid: {
    queriedDimensions: 50_000_000,
    storedDimensions: 10_000_000,
    usdPerMillionQueried: 0.01,
    usdPerHundredMillionStored: 0.05,
  },
} as const

export interface Usage {
  storedVectors: number
  dimensions: number
  searchesPerDay: number
  writesPerDay: number
  daysPerMonth: number
}

export interface Estimate {
  queriesPerMonth: number
  queriedDimensions: number
  storedDimensions: number
  freeFits: { queried: boolean, stored: boolean }
  listPriceUsd: number
  paidOverageUsd: { queried: number, stored: number, total: number }
}

export function estimate(usage: Usage): Estimate {
  const queriesPerMonth = (usage.searchesPerDay + usage.writesPerDay) * usage.daysPerMonth
  const queriedDimensions = (queriesPerMonth + usage.storedVectors) * usage.dimensions
  const storedDimensions = usage.storedVectors * usage.dimensions
  const queriedUsd = (dimensions: number) => dimensions / 1_000_000 * PLAN.paid.usdPerMillionQueried
  const storedUsd = (dimensions: number) => dimensions / 100_000_000 * PLAN.paid.usdPerHundredMillionStored
  const queried = queriedUsd(Math.max(0, queriedDimensions - PLAN.paid.queriedDimensions))
  const stored = storedUsd(Math.max(0, storedDimensions - PLAN.paid.storedDimensions))
  return {
    queriesPerMonth,
    queriedDimensions,
    storedDimensions,
    freeFits: {
      queried: queriedDimensions <= PLAN.free.queriedDimensions,
      stored: storedDimensions <= PLAN.free.storedDimensions,
    },
    listPriceUsd: queriedUsd(queriedDimensions) + storedUsd(storedDimensions),
    paidOverageUsd: { queried, stored, total: queried + stored },
  }
}

const count = (n: number) => n.toLocaleString('en-US')
const millions = (n: number) => `${(n / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })}M`
const usd = (n: number) => `$${n.toFixed(4)}`
const fits = (ok: boolean) => (ok ? 'yes' : 'no')

export function costTable(rows: Usage[]): string {
  const lines = [
    '| Searches / day | Dedup queries / day | Queries / month | Queried dimensions | Stored dimensions | Free: queried fits | Free: stored fits | List price, no allowance | Paid overage / month |',
    '| ---: | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: |',
  ]
  for (const row of rows) {
    const e = estimate(row)
    lines.push(`| ${count(row.searchesPerDay)} | ${count(row.writesPerDay)} | ${count(e.queriesPerMonth)} | ${millions(e.queriedDimensions)} | ${millions(e.storedDimensions)} | ${fits(e.freeFits.queried)} | ${fits(e.freeFits.stored)} | ${usd(e.listPriceUsd)} | ${usd(e.paidOverageUsd.total)} |`)
  }
  return lines.join('\n')
}

export function freeLimits(dimensions: number, storedVectors: number, daysPerMonth: number) {
  const maxStoredVectors = Math.floor(PLAN.free.storedDimensions / dimensions)
  const maxQueriesPerMonth = Math.floor(PLAN.free.queriedDimensions / dimensions) - storedVectors
  return {
    maxStoredVectors,
    maxQueriesPerMonth,
    maxQueriesPerDay: Math.floor(maxQueriesPerMonth / daysPerMonth),
  }
}
