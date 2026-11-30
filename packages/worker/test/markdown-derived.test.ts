import { describe, expect, it } from 'vite-plus/test'
import { DERIVED_LIMITS, extractDerived } from '../src/markdown/derived'
import { applyDerivedInputSchema } from '../src/vault/inputs'
import { NOTE_BODY_MAX_BYTES } from '../src/vault/model'

describe('extractDerived observations', () => {
  it('reads `- [category] text #tag` list items with their tags', () => {
    const { observations } = extractDerived('- [reason] Serialized writes prevent lost updates #concurrency #do\n- [tradeoff] Vault size bounded by DO storage limits #limits\n')
    expect(observations).toEqual([
      {
        category: 'reason',
        text: 'Serialized writes prevent lost updates #concurrency #do',
        tags: ['concurrency', 'do'],
      },
      {
        category: 'tradeoff',
        text: 'Vault size bounded by DO storage limits #limits',
        tags: ['limits'],
      },
    ])
  })

  it('keeps a trailing (context) in the text', () => {
    const { observations } = extractDerived('- [decision] Selected bcrypt for passwords #security (based on OWASP audit)\n')
    expect(observations).toEqual([
      {
        category: 'decision',
        text: 'Selected bcrypt for passwords #security (based on OWASP audit)',
        tags: ['security'],
      },
    ])
  })

  it('splits joined tags like basic-memory does', () => {
    expect(extractDerived('- [tech] Uses SQLite #db#storage\n').observations[0]?.tags).toEqual(['db', 'storage'])
  })

  it('reads Japanese categories, text and tags', () => {
    expect(extractDerived('- [事実] 東京に住んでいる #生活\n').observations).toEqual([
      {
        category: '事実',
        text: '東京に住んでいる #生活',
        tags: ['生活'],
      },
    ])
  })

  it('ignores task list items, task-like markers and timestamps', () => {
    const body = '- [ ] open task\n- [x] done task\n- [X] done task\n- [-] cancelled\n- [?] question\n- [00:01:02] spoken line\n'
    expect(extractDerived(body).observations).toEqual([])
  })

  it('ignores a category line outside a list, in a blockquote and in a code block', () => {
    const body = '[fact] a paragraph\n\n> - [fact] a quoted callout\n\n```\n- [fact] in code\n```\n\n    - [fact] indented code\n'
    expect(extractDerived(body).observations).toEqual([])
  })

  it('does not read tags or a category from inline code', () => {
    expect(extractDerived('- [tool] run `git log #1` here\n').observations).toEqual([
      { category: 'tool', text: 'run `git log #1` here', tags: [] },
    ])
    expect(extractDerived('- `[fact] in code`\n').observations).toEqual([])
  })

  it('reads an observation in a nested list item', () => {
    expect(extractDerived('- parent\n  - [child] nested fact\n').observations).toEqual([
      { category: 'child', text: 'nested fact', tags: [] },
    ])
  })

  it('does not read a markdown link as an observation', () => {
    expect(extractDerived('- [docs](https://example.com)\n').observations).toEqual([])
  })
})

describe('extractDerived relations', () => {
  it('reads `- relation [[Target]]` list items', () => {
    const { links } = extractDerived('- relates_to [[Cloudflare Queues]]\n- part_of [[Kioku]]\n')
    expect(links).toEqual([
      { rel: 'relates_to', to_title: 'Cloudflare Queues', context: null },
      { rel: 'part_of', to_title: 'Kioku', context: null },
    ])
  })

  it('reads a parenthesized context and a quoted relation type', () => {
    const { links } = extractDerived('- works_at [[Y Combinator]] (co-founder)\n- "pairs well with" [[Dark Chocolate]]\n')
    expect(links).toEqual([
      { rel: 'works_at', to_title: 'Y Combinator', context: 'co-founder' },
      { rel: 'pairs well with', to_title: 'Dark Chocolate', context: null },
    ])
  })

  it('reads Japanese relation types and targets', () => {
    expect(extractDerived('- 関連 [[京都の家]]\n').links).toEqual([
      { rel: '関連', to_title: '京都の家', context: null },
    ])
  })

  it('treats a bare `- [[Target]]` and a list item with a prose tail as links_to', () => {
    const { links } = extractDerived('- [[Alpha]]\n- see [[Beta]] and [[Gamma]] for more\n')
    expect(links.map(link => [link.rel, link.to_title])).toEqual([
      ['links_to', 'Alpha'],
      ['links_to', 'Beta'],
      ['links_to', 'Gamma'],
    ])
  })

  it('reads an explicit relation inside a blockquote list', () => {
    expect(extractDerived('> - depends_on [[Schema]]\n').links).toEqual([
      { rel: 'depends_on', to_title: 'Schema', context: null },
    ])
  })
})

