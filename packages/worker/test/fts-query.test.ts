import { describe, expect, it } from 'vitest'
import { reciprocalRankFusion } from '../src/search/fuse'
import { codePointLength, escapeLike, keywordTerms, lexKeywords, parseLex, plainKeywords, splitTerms, toMatchExpression } from '../src/search/query'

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

  it('parses phrases, negations and prefixes in a lex item, and an unclosed quote runs to the end', () => {
    expect(parseLex('"connection pool" timeout -redis -"read replica" perf* "open')).toEqual([
      {
        text: 'connection pool',
        phrase: true,
        prefix: false,
        negated: false,
      },
      {
        text: 'timeout',
        phrase: false,
        prefix: false,
        negated: false,
      },
      {
        text: 'redis',
        phrase: false,
        prefix: false,
        negated: true,
      },
      {
        text: 'read replica',
        phrase: true,
        prefix: false,
        negated: true,
      },
      {
        text: 'perf',
        phrase: false,
        prefix: true,
        negated: false,
      },
      {
        text: 'open',
        phrase: true,
        prefix: false,
        negated: false,
      },
    ])
    expect(parseLex('pay-prd - * ""')).toEqual([
      {
        text: 'pay-prd',
        phrase: false,
        prefix: false,
        negated: false,
      },
    ])
  })

  it('builds the FTS5 input of a lex item from quoted strings only', () => {
    expect(lexKeywords('"a"" OR b" NEAR* -c:d 東京 the')).toEqual({
      word: ['"a"', '"OR b"', '"NEAR"*', '"東京"'],
      trigram: ['"OR b"', '"NEAR"'],
      titleLike: ['東京'],
      excludeWord: ['"c:d"'],
      excludeTrigram: ['"c:d"'],
      excludeSubstring: [],
      snippetTerms: ['a', 'OR b', 'NEAR', '東京'],
    })
  })

  it('searches only titles for a lex item or a plain query shorter than 3 code points', () => {
    expect(lexKeywords('納豆')).toMatchObject({
      word: [],
      titleLike: ['納豆'],
    })
    expect(plainKeywords('納豆')).toMatchObject({
      word: [],
      titleLike: ['納豆'],
    })
    expect(lexKeywords('"納豆"').word).toEqual(['"納豆"'])
  })

  it('keeps lex syntax literal in a plain query', () => {
    expect(plainKeywords('"connection pool" -redis perf*').word).toEqual([
      '"""connection"',
      '"pool"""',
      '"-redis"',
      '"perf*"',
    ])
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
