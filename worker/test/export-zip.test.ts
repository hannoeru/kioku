import type { ZipEntry } from '../src/api/zip'
import { describe, expect, it } from 'vitest'
import { crc32, zipStream } from '../src/api/zip'
import { bitwiseCrc32, readZip } from './fixtures/zip'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const modified = new Date('2026-11-21T09:30:44Z')

async function* fromArray(entries: ZipEntry[]): AsyncGenerator<ZipEntry> {
  yield* entries
}

async function zipBytes(entries: ZipEntry[]): Promise<Uint8Array> {
  return new Uint8Array(await new Response(zipStream(fromArray(entries))).arrayBuffer())
}

describe('zip writer', () => {
  it('computes the standard CRC-32 check value and agrees with a bitwise CRC', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xCBF43926)
    expect(crc32(new Uint8Array())).toBe(0)
    const random = crypto.getRandomValues(new Uint8Array(4096))
    expect(crc32(random)).toBe(bitwiseCrc32(random))
  })

  it('writes stored entries with UTF-8 names that a reader gets back byte for byte, Japanese paths included', async () => {
    const files = [
      {
        name: 'notes/personal/fact/kioku.md',
        data: encoder.encode('---\nid: 1\n---\n\nKioku keeps notes.\n'),
        modified,
      },
      {
        name: 'notes/personal/メモ/日本語のノート.md',
        data: encoder.encode('記憶は Durable Object にあります。'),
        modified,
      },
      {
        name: 'empty.txt',
        data: new Uint8Array(),
        modified,
      },
    ]

    const entries = readZip(await zipBytes(files))

    expect(entries.map(entry => entry.name)).toEqual(files.map(file => file.name))
    for (const [index, entry] of entries.entries()) {
      expect(entry.method, 'STORE').toBe(0)
      expect(entry.flags & 0x0800, 'UTF-8 name flag').toBe(0x0800)
      expect(entry.madeBy >> 8, 'Unix host, so Info-ZIP unzip keeps the UTF-8 name bytes').toBe(3)
      expect((entry.externalAttributes >>> 16).toString(8), 'regular file, mode 644').toBe('100644')
      expect(entry.crc).toBe(crc32(files[index]!.data))
      expect(entry.data).toEqual(files[index]!.data)
    }
    expect(decoder.decode(entries[1]!.data)).toBe('記憶は Durable Object にあります。')
  })

  it('stores the modification time as an MS-DOS UTC date and time with 2-second precision', async () => {
    const [entry] = readZip(await zipBytes([
      {
        name: 'a.md',
        data: encoder.encode('a'),
        modified,
      },
    ]))

    expect(entry!.dosDate).toBe(((2026 - 1980) << 9) | (11 << 5) | 21)
    expect(entry!.dosTime).toBe((9 << 11) | (30 << 5) | 22)
  })

  it('writes an empty archive as only the end of central directory record', async () => {
    const bytes = await zipBytes([])

    expect(bytes.length).toBe(22)
    expect(readZip(bytes)).toEqual([])
  })

  it('sends each entry before the source yields the next one, so the vault never sits in memory as one zip', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    async function* slow(): AsyncGenerator<ZipEntry> {
      yield {
        name: 'first.md',
        data: encoder.encode('first'),
        modified,
      }
      await gate
      yield {
        name: 'second.md',
        data: encoder.encode('second'),
        modified,
      }
    }
    const reader = zipStream(slow()).getReader()

    const header = await reader.read()
    const data = await reader.read()

    expect(decoder.decode(header.value!.subarray(30))).toBe('first.md')
    expect(decoder.decode(data.value)).toBe('first')
    release()
    const chunks: Uint8Array[] = [header.value!, data.value!]
    for (let next = await reader.read(); !next.done; next = await reader.read())
      chunks.push(next.value)
    expect(readZip(new Uint8Array(await new Blob(chunks).arrayBuffer())).map(entry => entry.name)).toEqual(['first.md', 'second.md'])
  })
})
