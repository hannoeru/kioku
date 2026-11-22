import { describe, expect, it } from 'vitest'
import { matchesFilter, prefixRange } from '../src/filters.ts'

describe('prefixRange', () => {
  it('builds a half-open string range whose upper bound bumps the last character', () => {
    expect(prefixRange('projects/kioku/')).toEqual({ $gte: 'projects/kioku/', $lt: 'projects/kioku0' })
  })

  it('matches every path under the prefix and nothing else', () => {
    const filter = {
      path_prefix: prefixRange('projects/kioku/'),
    }
    const inside = ['projects/kioku/', 'projects/kioku/spikes/', 'projects/kioku/日本語/']
    const outside = [
      'projects/kioku',
      'projects/kioku-old/',
      'projects/kiokv/',
      'people/',
      '',
    ]
    for (const path of inside)
      expect(matchesFilter({ path_prefix: path }, filter), path).toBe(true)
    for (const path of outside)
      expect(matchesFilter({ path_prefix: path }, filter), path).toBe(false)
  })

  it('rejects an empty prefix', () => {
    expect(() => prefixRange('')).toThrow()
  })
})

describe('matchesFilter', () => {
  const metadata = { type: 'decision', status: 'active', score: 3 }

  it('matches everything without a filter', () => {
    expect(matchesFilter(metadata, undefined)).toBe(true)
  })

  it('treats a bare value as $eq', () => {
    expect(matchesFilter(metadata, { status: 'active' })).toBe(true)
    expect(matchesFilter(metadata, { status: 'superseded' })).toBe(false)
  })

  it('supports $eq, $ne, $in and $nin', () => {
    expect(matchesFilter(metadata, {
      status: { $eq: 'active' },
    })).toBe(true)
    expect(matchesFilter(metadata, {
      status: { $ne: 'active' },
    })).toBe(false)
    expect(matchesFilter(metadata, {
      type: {
        $in: ['fact', 'decision'],
      },
    })).toBe(true)
    expect(matchesFilter(metadata, {
      type: {
        $nin: ['fact', 'decision'],
      },
    })).toBe(false)
  })

  it('supports range operators and never compares a string with a number', () => {
    expect(matchesFilter(metadata, {
      score: { $gt: 2, $lte: 3 },
    })).toBe(true)
    expect(matchesFilter(metadata, {
      score: { $lt: 3 },
    })).toBe(false)
    expect(matchesFilter(metadata, {
      score: { $gte: '1' },
    })).toBe(false)
  })

  it('needs every key to match', () => {
    expect(matchesFilter(metadata, {
      status: 'active',
      type: {
        $in: ['fact'],
      },
    })).toBe(false)
  })

  it('does not match a missing property', () => {
    expect(matchesFilter(metadata, {
      path_prefix: { $gte: 'a' },
    })).toBe(false)
  })
})
