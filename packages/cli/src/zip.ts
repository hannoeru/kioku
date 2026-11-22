import { inflateRawSync } from 'node:zlib'

export interface ZipFile {
  name: string
  data: Uint8Array | 'too large'
}

const END_OF_CENTRAL_DIRECTORY = 0x06054B50
const CENTRAL_HEADER = 0x02014B50
const LOCAL_HEADER = 0x04034B50
const MAX_COMMENT = 0xFFFF
const STORE = 0
const DEFLATE = 8

const decoder = new TextDecoder()

function endRecord(view: DataView): number {
  const last = view.byteLength - 22
  for (let at = last; at >= Math.max(0, last - MAX_COMMENT); at--) {
    if (view.getUint32(at, true) === END_OF_CENTRAL_DIRECTORY)
      return at
  }
  throw new Error('the file is not a zip: it has no end of central directory record')
}

function inflateAtMost(raw: Uint8Array, maxBytes: number): Uint8Array | 'too large' {
  try {
    return new Uint8Array(inflateRawSync(raw, { maxOutputLength: maxBytes }))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      return 'too large'
    throw error
  }
}

export function readZip(bytes: Uint8Array, maxInflatedBytes: number): ZipFile[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = endRecord(view)
  const count = view.getUint16(end + 10, true)
  let at = view.getUint32(end + 16, true)
  const files: ZipFile[] = []
  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== CENTRAL_HEADER)
      throw new Error(`zip entry ${index} has a bad central header`)
    const method = view.getUint16(at + 10, true)
    const compressed = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/'))
      continue
    if (view.getUint32(local, true) !== LOCAL_HEADER)
      throw new Error(`${name}: bad local header`)
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const raw = bytes.subarray(start, start + compressed)
    if (method === STORE) {
      files.push({ name, data: raw })
    }
    else if (method === DEFLATE) {
      files.push({
        name,
        data: inflateAtMost(raw, maxInflatedBytes),
      })
    }
    else {
      throw new Error(`${name}: zip compression method ${method} is not supported; use store or deflate`)
    }
  }
  return files
}
