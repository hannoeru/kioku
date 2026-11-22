import { describe, expect, it } from 'vitest'
import { costTable, estimate, freeLimits } from '../src/cost.ts'

describe('estimate', () => {
  it('reproduces the worked example on the Vectorize pricing page', () => {
    const e = estimate({
      storedVectors: 10_000,
      dimensions: 768,
      searchesPerDay: 1_000,
      writesPerDay: 0,
      daysPerMonth: 30,
    })
    expect(e.queriedDimensions).toBe(30_720_000)
    expect(e.storedDimensions).toBe(7_680_000)
    expect(e.listPriceUsd).toBeCloseTo(0.31, 2)
    expect(e.paidOverageUsd.total).toBe(0)
  })

  it('reproduces the "Production" row of the pricing page usage examples', () => {
    const e = estimate({
      storedVectors: 50_000,
      dimensions: 768,
      searchesPerDay: 200_000 / 30,
      writesPerDay: 0,
      daysPerMonth: 30,
    })
    expect(e.listPriceUsd).toBeCloseTo(1.94, 2)
  })

  it('counts one dedup query for each write', () => {
    const e = estimate({
      storedVectors: 0,
      dimensions: 1024,
      searchesPerDay: 50,
      writesPerDay: 20,
      daysPerMonth: 30,
    })
    expect(e.queriesPerMonth).toBe(2_100)
  })

  it('reports 5,000 vectors at 1,024 dimensions as over the Free stored allowance', () => {
    const e = estimate({
      storedVectors: 5_000,
      dimensions: 1024,
      searchesPerDay: 50,
      writesPerDay: 20,
      daysPerMonth: 30,
    })
    expect(e.storedDimensions).toBe(5_120_000)
    expect(e.freeFits).toEqual({ queried: true, stored: false })
  })

  it('bills only the usage above the Paid allowance', () => {
    const e = estimate({
      storedVectors: 20_000,
      dimensions: 1000,
      searchesPerDay: 2_000,
      writesPerDay: 0,
      daysPerMonth: 30,
    })
    expect(e.queriedDimensions).toBe(80_000_000)
    expect(e.paidOverageUsd.queried).toBeCloseTo(0.3, 10)
    expect(e.paidOverageUsd.stored).toBeCloseTo(0.005, 10)
  })
})

describe('freeLimits', () => {
  it('gives the Free capacity at 1,024 dimensions', () => {
    expect(freeLimits(1024, 5_000, 30)).toEqual({ maxStoredVectors: 4_882, maxQueriesPerMonth: 24_296, maxQueriesPerDay: 809 })
  })
})

describe('costTable', () => {
  it('prints one Markdown row for each usage', () => {
    const table = costTable([
      {
        storedVectors: 5_000,
        dimensions: 1024,
        searchesPerDay: 1_000,
        writesPerDay: 20,
        daysPerMonth: 30,
      },
    ])
    expect(table.split('\n')).toHaveLength(3)
    expect(table).toContain('| 1,000 | 20 | 30,600 | 36.45M | 5.12M | no | no | $0.3671 | $0.0000 |')
  })
})
