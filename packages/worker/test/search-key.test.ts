/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import { langOf, runGrams, searchKey, spacedWords } from '../src/search/key'
import tsCharacters from '../src/search/opencc/TSCharacters.txt?raw'
import { snippetOf } from '../src/search/snippet'
import { titleSimilarity } from '../src/vault/text'

describe('note language', () => {
  it('gives zh-Hant to text with more Traditional-only characters', () => {
    expect(langOf('今天台北會下雨嗎，記得帶傘')).toBe('zh-Hant')
  })

  it('gives zh-Hans to text with more Simplified-only characters', () => {
    expect(langOf('我们用向量数据库存储记忆')).toBe('zh-Hans')
  })

  it('gives ja to text with kana, before it counts Han characters', () => {
    expect(langOf('東京の天気')).toBe('ja')
  })

  it('gives no language to text without Han characters', () => {
    expect(langOf('Running shoes')).toBeNull()
  })

  it('gives zh to text with the same count of Traditional-only and Simplified-only characters', () => {
    expect(langOf('記忆')).toBe('zh')
  })
})

describe('search key', () => {
  it('folds Traditional characters to Simplified, so 記憶 and 记忆 have one key', () => {
    expect(searchKey('記憶')).toBe('记忆')
    expect(searchKey('记忆')).toBe('记忆')
    expect(searchKey('資料庫')).toBe('资料库')
  })

  it('gives 臺 and 台 one key, so 臺灣 and 台灣 match', () => {
    expect(searchKey('臺灣')).toBe(searchKey('台灣'))
    expect(searchKey('臺北')).toBe('台北')
  })

  it('applies NFKC and lower case, so ＡＰＩ is api', () => {
    expect(searchKey('ＡＰＩ金鑰')).toBe('api金钥')
    expect(searchKey('Café')).toBe('café')
  })

  it('keeps kana and the Japanese kanji that have no Traditional form', () => {
    expect(searchKey('ひらがなとカタカナの天気')).toBe('ひらがなとカタカナの天気')
  })

  it('folds a chain of table entries to its end, so the key of a key is the same key', () => {
    expect(searchKey('薴')).toBe('苎')
    for (const line of tsCharacters.split('\n')) {
      const [from] = line.split('\t')
      if (from && !from.startsWith('#'))
        expect(searchKey(searchKey(from)), from).toBe(searchKey(from))
    }
  })
})

describe('derived search text', () => {
  it('sets apart the words of each CJK run with spaces and leaves Latin text as it is', () => {
    expect(spacedWords(searchKey('今天台北會下雨嗎')).trim().split(/\s+/u)).toEqual(['今天', '台北', '会', '下雨', '吗'])
    expect(spacedWords('bge-m3 model')).toBe('bge-m3 model')
  })

  it('writes the bigrams of each CJK run and its last character', () => {
    expect(runGrams(searchKey('中華民國 bge 的'))).toBe('中华 华民 民国 国 的')
    expect(runGrams('plain text')).toBe('')
  })
})

describe('snippets', () => {
  it('finds the line of a Traditional note for a Simplified term and clips at the hit', () => {
    const body = `第一行。\n${'前'.repeat(300)}我們使用向量資料庫儲存記憶。`
    const { line, snippet } = snippetOf(body, [
      searchKey('资料库'),
    ])
    expect(line).toBe(2)
    expect(snippet[0]).toMatch(/^…前+我們使用向量資料庫儲存記憶。$/u)
  })

  it('maps a hit in full-width text back to the written characters', () => {
    expect(snippetOf('其他\n每九十天輪替一次ＡＰＩ金鑰。', [
      searchKey('API'),
    ])).toEqual({
      line: 2,
      snippet: ['每九十天輪替一次ＡＰＩ金鑰。'],
    })
  })
})

describe('title similarity', () => {
  it('compares search keys, so script variants of one title score 1', () => {
    expect(titleSimilarity('台北天氣', '臺北天氣')).toBe(1)
    expect(titleSimilarity('記憶體管理', '记忆体管理')).toBe(1)
    expect(titleSimilarity('ＡＰＩ Keys', 'api keys')).toBe(1)
  })

  it('still tells different titles apart', () => {
    expect(titleSimilarity('記憶體管理', '快取設定')).toBe(0)
  })
})
