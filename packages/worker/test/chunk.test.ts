import { describe, expect, it } from 'vite-plus/test'
import { CHUNK_MAX_TOKENS, chunkBody, embeddingText, estimateTokens } from '../src/semantic/chunk'

function section(heading: string, sentence: string, tokens: number): string {
  const sentences: string[] = []
  while (estimateTokens(sentences.join(' ')) < tokens)
    sentences.push(sentence)
  return `## ${heading}\n\n${sentences.join(' ')}`
}

describe('estimateTokens', () => {
  it('counts one token per CJK character and one per four other characters', () => {
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('東京の天気')).toBe(5)
    expect(estimateTokens('Tokyo 東京')).toBe(2 + 2)
  })
})

// The body lines of a chunk, joined and trimmed.
function bodyText(body: string, { lines: [from, to] }: { lines: [number, number] }): string {
  return body.split('\n').slice(from, to).join('\n').trim()
}

describe('chunkBody', () => {
  it('keeps a short note as one chunk with the body text unchanged', () => {
    expect(chunkBody('One DO per vault.\n\n- [reason] Serialized writes')).toEqual([
      {
        idx: 0,
        text: 'One DO per vault.\n\n- [reason] Serialized writes',
        lines: [0, 3],
      },
    ])
  })

  it('gives a note with an empty body one empty chunk, so the title alone is embedded', () => {
    expect(chunkBody('  \n')).toEqual([
      {
        idx: 0,
        text: '',
        lines: [0, 1],
      },
    ])
    expect(embeddingText('Only a title', '')).toBe('Only a title')
  })

  it('prefixes the title to the chunk text with one blank line', () => {
    expect(embeddingText('Kioku', 'One DO per vault.')).toBe('Kioku\n\nOne DO per vault.')
  })

  it('starts a new chunk at a heading once the current chunk has reached the minimum size', () => {
    const a = section('Storage', 'The vault Durable Object keeps notes in SQLite.', 500)
    const b = section('Search', 'Keyword search uses FTS5 with two tokenizers.', 500)
    const chunks = chunkBody(`${a}\n\n${b}`)
    expect(chunks.map(chunk => chunk.text)).toEqual([a, b])
    expect(chunks.map(chunk => bodyText(`${a}\n\n${b}`, chunk))).toEqual([a, b])
  })

  it('gives each chunk the body lines where it starts and ends, also when the chunk text joins pieces differently', () => {
    const a = section('Day 1', 'Plain words fill this section.', 500)
    const b = section('Day 2', 'More plain words.', 500)
    const body = `${a}\n\n\n\n${b}\n### Decisions\nShip it.`
    const chunks = chunkBody(body)
    expect(chunks.map(chunk => chunk.lines)).toEqual([
      [0, 3],
      [6, 9],
      [9, 11],
    ])
    expect(chunks.map(chunk => bodyText(body, chunk))).toEqual([a, b, '### Decisions\nShip it.'])
  })

  it('merges small sections into one chunk', () => {
    const body = '## A\n\nFirst.\n\n## B\n\nSecond.\n\n## C\n\nThird.'
    expect(chunkBody(body)).toEqual([
      {
        idx: 0,
        text: body,
        lines: [0, 11],
      },
    ])
  })

  it('does not split at a heading inside a fenced code block', () => {
    const filler = 'Plain words fill this paragraph to reach the size. '.repeat(120).trim()
    const body = `${filler}\n\n\`\`\`md\n# not a heading\n\`\`\``
    const chunks = chunkBody(body)
    expect(chunks.some(chunk => chunk.text.startsWith('# not a heading'))).toBe(false)
  })

  it('splits a long section at paragraphs, and every chunk stays within the maximum', () => {
    const paragraphs = Array.from({ length: 12 }, (_, i) => `Paragraph ${i}. ${'Cloudflare Queues retry failed index jobs. '.repeat(30).trim()}`)
    const body = `## Indexer\n\n${paragraphs.join('\n\n')}`
    const chunks = chunkBody(body)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks)
      expect(estimateTokens(chunk.text)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
    expect(chunks.map(chunk => chunk.text).join('\n\n')).toBe(body)
    expect(chunks.map(chunk => bodyText(body, chunk))).toEqual(chunks.map(chunk => chunk.text))
    for (const chunk of chunks.slice(1))
      expect(chunk.text).toMatch(/^Paragraph \d+\./u)
  })

  it('splits one long paragraph at sentence ends, without losing text', () => {
    const paragraph = 'The consumer embeds only changed chunks. '.repeat(200).trim()
    const chunks = chunkBody(paragraph)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(estimateTokens(chunk.text)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
      expect(chunk.text).toMatch(/^The consumer.*chunks\.$/u)
    }
    expect(chunks.map(chunk => chunk.text).join(' ')).toBe(paragraph)
    expect(chunks.every(chunk => chunk.lines[0] === 0 && chunk.lines[1] === 1)).toBe(true)
  })

  it('gives a sentence chunk the line where its first character is', () => {
    const paragraph = Array.from({ length: 200 }, (_, i) => `Line ${i} ends here.`).join('\n')
    const chunks = chunkBody(paragraph)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.map(chunk => bodyText(paragraph, chunk))).toEqual(chunks.map(chunk => chunk.text))
  })

  it('splits Japanese text without spaces at 。 and keeps each chunk within the maximum', () => {
    const paragraph = '記憶はボールトごとに一つの Durable Object に保存される。'.repeat(60)
    const chunks = chunkBody(`# 設計\n\n${paragraph}`)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(estimateTokens(chunk.text)).toBeLessThanOrEqual(CHUNK_MAX_TOKENS)
      expect(chunk.text.endsWith('。')).toBe(true)
    }
    expect(chunks.map(chunk => chunk.text).join('')).toBe(`# 設計\n\n${paragraph}`)
  })

  it('cuts a run of text with no sentence end at the maximum size', () => {
    const run = '東'.repeat(CHUNK_MAX_TOKENS * 2 + 10)
    expect(chunkBody(run).map(chunk => chunk.text.length)).toEqual([CHUNK_MAX_TOKENS, CHUNK_MAX_TOKENS, 10])
  })

  it('gives the same chunks for the same note every time', () => {
    const body = `${section('A', 'Same input, same chunk texts.', 700)}\n\n${section('B', '同じ入力なら同じチャンク。', 700)}`
    expect(chunkBody(body)).toEqual(chunkBody(body))
  })
})