describe('extractDerived inline wikilinks', () => {
  it('reads prose wikilinks as links_to with the surrounding text as context', () => {
    const { links } = extractDerived('This builds on [[Core Design]] and uses [[Utility Functions]].\n')
    expect(links).toEqual([
      { rel: 'links_to', to_title: 'Core Design', context: 'This builds on [[Core Design]] and uses [[Utility Functions]].' },
      { rel: 'links_to', to_title: 'Utility Functions', context: 'This builds on [[Core Design]] and uses [[Utility Functions]].' },
    ])
  })

  it('reads Japanese targets in prose and headings', () => {
    const { links } = extractDerived('# [[記憶]]について\n\n東京で[[京都の家]]を思い出す。\n')
    expect(links.map(link => link.to_title)).toEqual(['記憶', '京都の家'])
  })

  it('links an aliased wikilink to its target', () => {
    expect(extractDerived('See [[Kioku Design|the design]].\n').links[0]?.to_title).toBe('Kioku Design')
  })

  it('reads wikilinks in tables and observations', () => {
    const { links, observations } = extractDerived('| a | b |\n| - | - |\n| [[Cell]] | x |\n\n- [idea] extend [[Search]]\n')
    expect(links.map(link => link.to_title)).toEqual(['Cell', 'Search'])
    expect(observations).toEqual([
      { category: 'idea', text: 'extend [[Search]]', tags: [] },
    ])
  })

  it('ignores wikilinks in fenced code, indented code, inline code and escaped brackets', () => {
    const body = '```md\n[[Fenced]]\n- rel [[Fenced Rel]]\n```\n\n    [[Indented]]\n\nuse `[[Inline]]` or \\[[Escaped]] but [[Real]]\n\n- rel `[[Code]]`\n'
    expect(extractDerived(body).links.map(link => link.to_title)).toEqual(['Real'])
  })

  it('reports each relation and target once', () => {
    expect(extractDerived('[[A]] and [[A]] again\n\n- rel [[A]]\n- rel [[A]]\n').links).toHaveLength(2)
  })

  it('cuts a long context to the text around the link', () => {
    const body = `${'x'.repeat(300)} [[Target]] ${'y'.repeat(300)}\n`
    const context = extractDerived(body).links[0]?.context ?? ''
    expect(context.length).toBeLessThanOrEqual(240)
    expect(context).toContain('[[Target]]')
  })

  it('joins continuation lines into one context', () => {
    expect(extractDerived('first line\nsecond [[Link]] line\n').links[0]?.context).toBe('first line second [[Link]] line')
  })

  it('gives each link the joined text up to 100 characters before it and 140 from its start, in a quoted block with many links', () => {
    const join = (text: string) => text.replace(/\n[\t >]*/g, ' ').replace(/\s+/g, ' ').trim()
    const lines = Array.from({ length: 40 }, (_, i) => `${i % 3 === 0
      ? '  '
      : ''}word${i}\t [[T${i}]]  ${'z'.repeat(i * 7 % 30)}`)
    const raw = lines.join('\n> ')
    const { links } = extractDerived(`> ${raw}\n`)
    expect(links).toHaveLength(40)
    const text = join(raw)
    for (const [i, link] of links.entries()) {
      const offset = join(raw.slice(0, raw.indexOf(`[[T${i}]]`))).length
      expect(link.context).toBe(text.slice(Math.max(0, offset - 100), offset + 140).trim())
    }
  })
})

