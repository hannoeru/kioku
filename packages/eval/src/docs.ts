export const RESULTS_START = '<!-- eval:results -->'
export const RESULTS_END = '<!-- /eval:results -->'

export function replaceResults(doc: string, report: Record<string, string>): string {
  const start = doc.indexOf(RESULTS_START)
  const end = doc.indexOf(RESULTS_END)
  if (start < 0 || end < start)
    throw new Error(`the doc has no ${RESULTS_START} ... ${RESULTS_END} block`)
  const sections = [
    ['Recall@5 and MRR by query kind', report.modes],
    ['Held-out queries: hybrid and typed', report.heldOut],
    ['Negative queries (no relevant note)', report.negative],
    ['Duplicate detection (similar_meaning)', report.dedup],
  ].filter((section): section is [string, string] => section[1] !== undefined)
  const body = sections.map(([title, table]) => `### ${title}\n\n${table}`).join('\n\n')
  return `${doc.slice(0, start + RESULTS_START.length)}\n\n${body}\n\n${doc.slice(end)}`
}
