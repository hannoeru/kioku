import { describe, expect, it } from 'vitest'
import { reciprocalRankFusion } from '../src/search/fuse'
import { codePointLength, escapeLike, keywordTerms, splitTerms, toMatchExpression } from '../src/search/query'

describe('query building', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(codePointLength('東京')).toBe(2)
    expect(codePointLength('𠮷野')).toBe(2)
    expect('𠮷野'.length).toBe(3)
  })

  it('quotes every term as an FTS5 string and joins with OR', () => {
    expect(toMatchExpression(splitTerms('a"b  NEAR(x y) -c title:d *'))).toBe(
      '"a""b" OR "NEAR(x" OR "y)" OR "-c" OR "title:d" OR "*"',
    )
  })

  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLike('100%_\\x')).toBe('100\\%\\_\\\\x')
  })
})

describe('reciprocal rank fusion', () => {
  it('sums weight / (k + rank) over every list', () => {
    const scores = reciprocalRankFusion([
      {
        ids: ['a', 'b'],
        weight: 1,
      },
      {
        ids: ['b'],
        weight: 0.5,
      },
    ], 60)
    expect(scores.get('a')).toBeCloseTo(1 / 61)
    expect(scores.get('b')).toBeCloseTo(1 / 62 + 0.5 / 61)
  })
})

describe('keyword terms', () => {
  it('drops English stopwords, ignoring case and surrounding punctuation', () => {
    expect(keywordTerms('What fish does the user like to eat?')).toEqual(['fish', 'user', 'like', 'eat?'])
  })

  it('keeps every term when the query has only stopwords', () => {
    expect(keywordTerms('Who are you')).toEqual(['Who', 'are', 'you'])
  })

  it('keeps Japanese terms and words that only contain a stopword', () => {
    expect(keywordTerms('東京 the theme ID')).toEqual(['東京', 'theme', 'ID'])
  })
})
