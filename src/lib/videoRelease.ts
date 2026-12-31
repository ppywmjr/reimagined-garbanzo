/**
 * Drip-release scheduling helpers.
 *
 * A "cohort" starts on a fixed date (early buyers) or on the purchase date
 * (late buyers). One video per day is released per cohort, in course-video
 * `position` order (position 1 = day 0 of the cohort).
 *
 * All day boundaries are computed in the **Europe/London** timezone: "day N"
 * begins at London midnight on cohort-start-day + N. Cohort start dates are
 * stored as real UTC instants anchored to London midnight (see
 * `londonMidnightUtc`), and day arithmetic uses London *calendar dates* so
 * DST transitions (GMT ↔ BST) can never shift a boundary by an hour.
 *
 * Everything here is a pure function of its inputs — no database, no clock —
 * so it is trivially unit-testable.
 */

const LONDON_TZ = 'Europe/London'

/** A London calendar date, split into its components. */
export interface LondonDateParts {
  year: number
  month: number // 1-12
  day: number // 1-31
}

/**
 * Formats an instant as a `YYYY-MM-DD` string in the Europe/London timezone.
 */
export function londonDateString(date: Date): string {
  const parts = londonDateParts(date)
  const mm = String(parts.month).padStart(2, '0')
  const dd = String(parts.day).padStart(2, '0')
  return `${parts.year}-${mm}-${dd}`
}

/**
 * Splits an instant into its Europe/London calendar-date components using
 * `Intl` (the only dependency-free, IANA-correct way to do this in Node).
 */
export function londonDateParts(date: Date): LondonDateParts {
  // en-GB with numeric options yields a stable, parseable format regardless
  // of locale data differences. The requested parts are always produced for
  // this fixed format, so a plain type→value lookup suffices.
  const formatted = new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const parts = Object.fromEntries(formatted.map((p) => [p.type, p.value]))
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
  }
}

/**
 * Returns the minutes offset of Europe/London from UTC at the given instant
 * (e.g. 0 in winter/GMT, 60 in summer/BST). Derived from the same Intl
 * formatting used for calendar dates, so it is always consistent with them.
 */
function londonOffsetMinutesUtc(utcInstant: Date): number {
  // Read the London wall-clock components at `utcInstant`, rebuild them as a
  // UTC instant, and the difference is the offset (London local = UTC + offset).
  const full = new Intl.DateTimeFormat('en-GB', {
    timeZone: LONDON_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcInstant)
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = full.find((p) => p.type === type)
    return part ? Number(part.value) : 0
  }
  const localAsUtcMs = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24, // hour12:false can yield 24 at midnight
    // minute/second are structurally zero: the only caller (londonMidnightUtc)
    // passes UTC-midnight instants, and London offsets are always whole hours.
  )
  return Math.round((localAsUtcMs - utcInstant.getTime()) / 60000)
}

/**
 * Returns the UTC instant of **London midnight** (00:00 Europe/London) on the
 * given London calendar date.
 *
 * A single offset pass is exact for Europe/London: UK clock transitions
 * happen at 01:00/02:00 local time, never near midnight, so the UTC offset
 * read at naive UTC midnight always equals the offset in effect at London
 * midnight of that date (winter: 00:00Z = 00:00 GMT; summer: 00:00Z = 01:00
 * BST → subtract 60 min → previous day 23:00Z = 00:00 BST). No correction
 * loop is needed — and none that a test could ever reach.
 */
export function londonMidnightUtc(year: number, month: number, day: number): Date {
  const naiveUtc = Date.UTC(year, month - 1, day)
  const offset = londonOffsetMinutesUtc(new Date(naiveUtc))
  return new Date(naiveUtc - offset * 60000)
}

/**
 * Whole London-calendar days between two instants:
 * `londonDayNumber(b) - londonDayNumber(a)`. Positive when `b` is after `a`.
 */
export function londonDaysBetween(a: Date, b: Date): number {
  const dayNumber = (d: Date): number => {
    const p = londonDateParts(d)
    return Date.UTC(p.year, p.month - 1, p.day) / 86400000
  }
  return dayNumber(b) - dayNumber(a)
}

/**
 * Adds whole days to a London calendar date (keeping midnight anchoring),
 * returning the UTC instant of London midnight on the resulting date.
 * DST-safe because the result is re-anchored to London midnight.
 */
export function addLondonDays(base: Date, days: number): Date {
  const p = londonDateParts(base)
  const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + days))
  return londonMidnightUtc(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
  )
}

/**
 * How many videos (by 1-based position) are released for a cohort as of `now`.
 *
 * - No cohort start date (instant release, or cohort not yet determined) →
 *   everything is released.
 * - Cohort has not started (early buyers before the start date) → 0.
 * - Day 0 of the cohort (the start day itself) → 1 video, matching "one video
 *   per day starting at the day of purchase" for late buyers.
 * - After the course has finished → all videos.
 */
export function releasedCountFor(
  cohortStartDate: Date | null,
  totalVideos: number,
  now: Date,
): number {
  if (!cohortStartDate) {
    return totalVideos
  }
  const daysSinceStart = londonDaysBetween(cohortStartDate, now)
  return Math.min(Math.max(daysSinceStart + 1, 0), totalVideos)
}

/**
 * The instant at which the video at 1-based `position` becomes available for a
 * cohort: London midnight on cohort-start-day + (position - 1). Returns null
 * when there is no cohort (instant release).
 */
export function videoReleaseDate(
  cohortStartDate: Date | null,
  position: number,
): Date | null {
  if (!cohortStartDate) {
    return null
  }
  return addLondonDays(cohortStartDate, position - 1)
}