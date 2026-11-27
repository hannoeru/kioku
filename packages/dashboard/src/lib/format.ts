const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' })

export function formatDateTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : dateTime.format(date)
}

export function formatDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime())
    ? iso
    : dateOnly.format(date)
}

export function formatEpochSeconds(seconds: number): string {
  return dateTime.format(new Date(seconds * 1000))
}

export function parseTags(text: string): string[] {
  return [
    ...new Set(text.split(/[\s,、]+/u).filter(Boolean)),
  ]
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
const relativeUnits: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
]

export function formatRelative(iso: string, now = Date.now()): string {
  const time = new Date(iso).getTime()
  if (Number.isNaN(time))
    return iso
  const seconds = Math.round((time - now) / 1000)
  const [unit, size] = relativeUnits.find(([, size]) => Math.abs(seconds) >= size) ?? ['second', 1]
  return relative.format(Math.round(seconds / size), unit)
}

const byteUnits = ['bytes', 'KB', 'MB', 'GB'] as const
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })

export function formatBytes(bytes: number): string {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < byteUnits.length - 1) {
    value /= 1024
    unit++
  }
  return `${decimal.format(value)} ${byteUnits[unit]}`
}

// A time in the time zone of the backup time, with the name of the zone, for example "Nov 28, 2026, 3:00 AM GMT+9".
export function formatInZone(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

// The backup time as the owner set it, for example "03:00 (Asia/Tokyo)".
export function formatBackupTime(settings: { backup_time: string, time_zone: string }): string {
  return `${settings.backup_time} (${settings.time_zone})`
}
