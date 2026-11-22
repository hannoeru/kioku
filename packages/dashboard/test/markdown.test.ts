import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import MarkdownBody from '../src/components/notes/MarkdownBody'
import { otherId } from './fixtures'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    {
      path: '/vaults/:vault/notes/:id',
      name: 'note',
      component: { template: '<div />' },
    },
  ],
})

function render(body: string, links: { rel: string, to_id: string | null, to_title: string, to_path: string | null, context: string | null }[] = []) {
  return mount(MarkdownBody, {
    props: { body, vault: 'personal', links },
    global: {
      plugins: [router],
    },
  })
}

describe('markdownBody', () => {
  it('shows raw HTML from the note as text and never as elements', () => {
    const wrapper = render('<img src="x" onerror="alert(1)">\n\nHi <script>alert(2)</script> there')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('<img src="x" onerror="alert(1)">')
    expect(wrapper.text()).toContain('<script>')
  })

  it('opens only web and mail links, and blocks javascript: links', () => {
    const wrapper = render('[docs](https://example.com/a) [bad](javascript:alert(1)) [mail](mailto:me@example.com)')
    const hrefs = wrapper.findAll('a').map(link => link.attributes('href'))
    expect(hrefs).toEqual(['https://example.com/a', 'mailto:me@example.com'])
    expect(wrapper.find('.link-blocked').text()).toBe('bad')
    expect(wrapper.find('a').attributes('rel')).toContain('noopener')
  })

  it('shows images as links and never loads them', () => {
    const wrapper = render('![tracker](https://example.com/pixel.png)')
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('a').text()).toBe('Image: tracker')
  })

  it('links a resolved wikilink to the target note and marks an unresolved one', () => {
    const wrapper = render('See [[Vault design|the design]] and [[未作成のノート]].', [
      {
        rel: 'links_to',
        to_id: otherId,
        to_title: 'Vault design',
        to_path: 'vault-design',
        context: null,
      },
      {
        rel: 'links_to',
        to_id: null,
        to_title: '未作成のノート',
        to_path: null,
        context: null,
      },
    ])
    const link = wrapper.find('a.wikilink')
    expect(link.text()).toBe('the design')
    expect(link.attributes('href')).toBe(`/vaults/personal/notes/${otherId}`)
    expect(wrapper.find('.wikilink-unresolved').text()).toBe('未作成のノート')
  })

  it('shows the category of an observation line apart from its text', () => {
    const wrapper = render('- [decision] 記憶は Durable Object に置く #kioku\n- plain item')
    expect(wrapper.find('.observation-category').text()).toBe('decision')
    expect(wrapper.find('li.observation').text()).toContain('記憶は Durable Object に置く #kioku')
    expect(wrapper.findAll('li')[1]!.classes()).not.toContain('observation')
  })

  it('renders GitHub tables and task lists', () => {
    const wrapper = render('| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] open')
    expect(wrapper.findAll('td').map(cell => cell.text())).toEqual(['1', '2'])
    const boxes = wrapper.findAll('input[type="checkbox"]')
    expect(boxes.map(box => (box.element as HTMLInputElement).checked)).toEqual([true, false])
  })
})
