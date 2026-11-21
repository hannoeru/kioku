import type { PropType, VNodeChild } from 'vue'
import type { Note } from '../../api/types'
import type { MdNode } from '../../lib/markdown'
import { computed, defineComponent, h } from 'vue'
import { RouterLink } from 'vue-router'
import { observationCategory, parseMarkdown, safeHref, splitWikilinks } from '../../lib/markdown'

type OutgoingLink = NonNullable<Note['links']>['outgoing'][number]
type Align = 'left' | 'right' | 'center' | null | undefined

export default defineComponent({
  name: 'MarkdownBody',
  props: {
    body: { type: String, required: true },
    vault: { type: String, required: true },
    links: {
      type: Array as PropType<OutgoingLink[]>,
      default: () => [],
    },
  },
  setup(props) {
    const tree = computed(() => parseMarkdown(props.body))
    const targets = computed(() => {
      const map = new Map<string, string>()
      for (const link of props.links) {
        if (link.to_id)
          map.set(link.to_title.toLowerCase(), link.to_id)
      }
      return map
    })

    function text(value: string): VNodeChild[] {
      return splitWikilinks(value).map((piece) => {
        if (piece.kind === 'text')
          return piece.text
        const id = targets.value.get(piece.target.toLowerCase())
        return id
          ? h(RouterLink, {
              class: 'wikilink',
              to: {
                name: 'note',
                params: { vault: props.vault, id },
              },
            }, () => piece.label)
          : h('span', { class: 'wikilink wikilink-unresolved', title: `No note is named "${piece.target}"` }, piece.label)
      })
    }

    function children(node: { children: MdNode[] }): VNodeChild[] {
      return node.children.map(render)
    }

    function listItem(node: Extract<MdNode, { type: 'listItem' }>): VNodeChild {
      if (typeof node.checked === 'boolean') {
        return h('li', { class: 'task' }, [
          h('input', {
            'type': 'checkbox',
            'checked': node.checked,
            'disabled': true,
            'aria-label': node.checked ? 'Done' : 'Not done',
          }),
          ...children(node),
        ])
      }
      const [first, ...rest] = node.children
      const lead = first?.type === 'paragraph'
        ? first.children[0]
        : undefined
      const observation = lead?.type === 'text'
        ? observationCategory(lead.value)
        : undefined
      if (first?.type !== 'paragraph' || !observation)
        return h('li', children(node))
      return h('li', { class: 'observation' }, [
        h('p', [
          h('span', { class: 'observation-category' }, observation.category),
          h('span', [
            ...text(observation.rest),
            ...first.children.slice(1).map(render),
          ]),
        ]),
        ...rest.map(render),
      ])
    }

    function table(node: Extract<MdNode, { type: 'table' }>): VNodeChild {
      const align = (index: number): Align => node.align?.[index]
      const cells = (row: (typeof node.children)[number], tag: 'th' | 'td') =>
        row.children.map((cell, index) => h(tag, {
          style: align(index)
            ? {
                textAlign: align(index),
              }
            : undefined,
        }, children(cell)))
      const [head, ...body] = node.children
      return h('div', { class: 'table-scroll' }, h('table', [
        head
          ? h('thead', h('tr', cells(head, 'th')))
          : null,
        h('tbody', body.map(row => h('tr', cells(row, 'td')))),
      ]))
    }

    function render(node: MdNode): VNodeChild {
      switch (node.type) {
        case 'root':
          return children(node)
        case 'paragraph':
          return h('p', children(node))
        case 'heading':
          return h(`h${Math.min(node.depth + 1, 6)}`, children(node))
        case 'text':
          return text(node.value)
        case 'emphasis':
          return h('em', children(node))
        case 'strong':
          return h('strong', children(node))
        case 'delete':
          return h('del', children(node))
        case 'inlineCode':
          return h('code', node.value)
        case 'code':
          return h('pre', h('code', { 'data-lang': node.lang ?? undefined }, node.value))
        case 'blockquote':
          return h('blockquote', children(node))
        case 'list':
          return node.ordered
            ? h('ol', { start: node.start ?? undefined }, children(node))
            : h('ul', children(node))
        case 'listItem':
          return listItem(node)
        case 'thematicBreak':
          return h('hr')
        case 'break':
          return h('br')
        case 'link': {
          const href = safeHref(node.url)
          return href
            ? h('a', { href, rel: 'noopener noreferrer nofollow', target: '_blank' }, children(node))
            : h('span', { class: 'link-blocked', title: 'This link was not opened because it is not a web or mail address' }, children(node))
        }
        case 'image': {
          const href = safeHref(node.url)
          const label = `Image: ${node.alt || node.url}`
          return href
            ? h('a', { href, rel: 'noopener noreferrer nofollow', target: '_blank' }, label)
            : h('span', label)
        }
        case 'html':
          return h('code', { class: 'raw-html' }, node.value)
        case 'table':
          return table(node)
        case 'tableRow':
        case 'tableCell':
          return children(node)
        case 'linkReference':
        case 'footnoteDefinition':
          return h('span', children(node))
        case 'imageReference':
          return h('span', `Image: ${node.alt ?? node.identifier}`)
        case 'footnoteReference':
          return h('sup', `[${node.label ?? node.identifier}]`)
        case 'definition':
          return null
        default:
          return 'value' in node && typeof node.value === 'string'
            ? node.value
            : null
      }
    }

    return () => h('div', { class: 'note-body' }, [
      render(tree.value),
    ])
  },
})
