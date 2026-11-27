// The cron trigger fires at every quarter hour (cloudflare.config.ts). The backup time is also in quarter hours.
export const TICK_MS = 15 * 60_000
// More than the longest wait for the next run: after a change from UTC+14 to UTC-12, the next run can be 3 days and 2 hours away.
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

// The local date that a run at `at` claims, or null when no run is due. A run is due when the local time is at or after the
// backup time and the local date is after the date of the last run. Because each claimed date is later than the one before,
// two runs never have the same date, also after a change of the time or the time zone. On a day when the clocks skip the
// backup time, the run comes at the first time after it; on a day when the backup time occurs twice, the second one finds
// the date claimed.
export function dueDate(at: number, schedule: NightlySchedule, lastDate: string | null): string | null {
  const local = localTime(at, schedule.time_zone)
  return local.time >= schedule.backup_time && (lastDate === null || local.date > lastDate)
    ? local.date
    : null
}

// The first tick at or after `after` at which a run is due.
export function nextRun(after: number, schedule: NightlySchedule, lastDate: string | null): Date {
  const first = Math.ceil(after / TICK_MS) * TICK_MS
  for (let tick = 0; tick < SEARCH_TICKS; tick++) {
    const at = first + tick * TICK_MS
    if (dueDate(at, schedule, lastDate) !== null)
      return new Date(at)
  }
  throw new Error(`no nightly run is due in the ${SEARCH_TICKS} ticks after ${new Date(after).toISOString()}`)
}

// The first nightly run at or after `at`, when the job runs every night until then: the date of the last tick before `at`
// already ran when that tick was due.
export function firstRunFrom(at: number, schedule: NightlySchedule): Date {
  const tickBefore = Math.ceil(at / TICK_MS) * TICK_MS - TICK_MS
  return nextRun(at, schedule, dueDate(tickBefore, schedule, null))
}
