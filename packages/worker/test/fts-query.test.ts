import { describe, expect, it } from 'vite-plus/test'
import { reciprocalRankFusion } from '../src/search/fuse'
import { codePointLength, keywordTerms, lexKeywords, parseLex, plainKeywords } from '../src/search/query'

describe('query building', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(codePointLength('東京')).toBe(2)
    expect(codePointLength('𠮷野')).toBe(2)
    expect('𠮷野'.length).toBe(3)
  })

  it('quotes every term as an FTS5 string and joins with OR', () => {
    expect(plainKeywords('a"b  NEAR(x y) -c title:d *').word.join(' OR ')).toBe(
      '"a""b" OR "near(x" OR "y)" OR "-c" OR "title:d" OR "*"',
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

  it('builds the FTS5 input of a lex item from quoted strings of the search key only', () => {
    expect(lexKeywords('"a"" OR b" NEAR* -c:d 東京 the')).toEqual({
      word: ['"a"', '"or b"', '"near"*', '"东京"'],
      trigram: ['"or b"', '"near"'],
      bigram: ['"东京"'],
      excludeWord: ['"c:d"'],
      excludeTrigram: ['"c:d"'],
      excludeBigram: [],
      excludeSubstring: [],
      snippetTerms: ['a', 'or b', 'near', '东京'],
    })
  })

  it('sends a 2-character Chinese term to the word and bigram tables, not to titles only', () => {
    expect(plainKeywords('記憶')).toMatchObject({
      word: ['"记忆"'],
      trigram: [],
      bigram: ['"记忆"'],
    })
    expect(lexKeywords('"納豆"')).toMatchObject({
      word: ['"纳豆"'],
      bigram: ['"纳豆"'],
    })
  })

  it('matches an unspaced Chinese question on all its words, and on the whole run as a substring', () => {
    expect(plainKeywords('今天台北會下雨嗎')).toMatchObject({
      word: ['("今天" AND "台北" AND "下雨")'],
      trigram: ['"今天台北会下雨吗"'],
      bigram: ['"今天 天台 台北 北会 会下 下雨 雨吗"'],
      snippetTerms: ['今天台北会下雨吗', '今天', '台北', '下雨'],
    })
  })

  it('finds one Chinese character through a bigram prefix query', () => {
    expect(plainKeywords('猫')).toMatchObject({
      word: ['"猫"'],
      bigram: ['"猫"*'],
    })
  })

  it('folds full-width letters, and keeps the CJK run of a term for the bigram table when the segmenter splits it into characters', () => {
    expect(plainKeywords('ＡＰＩ金鑰')).toMatchObject({
      word: ['"api"'],
      trigram: ['"api金钥"'],
      bigram: ['"金钥"'],
    })
  })

  it('excludes a negated Chinese term through the bigram table and a short Latin term through a substring test', () => {
    expect(lexKeywords('設定 -臺北 -js')).toMatchObject({
      excludeWord: ['"台北"', '"js"'],
      excludeTrigram: [],
      excludeBigram: ['"台北"'],
      excludeSubstring: ['js'],
    })
    expect(lexKeywords('-api金鑰').excludeBigram).toEqual([])
  })

  it('keeps lex syntax literal in a plain query', () => {
    expect(plainKeywords('"connection pool" -redis perf*').word).toEqual([
      '"""connection"',
      '"pool"""',
      '"-redis"',
      '"perf*"',
    ])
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
    expect(keywordTerms('Who are you')).toEqual(['who', 'are', 'you'])
  })

  it('keeps Japanese terms and words that only contain a stopword', () => {
    expect(keywordTerms('東京 the theme ID')).toEqual(['东京', 'theme', 'id'])
  })

  it('drops one-character Chinese words when the query has longer words', () => {
    expect(keywordTerms('我想找關於向量資料庫的筆記')).toEqual(['我想', '关于', '向量', '资料', '笔记'])
  })
})
