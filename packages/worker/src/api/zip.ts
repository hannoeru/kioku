export interface ZipEntry {
  name: string
  data: Uint8Array
  modified: Date
}

const LOCAL_HEADER = 0x04034B50
const CENTRAL_HEADER = 0x02014B50
const END_OF_CENTRAL_DIRECTORY = 0x06054B50
const VERSION = 20
/** Host 3 (Unix): Info-ZIP unzip translates names of MS-DOS host entries from a DOS code page and ignores the UTF-8 flag. https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT */
const VERSION_MADE_BY = (3 << 8) | VERSION
const REGULAR_FILE_644 = 0o100644 << 16 >>> 0
const UTF8_NAMES = 0x0800
const STORE = 0
const MAX_ENTRIES = 0xFFFF
const MAX_OFFSET = 0xFFFFFFFF

const encoder = new TextEncoder()

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) {
    c = c & 1
      ? 0xEDB88320 ^ (c >>> 1)
      : c >>> 1
  }
  return c >>> 0
})

export function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < data.length; i++)
    crc = crcTable[(crc ^ data[i]!) & 0xFF]! ^ (crc >>> 8)
  return (crc ^ 0xFFFFFFFF) >>> 0
}

function dosTime(date: Date): { time: number, date: number } {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107)
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  }
}

interface Written {
  name: Uint8Array
  crc: number
  size: number
  time: { time: number, date: number }
  offset: number
}

function localHeader(entry: Written): Uint8Array {
  const bytes = new Uint8Array(30 + entry.name.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, LOCAL_HEADER, true)
  view.setUint16(4, VERSION, true)
  view.setUint16(6, UTF8_NAMES, true)
  view.setUint16(8, STORE, true)
  view.setUint16(10, entry.time.time, true)
  view.setUint16(12, entry.time.date, true)
  view.setUint32(14, entry.crc, true)
  view.setUint32(18, entry.size, true)
  view.setUint32(22, entry.size, true)
  view.setUint16(26, entry.name.length, true)
  view.setUint16(28, 0, true)
  bytes.set(entry.name, 30)
  return bytes
}

function centralHeader(entry: Written): Uint8Array {
  const bytes = new Uint8Array(46 + entry.name.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, CENTRAL_HEADER, true)
  view.setUint16(4, VERSION_MADE_BY, true)
  view.setUint16(6, VERSION, true)
  view.setUint16(8, UTF8_NAMES, true)
  view.setUint16(10, STORE, true)
  view.setUint16(12, entry.time.time, true)
  view.setUint16(14, entry.time.date, true)
  view.setUint32(16, entry.crc, true)
  view.setUint32(20, entry.size, true)
  view.setUint32(24, entry.size, true)
  view.setUint16(28, entry.name.length, true)
  view.setUint32(38, REGULAR_FILE_644, true)
  view.setUint32(42, entry.offset, true)
  bytes.set(entry.name, 46)
  return bytes
}

function endOfCentralDirectory(count: number, size: number, offset: number): Uint8Array {
  const bytes = new Uint8Array(22)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, END_OF_CENTRAL_DIRECTORY, true)
  view.setUint16(8, count, true)
  view.setUint16(10, count, true)
  view.setUint32(12, size, true)
  view.setUint32(16, offset, true)
  return bytes
}

export function zipStream(entries: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  const iterator = entries[Symbol.asyncIterator]()
  const written: Written[] = []
  let offset = 0

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next()
      if (next.done) {
        const central = written.map(centralHeader)
        const size = central.reduce((sum, header) => sum + header.length, 0)
        if (offset + size > MAX_OFFSET)
          throw new Error('the zip is larger than 4 GiB, which needs ZIP64')
        for (const header of central)
          controller.enqueue(header)
        controller.enqueue(endOfCentralDirectory(written.length, size, offset))
        controller.close()
        return
      }
      if (written.length === MAX_ENTRIES)
        throw new Error(`the zip has more than ${MAX_ENTRIES} entries, which needs ZIP64`)
      const { name, data, modified } = next.value
      const entry: Written = {
        name: encoder.encode(name),
        crc: crc32(data),
        size: data.length,
        time: dosTime(modified),
        offset,
      }
      const header = localHeader(entry)
      offset += header.length + data.length
      if (offset > MAX_OFFSET)
        throw new Error('the zip is larger than 4 GiB, which needs ZIP64')
      written.push(entry)
      controller.enqueue(header)
      controller.enqueue(data)
    },
    async cancel(reason) {
      await iterator.return?.(reason)
    },
  })
}
