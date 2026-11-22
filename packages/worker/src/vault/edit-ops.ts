import { z } from 'zod'
import { notePathSchema, noteTypeSchema, tagsSchema, titleSchema, topicKeySchema } from './model'

const textSchema = z.string().max(64 * 1024)

export const editOpSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('append'),
    text: textSchema,
  }),
  z.strictObject({
    op: z.literal('prepend'),
    text: textSchema,
  }),
  z.strictObject({
    op: z.literal('replace_section'),
    heading: z.string().trim().min(1).max(300),
    content: textSchema,
  }),
  z.strictObject({
    op: z.literal('find_replace'),
    find: z.string().min(1).max(64 * 1024),
    replace: textSchema,
    all: z.boolean().default(false),
  }),
  z.strictObject({
    op: z.literal('set_frontmatter'),
    title: titleSchema.optional(),
    type: noteTypeSchema.optional(),
    tags: tagsSchema.optional(),
    path: notePathSchema.optional(),
    topic_key: topicKeySchema.nullable().optional(),
    pinned: z.boolean().optional(),
  }),
])

export type EditOp = z.infer<typeof editOpSchema>
export type FrontmatterPatch = Omit<Extract<EditOp, { op: 'set_frontmatter' }>, 'op'>

export interface EditDraft {
  body: string
  frontmatter: FrontmatterPatch
}

function joinText(first: string, second: string): string {
  if (first.length === 0 || second.length === 0 || first.endsWith('\n') || second.startsWith('\n'))
    return first + second
  return `${first}\n${second}`
}

interface Heading { line: number, level: number, text: string }

const FENCE = /^\s{0,3}(`{3,}|~{3,})/u
const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t](.*))?$/u
const CLOSING_HASHES = /(?:^|[ \t])#+$/u

function headings(lines: string[]): Heading[] {
  const found: Heading[] = []
  let fence: string | undefined
  lines.forEach((line, index) => {
    const fenceMatch = FENCE.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (fence === undefined)
        fence = marker
      else if (marker[0] === fence[0] && marker.length >= fence.length)
        fence = undefined
      return
    }
    if (fence !== undefined)
      return
    const match = ATX_HEADING.exec(line)
    if (match) {
      found.push({
        line: index,
        level: match[1]!.length,
        text: (match[2] ?? '').trim().replace(CLOSING_HASHES, '').trim(),
      })
    }
  })
  return found
}

function replaceSection(body: string, heading: string, content: string): string {
  const lines = body.split('\n')
  const all = headings(lines)
  const target = all.find(candidate => candidate.text === heading)
    ?? all.find(candidate => candidate.text.toLowerCase() === heading.toLowerCase())
  if (!target)
    throw new Error(`replace_section: no heading "${heading}" in the body`)
  const next = all.find(candidate => candidate.line > target.line && candidate.level <= target.level)
  const end = next?.line ?? lines.length
  const section = content.replace(/^\n+|\n+$/gu, '')
  const replacement = [
    ...(section.length > 0
      ? ['', section]
      : []),
    ...(next
      ? ['']
      : []),
  ]
  return [
    ...lines.slice(0, target.line + 1),
    ...replacement,
    ...lines.slice(end),
  ].join('\n')
}

function findReplace(body: string, find: string, replace: string, all: boolean): string {
  if (!body.includes(find))
    throw new Error(`find_replace: the text ${JSON.stringify(find.slice(0, 80))} is not in the body`)
  return all
    ? body.replaceAll(find, () => replace)
    : body.replace(find, () => replace)
}

export function applyEditOps(body: string, ops: EditOp[]): EditDraft {
  let next = body
  const frontmatter: FrontmatterPatch = {}
  for (const op of ops) {
    switch (op.op) {
      case 'append':
        next = joinText(next, op.text)
        break
      case 'prepend':
        next = joinText(op.text, next)
        break
      case 'replace_section':
        next = replaceSection(next, op.heading, op.content)
        break
      case 'find_replace':
        next = findReplace(next, op.find, op.replace, op.all)
        break
      case 'set_frontmatter': {
        const { op: _op, ...patch } = op
        Object.assign(frontmatter, patch)
        break
      }
    }
  }
  return { body: next, frontmatter }
}
