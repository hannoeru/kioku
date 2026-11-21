export const MIN_TRIGRAM_LENGTH = 3

export function codePointLength(text: string): number {
  return [...text].length
}

export function splitTerms(query: string): string[] {
  return query.split(/\s+/u).filter(term => term.length > 0)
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
  const terms = splitTerms(query)
  const kept = terms.filter(term => !ENGLISH_STOPWORDS.has(bareWord(term)))
  return kept.length > 0
    ? kept
    : terms
}

function quoteFtsString(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

export function toMatchExpression(terms: string[]): string {
  return terms.map(quoteFtsString).join(' OR ')
}

export const LIKE_ESCAPE = '\\'

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/gu, char => LIKE_ESCAPE + char)
}
