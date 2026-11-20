export const MIN_TRIGRAM_LENGTH = 3

export function codePointLength(text: string): number {
  return [...text].length
}

export function splitTerms(query: string): string[] {
  return query.split(/\s+/u).filter(term => term.length > 0)
}

export function quoteFtsString(term: string): string {
  return `"${term.replaceAll('"', '""')}"`
}

export function toMatchExpression(terms: string[]): string {
  return terms.map(quoteFtsString).join(' OR ')
}

export const LIKE_ESCAPE = '\\'

export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/gu, char => LIKE_ESCAPE + char)
}
