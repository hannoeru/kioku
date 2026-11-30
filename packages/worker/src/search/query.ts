import { bigramsOf, cjkRuns, hasCjk, isCjkRun, searchKey, spacedWords } from './key'

const MIN_TRIGRAM_LENGTH = 3

export function codePointLength(text: string): number {
  return [...text].length
}

const ENGLISH_STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'about',
  'all',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'been',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'me',
  'my',
  'of',
  'on',
  'or',
  'our',
  'she',
  'should',
  'so',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'us',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
])

function bareWord(term: string): string {
  return term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

function keep<T>(items: T[], wanted: (item: T) => boolean): T[] {
  const kept = items.filter(wanted)
  return kept.length > 0
    ? kept
    : items
}

const isStopword = (term: string) => ENGLISH_STOPWORDS.has(bareWord(term))
const isOneCjkChar = (term: string) => isCjkRun(term) && codePointLength(term) === 1
const isShort = (text: string) => codePointLength(text) < MIN_TRIGRAM_LENGTH

function wordsOf(part: LexPart): LexPart[] {
  if (part.phrase || part.negated || isOneCjkChar(part.text))
    return [part]
  const texts = spacedWords(part.text).split(/\s+/u).filter(text => text.length > 0)
  return texts
    .map((text, at) => ({ ...part, text, prefix: part.prefix && at === texts.length - 1 }))
    .filter(word => !isOneCjkChar(word.text))
}

function plainParts(query: string): LexPart[] {
  return keep(searchKey(query).split(/\s+/u).filter(term => term.length > 0), term => !isStopword(term))
    .map(text => ({
      text,
      phrase: false,
      prefix: false,
      negated: false,
    }))
}

export function keywordTerms(query: string): string[] {
  return plainParts(query).flatMap(wordsOf).map(part => part.text)
}

export type FtsFragment = string & { readonly __brand: 'FtsFragment' }

function quoteFtsString(term: string): FtsFragment {
  return `"${term.replaceAll('"', '""')}"` as FtsFragment
}

export interface LexPart {
  text: string
  phrase: boolean
  prefix: boolean
  negated: boolean
}

export function parseLex(query: string): LexPart[] {
  const parts: LexPart[] = []
  for (const match of query.matchAll(/(-?)(?:"([^"]*)(?:"|$)|([^\s"-][^\s"]*))/gu)) {
    const [, minus, phrase, word] = match
    const negated = minus === '-'
    if (phrase !== undefined) {
      const text = phrase.trim()
      if (text !== '') {
        parts.push({
          text,
          phrase: true,
          prefix: false,
          negated,
        })
      }
      continue
    }
    const text = word!.replace(/\*+$/u, '')
    if (text !== '') {
      parts.push({
        text,
        phrase: false,
        prefix: text !== word,
        negated,
      })
    }
  }
  return parts
}

export interface KeywordPlan {
  word: FtsFragment[]
  trigram: FtsFragment[]
  bigram: FtsFragment[]
  excludeWord: FtsFragment[]
  excludeTrigram: FtsFragment[]
  excludeBigram: FtsFragment[]
  excludeSubstring: string[]
  snippetTerms: string[]
}

function wordFragment(part: LexPart): FtsFragment {
  const quoted = quoteFtsString(spacedWords(part.text).trim())
  return part.prefix
    ? `${quoted}*` as FtsFragment
    : quoted
}

function bigramFragment(run: string): FtsFragment {
  return isOneCjkChar(run)
    ? `${quoteFtsString(run)}*` as FtsFragment
    : quoteFtsString(bigramsOf(run).join(' '))
}

function all(fragments: FtsFragment[]): FtsFragment[] {
  if (fragments.length <= 1)
    return fragments
  return [`(${fragments.join(' AND ')})` as FtsFragment]
}

function bigramRuns(part: LexPart): string[] {
  if (part.phrase || part.negated) {
    return isCjkRun(part.text)
      ? [part.text]
      : []
  }
  return cjkRuns(part.text)
}

interface Unit {
  part: LexPart
  words: LexPart[]
}

function unitsOf(parts: LexPart[]): Unit[] {
  return parts.map(part => ({
    part,
    words: wordsOf(part),
  }))
}

function wordOf({ words }: Unit): FtsFragment[] {
  return all(words.map(wordFragment))
}

function trigramOf({ part }: Unit): FtsFragment[] {
  return isShort(part.text)
    ? []
    : [
        quoteFtsString(part.text),
      ]
}

function bigramOf({ part }: Unit): FtsFragment[] {
  return all(bigramRuns(part).map(bigramFragment))
}

function keywordPlan(parts: LexPart[], negated: LexPart[]): KeywordPlan {
  const units = unitsOf(parts)
  const excluded = unitsOf(negated)
  return {
    word: units.flatMap(wordOf),
    trigram: units.flatMap(trigramOf),
    bigram: units.flatMap(bigramOf),
    excludeWord: excluded.flatMap(wordOf),
    excludeTrigram: excluded.flatMap(trigramOf),
    excludeBigram: excluded.flatMap(bigramOf),
    excludeSubstring: negated.filter(part => isShort(part.text) && !hasCjk(part.text)).map(part => part.text),
    snippetTerms: [
      ...new Set(units.flatMap(({ part, words }) => [
        part.text,
        ...words.map(word => word.text),
      ])),
    ],
  }
}

export function plainKeywords(query: string): KeywordPlan {
  return keywordPlan(plainParts(query), [])
}

export function lexKeywords(query: string): KeywordPlan {
  const parts = parseLex(searchKey(query))
  const positive = parts.filter(part => !part.negated)
  return keywordPlan(keep(positive, part => part.phrase || part.prefix || !isStopword(part.text)), parts.filter(part => part.negated))
}
