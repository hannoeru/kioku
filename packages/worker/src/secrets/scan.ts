import type { SecretRule } from './rules'
import { SECRET_RULES } from './rules'

export interface SecretFinding {
  rule: string
  description: string
  line: number
  preview: string
}

interface Candidate {
  rule: SecretRule
  priority: number
  start: number
  end: number
  secret: string
}

const ASSIGNMENT = /(?<![\w.-])([A-Z_][\w.-]{0,79})["']?[ \t]{0,3}(?::=|=>|\?=|[=:])[ \t]{0,3}["'`]?([^\s"'`;,(){}<>[\]]{8,200})/gi

const PLACEHOLDER = [
  /^(?:true|false|null|none|undefined|nil)$/i,
  /^(.)\1*$/,
  /\$\{|\$\(|\{\{|^\$\w+$|^%\w+%$|^@\w+@$|^<.*>$/,
  /x{4,}|\*{3,}|\.{3}|…/i,
  /example|placeholder|redacted|changeme|dummy|your[_-]/i,
]

export function shannonEntropy(value: string): number {
  const counts = new Map<string, number>()
  for (const char of value)
    counts.set(char, (counts.get(char) ?? 0) + 1)
  const length = [...value].length
  let entropy = 0
  for (const count of counts.values()) {
    const p = count / length
    entropy -= p * Math.log2(p)
  }
  return entropy
}

function isPlaceholder(value: string): boolean {
  return PLACEHOLDER.some(pattern => pattern.test(value))
}

function accepts(rule: SecretRule, secret: string): boolean {
  if (isPlaceholder(secret))
    return false
  if (rule.allow?.test(secret))
    return false
  return rule.entropy === undefined || shannonEntropy(secret) >= rule.entropy
}

function preview(secret: string): string {
  return `${secret.slice(0, Math.min(4, Math.floor(secret.length / 2)))}…`
}

function lineAt(lineStarts: number[], index: number): number {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (lineStarts[mid]! <= index)
      low = mid
    else
      high = mid - 1
  }
  return low + 1
}

function collect(text: string): Candidate[] {
  const lower = text.toLowerCase()
  const active = SECRET_RULES
    .map((rule, priority) => ({ rule, priority }))
    .filter(({ rule }) => rule.keywords.some(keyword => lower.includes(keyword)))
  const candidates: Candidate[] = []

  for (const { rule, priority } of active) {
    if (rule.kind !== 'token')
      continue
    for (const match of text.matchAll(rule.pattern)) {
      const secret = match[1] ?? match[0]
      if (!accepts(rule, secret))
        continue
      const start = match.indices?.[1]?.[0] ?? match.index
      candidates.push({
        rule,
        priority,
        start,
        end: start + secret.length,
        secret,
      })
    }
  }

  const assignments = active.filter(({ rule }) => rule.kind === 'assignment')
  if (assignments.length === 0)
    return candidates
  for (const match of text.matchAll(ASSIGNMENT)) {
    const [whole, key, value] = match as unknown as [string, string, string]
    const found = assignments.find(({ rule }) =>
      rule.kind === 'assignment'
      && rule.key.test(key)
      && !rule.ignoreKey?.test(key)
      && rule.value.test(value)
      && accepts(rule, value))
    if (!found)
      continue
    const start = match.index + whole.length - value.length
    candidates.push({
      ...found,
      start,
      end: start + value.length,
      secret: value,
    })
  }
  return candidates
}

export function scanForSecrets(text: string): SecretFinding[] {
  const candidates = collect(text).sort((a, b) => a.priority - b.priority || a.start - b.start)
  if (candidates.length === 0)
    return []

  const covered = new Uint8Array(text.length)
  const kept: Candidate[] = []
  for (const candidate of candidates) {
    if (covered.subarray(candidate.start, candidate.end).includes(1))
      continue
    covered.fill(1, candidate.start, candidate.end)
    kept.push(candidate)
  }
  kept.sort((a, b) => a.start - b.start)

  const lineStarts = [0]
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1))
    lineStarts.push(i + 1)

  return kept.map(({ rule, start, secret }) => ({
    rule: rule.id,
    description: rule.description,
    line: lineAt(lineStarts, start),
    preview: preview(secret),
  }))
}

const DESCRIBED_FINDINGS = 10

export function describeSecretFindings(findings: readonly SecretFinding[]): string {
  const more = findings.length - DESCRIBED_FINDINGS
  const list = findings
    .slice(0, DESCRIBED_FINDINGS)
    .map(finding => `line ${finding.line}: ${finding.description} (${finding.rule}, starts with "${finding.preview}")`)
    .join('; ')
    .concat(more > 0
      ? `; and ${more} more`
      : '')
  return `The text looks like it contains ${findings.length === 1
    ? 'a secret'
    : `${findings.length} secrets`}: ${list}. Kioku does not store secrets. Remove each value or replace it with a placeholder such as <token>, then try again.`
}
