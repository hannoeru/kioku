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
