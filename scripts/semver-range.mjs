const versionPattern = /^v?([0xX*]|[1-9]\d*)(?:\.([0xX*]|[1-9]\d*))?(?:\.([0xX*]|[1-9]\d*))?(?:-[\w-]+(?:\.[\w-]+)*)?(?:\+[\w-]+(?:\.[\w-]+)*)?$/
const comparatorPattern = /^(<=|>=|[=<>^~])?(.*)$/
const zero = [0, 0, 0]

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

function next(version, index) {
  return version.map((part, i) => i < index
    ? part
    : i === index
      ? part + 1
      : 0)
}

function bounds(operator, text) {
  const match = versionPattern.exec(text)
  if (!match)
    return null

  const parts = match.slice(1, 4)
  const missing = parts.findIndex(part => part === undefined || /^[x*]$/i.test(part))
  const length = missing === -1
    ? 3
    : missing
  const version = parts.map((part, i) => i < length
    ? Number(part)
    : 0)
  if (!length) {
    return [
      zero,
      operator === '<' || operator === '>'
        ? zero
        : null,
    ]
  }

  const end = next(version, length - 1)
  switch (operator) {
    case '>': return [end, null]
    case '>=': return [version, null]
    case '<': return [zero, version]
    case '<=': return [zero, end]
    case '~': return [
      version,
      next(version, Math.min(1, length - 1)),
    ]
    case '^': {
      const firstNonZero = version.findIndex(part => part !== 0)
      const index = firstNonZero === -1
        ? length - 1
        : firstNonZero
      return [
        version,
        next(version, index),
      ]
    }
    default: return [version, end]
  }
}

export function parseRange(text) {
  const ranges = []
  for (const set of text.split('||')) {
    let lower = zero
    let upper = null
    const comparators = set.trim()
      .replace(/(\S+)\s+-\s+(\S+)/g, '>=$1 <=$2')
      .replace(/([=<>^~])\s+/g, '$1')
    for (const token of comparators.split(/\s+/)) {
      if (!token)
        continue
      const [, operator, version] = comparatorPattern.exec(token)
      const interval = bounds(operator, version)
      if (!interval)
        return null
      const [start, end] = interval
      if (compare(start, lower) > 0)
        lower = start
      if (end && (!upper || compare(end, upper) < 0))
        upper = end
    }
    if (!upper || compare(lower, upper) < 0)
      ranges.push([lower, upper])
  }
  return ranges
}

export function rangesIntersect(a, b) {
  return a.some(([start, end]) => b.some(([otherStart, otherEnd]) =>
    (!otherEnd || compare(start, otherEnd) < 0) && (!end || compare(otherStart, end) < 0),
  ))
}
