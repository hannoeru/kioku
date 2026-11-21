export interface ReadEntry {
  name: string
  madeBy: number
  externalAttributes: number
  flags: number
  method: number
  crc: number
  dosTime: number
  dosDate: number
  data: Uint8Array
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })

export function bitwiseCrc32(data: Uint8Array): number {
  let crc = ~0
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

export function readZip(bytes: Uint8Array): ReadEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = bytes.length - 22
  if (view.getUint32(end, true) !== 0x06054B50)
    throw new Error('no end of central directory record in the last 22 bytes')
  const count = view.getUint16(end + 10, true)
  const centralSize = view.getUint32(end + 12, true)
  const centralOffset = view.getUint32(end + 16, true)
  if (centralOffset + centralSize !== end)
    throw new Error('the central directory does not end at the end record')

  const entries: ReadEntry[] = []
  let at = centralOffset
  let expectedLocal = 0
  for (let index = 0; index < count; index++) {
    if (view.getUint32(at, true) !== 0x02014B50)
      throw new Error(`central header ${index} has a bad signature`)
    const madeBy = view.getUint16(at + 4, true)
    const flags = view.getUint16(at + 8, true)
    const method = view.getUint16(at + 10, true)
    const dosTime = view.getUint16(at + 12, true)
    const dosDate = view.getUint16(at + 14, true)
    const crc = view.getUint32(at + 16, true)
    const compressed = view.getUint32(at + 20, true)
    const size = view.getUint32(at + 24, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const externalAttributes = view.getUint32(at + 38, true)
    const local = view.getUint32(at + 42, true)
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength))
    at += 46 + nameLength + extraLength + commentLength

    if (local !== expectedLocal)
      throw new Error(`${name}: local header at ${local}, expected ${expectedLocal}`)
    if (view.getUint32(local, true) !== 0x04034B50)
      throw new Error(`${name}: local header has a bad signature`)
    const localName = decoder.decode(bytes.subarray(local + 30, local + 30 + view.getUint16(local + 26, true)))
    if (localName !== name || view.getUint16(local + 6, true) !== flags || view.getUint32(local + 14, true) !== crc || view.getUint32(local + 18, true) !== compressed || view.getUint32(local + 22, true) !== size)
      throw new Error(`${name}: local header does not match the central header`)
    if (compressed !== size)
      throw new Error(`${name}: a stored entry must have equal sizes`)
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const data = bytes.slice(start, start + size)
    if (bitwiseCrc32(data) !== crc)
      throw new Error(`${name}: CRC-32 does not match the data`)
    expectedLocal = start + size
    entries.push({
      name,
      madeBy,
      externalAttributes,
      flags,
      method,
      crc,
      dosTime,
      dosDate,
      data,
    })
  }
  if (expectedLocal !== centralOffset)
    throw new Error('the entries do not end where the central directory starts')
  return entries
}
