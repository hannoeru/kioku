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
  skipped: string[]
  skipped_total: number
}

export const GLOB_NOTES_MAX = 50
export const SKIPPED_PATHS_MAX = 100

function bodyLines(body: string): string[] {
  return body === ''
    ? []
    : body.replace(/\n$/u, '').split('\n')
}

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

type GlobStep = 'any' | 'folders' | 'segment' | 'one' | { char: string }

function globSteps(glob: string): GlobStep[] {
  const chars = [...glob]
  const steps: GlobStep[] = []
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at]!
    if (char === '*' && chars[at + 1] === '*') {
      at += 1
      if (chars[at + 1] === '/') {
        at += 1
        steps.push('folders')
      }
      else {
        steps.push('any')
      }
    }
    else if (char === '*') {
      steps.push('segment')
    }
    else if (char === '?') {
      steps.push('one')
    }
    else {
      steps.push({ char })
    }
  }
  return steps
}

function matchSteps(steps: GlobStep[], path: string): boolean {
  const end = steps.length
  let active = new Uint8Array(end + 1)
  let inside = new Uint8Array(end)
  let nextActive = new Uint8Array(end + 1)
  let nextInside = new Uint8Array(end)
  const close = () => {
    for (let at = 0; at < end; at++) {
      if (!active[at])
        continue
      const step = steps[at]
      if (step === 'folders')
        inside[at] = 1
      if (step === 'any' || step === 'segment' || step === 'folders')
        active[at + 1] = 1
    }
  }
  active[0] = 1
  for (const char of path) {
    close()
    nextActive.fill(0)
    nextInside.fill(0)
    for (let at = 0; at < end; at++) {
      if (inside[at]) {
        nextInside[at] = 1
        if (char === '/')
          nextActive[at + 1] = 1
      }
      if (!active[at])
        continue
      const step = steps[at]!
      if (step === 'any' || (step === 'segment' && char !== '/'))
        nextActive[at] = 1
      else if ((step === 'one' && char !== '/') || (typeof step === 'object' && step.char === char))
        nextActive[at + 1] = 1
    }
    ;[active, nextActive] = [nextActive, active]
    ;[inside, nextInside] = [nextInside, inside]
  }
  close()
  return active[end] === 1
}

export function globMatcher(glob: string): { prefix: string, test: (path: string) => boolean } {
  const wildcard = glob.search(/[*?]/u)
  const prefix = wildcard < 0
    ? glob
    : glob.slice(0, wildcard)
  const steps = globSteps(glob)
  return {
    prefix,
    test: path => matchSteps(steps, path),
  }
}

export function wholeNote(note: Note & { read_only: null }): ReadNote {
  return { ...note, lines: sliceBody(note.body, undefined, undefined).lines }
}
