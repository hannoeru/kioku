import { describe, expect, it } from 'vite-plus/test'
import { parsePublicOrigin } from '../src/origin.ts'
import { Masker } from '../src/session.ts'

describe('parsePublicOrigin', () => {
  it.each([
    ['https://kioku.example.com', 'https://kioku.example.com'],
    ['https://kioku.example.com/', 'https://kioku.example.com'],
    ['https://kioku.sub.workers.dev', 'https://kioku.sub.workers.dev'],
    ['http://localhost:8788', 'http://localhost:8788'],
    ['http://127.0.0.2:8788', 'http://127.0.0.2:8788'],
    ['http://[::1]:8788', 'http://[::1]:8788'],
  ])('accepts %s as %s, like cloudflare.config.ts', (value, origin) => {
    expect(parsePublicOrigin(value)).toBe(origin)
  })

  it.each([
    'http://kioku.example.com',
    'https://kioku.example.com/path',
    'https://kioku.example.com/?q=1',
    'https://kioku.example.com/#x',
    'https://user:pw@kioku.example.com',
    'kioku.example.com',
    'not a url',
  ])('refuses %s', (value) => {
    expect(() => parsePublicOrigin(value)).toThrow(/https origin with no path/)
  })
})

describe('masker', () => {
  it('replaces every registered secret', () => {
    const masker = new Masker()
    masker.add('s3cret')
    masker.add('')
    expect(masker.apply('a s3cret and s3cret again')).toBe('a *** and *** again')
  })
})
