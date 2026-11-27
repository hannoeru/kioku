export const MIN_TRIGRAM_LENGTH = 3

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
  return term.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
}

export function keywordTerms(query: string): string[] {
  const terms = query.split(/\s+/u).filter(term => term.length > 0)
  const kept = terms.filter(term => !ENGLISH_STOPWORDS.has(bareWord(term)))
  return kept.length > 0
    ? kept
    : terms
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
  titleLike: string[]
  excludeWord: FtsFragment[]
  excludeTrigram: FtsFragment[]
  excludeSubstring: string[]
  snippetTerms: string[]
}

const isShort = (text: string) => codePointLength(text) < MIN_TRIGRAM_LENGTH

function titlesOnly(text: string): KeywordPlan {
  return {
    word: [],
    trigram: [],
    titleLike: [text],
    excludeWord: [],
    excludeTrigram: [],
    excludeSubstring: [],
    snippetTerms: [text],
  }
}

export function plainKeywords(query: string): KeywordPlan {
  if (isShort(query))
    return titlesOnly(query)
  const terms = keywordTerms(query)
  return {
    word: terms.map(quoteFtsString),
    trigram: terms.filter(term => !isShort(term)).map(quoteFtsString),
    titleLike: terms.filter(isShort),
    excludeWord: [],
    excludeTrigram: [],
    excludeSubstring: [],
    snippetTerms: terms,
  }
}

export function lexKeywords(query: string): KeywordPlan {
  const parts = parseLex(query)
  const negated = parts.filter(part => part.negated)
  const positive = parts.filter(part => !part.negated)
  if (negated.length === 0 && positive.length === 1 && !positive[0]!.phrase && isShort(positive[0]!.text))
    return titlesOnly(positive[0]!.text)
  const kept = positive.filter(part => part.phrase || part.prefix || !ENGLISH_STOPWORDS.has(bareWord(part.text)))
  const terms = kept.length > 0
    ? kept
    : positive
  const word = (part: LexPart) => part.prefix
    ? `${quoteFtsString(part.text)}*` as FtsFragment
    : quoteFtsString(part.text)
  return {
    word: terms.map(word),
    trigram: terms.filter(part => !isShort(part.text)).map(part => quoteFtsString(part.text)),
    titleLike: terms.filter(part => !part.phrase && isShort(part.text)).map(part => part.text),
    excludeWord: negated.map(word),
    excludeTrigram: negated.filter(part => !isShort(part.text)).map(part => quoteFtsString(part.text)),
    excludeSubstring: negated.filter(part => isShort(part.text)).map(part => part.text),
    snippetTerms: terms.map(part => part.text),
  }
}

export const LIKE_ESCAPE = '\\'

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/gu, char => LIKE_ESCAPE + char)
}
