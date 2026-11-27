import type { ReadOnly } from './collections'
import type { Note } from './model'
import type { IncomingLink, OutgoingLink } from './recall'

export interface LineRange {
  from: number
  to: number
  total: number
}

export type ReadNote = Note & { lines: LineRange, read_only: ReadOnly | null, links?: { outgoing: OutgoingLink[], incoming: IncomingLink[] } }

export interface ReadResult {
  notes: ReadNote[]
  missing: string[]
  // Glob reads only: paths that matched but did not fit max_bytes or the note limit, in path order.
  skipped: string[]
  skipped_total: number
}

export const GLOB_NOTES_MAX = 50
export const SKIPPED_PATHS_MAX = 100

// The lines of a body without the line break at its end, so that "a\nb\n" has 2 lines and "" has none.
function bodyLines(body: string): string[] {
  return body === ''
    ? []
    : body.replace(/\n$/u, '').split('\n')
}

// from_line is 1-based. With neither option, the body is unchanged.
export function sliceBody(body: string, fromLine: number | undefined, maxLines: number | undefined): { body: string, lines: LineRange } {
  const lines = bodyLines(body)
  if (fromLine === undefined && maxLines === undefined) {
    return {
      body,
      lines: { from: 1, to: lines.length, total: lines.length },
    }
  }
  const start = (fromLine ?? 1) - 1
  const slice = lines.slice(start, maxLines === undefined
    ? undefined
    : start + maxLines)
  return {
    body: slice.join('\n'),
    lines: { from: start + 1, to: start + slice.length, total: lines.length },
  }
}

// A glob over note paths: "**" matches any number of segments, "*" any text inside one segment, "?" one character.
export function globMatcher(glob: string): { prefix: string, test: (path: string) => boolean } {
  const wildcard = glob.search(/[*?]/u)
  const prefix = wildcard < 0
    ? glob
    : glob.slice(0, wildcard)
  let source = ''
  for (let at = 0; at < glob.length; at++) {
    const char = glob[at]!
    if (glob.startsWith('**/', at)) {
      source += '(?:.*/)?'
      at += 2
    }
    else if (glob.startsWith('**', at)) {
      source += '.*'
      at += 1
    }
    else if (char === '*') {
      source += '[^/]*'
    }
    else if (char === '?') {
      source += '[^/]'
    }
    else {
      source += char.replace(/[.+^${}()|[\]\\]/gu, '\\$&')
    }
  }
  const pattern = new RegExp(`^${source}$`, 'u')
  return {
    prefix,
    test: path => pattern.test(path),
  }
}

export function wholeNote(note: Note & { read_only: null }): ReadNote {
  return { ...note, lines: sliceBody(note.body, undefined, undefined).lines }
}
