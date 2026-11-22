import { diffLines } from 'diff'

export type LineKind = 'same' | 'added' | 'removed'

export interface DiffLine {
  kind: LineKind
  text: string
}

export type DiffBlock
  = | { kind: 'lines', lines: DiffLine[] }
    | { kind: 'folded', lines: DiffLine[] }

const CONTEXT = 3

function splitLines(value: string): string[] {
  const lines = value.split('\n')
  if (lines.at(-1) === '')
    lines.pop()
  return lines
}

export function lineDiff(before: string, after: string): DiffLine[] {
  return diffLines(before, after).flatMap(change => splitLines(change.value).map(text => ({
    kind: change.added
      ? 'added'
      : change.removed ? 'removed' : 'same',
    text,
  } satisfies DiffLine)))
}

export function foldUnchanged(lines: DiffLine[]): DiffBlock[] {
  const blocks: DiffBlock[] = []
  let index = 0
  while (index < lines.length) {
    if (lines[index]!.kind !== 'same') {
      const start = index
      while (index < lines.length && lines[index]!.kind !== 'same')
        index++
      blocks.push({
        kind: 'lines',
        lines: lines.slice(start, index),
      })
      continue
    }
    const start = index
    while (index < lines.length && lines[index]!.kind === 'same')
      index++
    const run = lines.slice(start, index)
    const keepBefore = start === 0
      ? 0
      : CONTEXT
    const keepAfter = index === lines.length
      ? 0
      : CONTEXT
    if (run.length <= keepBefore + keepAfter + 1) {
      blocks.push({ kind: 'lines', lines: run })
      continue
    }
    if (keepBefore > 0) {
      blocks.push({
        kind: 'lines',
        lines: run.slice(0, keepBefore),
      })
    }
    blocks.push({
      kind: 'folded',
      lines: run.slice(keepBefore, run.length - keepAfter),
    })
    if (keepAfter > 0) {
      blocks.push({
        kind: 'lines',
        lines: run.slice(run.length - keepAfter),
      })
    }
  }
  return blocks
}