describe('extractDerived on a full note', () => {
  it('reads the design note example', () => {
    const body = 'One SQLite Durable Object per vault holds notes, FTS and links.\n\n- [reason] Serialized writes prevent lost updates from parallel agents\n- [tradeoff] Vault size bounded by DO storage limits #limits\n- relates_to [[Cloudflare Queues]]\n- part_of [[Kioku]]\n'
    expect(extractDerived(body)).toEqual({
      observations: [
        { category: 'reason', text: 'Serialized writes prevent lost updates from parallel agents', tags: [] },
        {
          category: 'tradeoff',
          text: 'Vault size bounded by DO storage limits #limits',
          tags: ['limits'],
        },
      ],
      links: [
        { rel: 'relates_to', to_title: 'Cloudflare Queues', context: null },
        { rel: 'part_of', to_title: 'Kioku', context: null },
      ],
    })
  })

  it('returns nothing for an empty body', () => {
    expect(extractDerived('')).toEqual({ observations: [], links: [] })
  })
})

describe('extractDerived limits', () => {
  const valid = (body: string) => {
    const derived = extractDerived(body)
    expect(applyDerivedInputSchema.safeParse({ noteId: '01JDZ8K4M2QX7V3T9N6B5R1C0A', version: 1, ...derived }).error).toBeUndefined()
    return derived
  }

  it('keeps at most the item limit of distinct tags on one observation of a body under the body limit', () => {
    const body = `- [c] x #${Array.from({ length: DERIVED_LIMITS.items + 1 }, (_, i) => i.toString(36)).join('#')}`
    expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(NOTE_BODY_MAX_BYTES)
    const [observation] = valid(body).observations
    expect(observation?.tags).toHaveLength(DERIVED_LIMITS.items)
  })

  it('skips an observation whose text is longer than the text limit, which a collection file can hold', () => {
    const long = 'a '.repeat(DERIVED_LIMITS.text)
    expect(valid(`- [c] ${long}\n- [c] short\n`).observations).toEqual([
      { category: 'c', text: 'short', tags: [] },
    ])
  })

  it('keeps at most the item limit of distinct links', () => {
    const links = Array.from({ length: DERIVED_LIMITS.items + 1 }, (_, i) => `[[${i.toString(36)}]]`).join(' ')
    expect(valid(links).links).toHaveLength(DERIVED_LIMITS.items)
  })

  it('reads a body-size line of 2,800 links in well under a second', () => {
    const line = Array.from({ length: 2800 }, (_, i) => `[[n${i}]] words to pad`).join(' ')
    expect(new TextEncoder().encode(line).byteLength).toBeLessThanOrEqual(NOTE_BODY_MAX_BYTES)
    // The fastest of at most 3 runs, because the load of a shared machine can make one run take seconds.
    let fastest = Infinity
    for (let run = 0; run < 3 && fastest >= 500; run++) {
      const started = performance.now()
      expect(extractDerived(line).links).toHaveLength(2800)
      fastest = Math.min(fastest, performance.now() - started)
    }
    expect(fastest).toBeLessThan(500)
  })

  it('skips a category, tag, relation type or link target longer than the label limit, and an empty category', () => {
    const long = 'a'.repeat(DERIVED_LIMITS.label + 1)
    const derived = valid([
      `- [${long}] too long a category`,
      `- [c] x #${long} #ok`,
      `- ${long} [[Target]]`,
      `- [[${long}]]`,
      '- part_of [[Target]]',
      '- [  ] empty category',
    ].join('\n'))
    expect(derived.observations).toEqual([
      {
        category: 'c',
        text: `x #${long} #ok`,
        tags: ['ok'],
      },
    ])
    expect(derived.links.map(link => link.to_title)).toEqual(['Target'])
  })
})
