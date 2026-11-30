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
