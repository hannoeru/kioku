export const TICK_MS = 15 * 60_000
/** More than the longest wait for the next run: after a change from UTC+14 to UTC-12, the next run can be 2 days and 2 hours away, or 3 days, 1 hour and 45 minutes if the backup time also moves to 23:45. https://github.com/hannoeru/kioku/blob/main/docs/backups.md */
const SEARCH_TICKS = (4 * 86_400_000) / TICK_MS

export interface NightlySchedule {
  backup_time: string
  time_zone: string
}

interface LocalTime {
  date: string
  time: string
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formatters.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatters.set(timeZone, format)
  }
  return format
}

export function localTime(at: number, timeZone: string): LocalTime {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(at).map(part => [part.type, part.value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

export function dueDate(at: number, schedule: NightlySchedule, lastDate: string | null): string | null {
  const local = localTime(at, schedule.time_zone)
  return local.time >= schedule.backup_time && (lastDate === null || local.date > lastDate)
    ? local.date
    : null
}

export function nextRun(after: number, schedule: NightlySchedule, lastDate: string | null): Date {
  const first = Math.ceil(after / TICK_MS) * TICK_MS
  for (let tick = 0; tick < SEARCH_TICKS; tick++) {
    const at = first + tick * TICK_MS
    if (dueDate(at, schedule, lastDate) !== null)
      return new Date(at)
  }
  throw new Error(`no nightly run is due in the ${SEARCH_TICKS} ticks after ${new Date(after).toISOString()}`)
}

export function firstRunFrom(at: number, schedule: NightlySchedule): Date {
  const tickBefore = Math.ceil(at / TICK_MS) * TICK_MS - TICK_MS
  return nextRun(at, schedule, dueDate(tickBefore, schedule, null))
}
