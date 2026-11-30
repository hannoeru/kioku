/// <reference types="vite/client" />
import tsCharacters from './opencc/TSCharacters.txt?raw'

function simplifiedTable(source: string): Map<string, string> {
  const first = new Map<string, string>()
  for (const line of source.split('\n')) {
    const [from, targets] = line.split('\t')
    const to = targets?.split(' ')[0]
    if (from && to && from !== to)
      first.set(from, to)
  }
  const table = new Map<string, string>()
  for (const [from, to] of first) {
    let target = to
    while (first.has(target))
      target = first.get(target)!
    table.set(from, target)
  }
  return table
}

const simplified = simplifiedTable(tsCharacters)

export function searchKey(text: string): string {
  let key = ''
  for (const char of text.normalize('NFKC').toLowerCase())
    key += simplified.get(char) ?? char
  return key
}

const CJK_CHAR = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー`
const CJK_RUN = new RegExp(`[${CJK_CHAR}]+`, 'gu')
const CJK_ONLY = new RegExp(`^[${CJK_CHAR}]+$`, 'u')
const HAS_CJK = new RegExp(`[${CJK_CHAR}]`, 'u')

export const isCjkRun = (text: string): boolean => CJK_ONLY.test(text)
export const cjkRuns = (text: string): string[] => text.match(CJK_RUN) ?? []
export const hasCjk = (text: string): boolean => HAS_CJK.test(text)

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })

export function spacedWords(key: string): string {
  return key.replace(CJK_RUN, run => ` ${Array.from(segmenter.segment(run), part => part.segment).join(' ')} `)
}

export function bigramsOf(run: string): string[] {
  const chars = [...run]
  return chars.length === 1
    ? chars
    : chars.slice(1).map((char, at) => chars[at]! + char)
}

export function runGrams(key: string): string {
  return cjkRuns(key)
    .map((run) => {
      const chars = [...run]
      return chars.length === 1
        ? run
        : `${bigramsOf(run).join(' ')} ${chars.at(-1)}`
    })
    .join(' ')
}

export const noteLangs = ['ja', 'zh-Hant', 'zh-Hans', 'zh'] as const
export type NoteLang = typeof noteLangs[number]

const simplifiedOnly = new Set([
  ...simplified.values(),
].filter(char => !simplified.has(char)))
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const HAN = /\p{Script=Han}/gu

export function langOf(text: string): NoteLang | null {
  if (KANA.test(text))
    return 'ja'
  const han = text.match(HAN)
  if (!han)
    return null
  let traditional = 0
  let simple = 0
  for (const char of han) {
    if (simplified.has(char))
      traditional++
    else if (simplifiedOnly.has(char))
      simple++
  }
  return traditional > simple
    ? 'zh-Hant'
    : simple > traditional
      ? 'zh-Hans'
      : 'zh'
}
