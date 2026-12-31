import { describe, it, expect } from 'vitest'
import {
  londonDateString,
  londonDateParts,
  londonMidnightUtc,
  londonDaysBetween,
  addLondonDays,
  releasedCountFor,
  videoReleaseDate,
} from '../../src/lib/videoRelease.js'

describe('londonDateParts / londonDateString', () => {
  it('formats a UTC instant as its London calendar date (GMT, winter)', () => {
    expect(londonDateString(new Date('2027-01-18T12:00:00Z'))).toBe('2027-01-18')
    expect(londonDateParts(new Date('2027-01-18T00:30:00Z'))).toEqual({
      year: 2027,
      month: 1,
      day: 18,
    })
  })

  it('rolls the calendar date at London midnight, not UTC midnight', () => {
    // 23:30 UTC on Jan 17 is still Jan 17 in London (GMT = UTC in winter).
    expect(londonDateString(new Date('2027-01-17T23:30:00Z'))).toBe('2027-01-17')
    // 00:30 UTC on Jan 18 is Jan 18 in London.
    expect(londonDateString(new Date('2027-01-18T00:30:00Z'))).toBe('2027-01-18')
  })

  it('accounts for BST (UTC+1) in summer', () => {
    // 23:30 UTC on Jul 1 is 00:30 BST on Jul 2 in London.
    expect(londonDateString(new Date('2027-07-01T23:30:00Z'))).toBe('2027-07-02')
    // London midnight entering Jul 2 is 23:00 UTC on Jul 1 (BST = UTC+1).
    expect(londonDateString(new Date('2027-07-01T22:59:59Z'))).toBe('2027-07-01')
    expect(londonDateString(new Date('2027-07-01T23:00:00Z'))).toBe('2027-07-02')
  })
})

describe('londonMidnightUtc', () => {
  it('anchors to 00:00 GMT in winter', () => {
    expect(londonMidnightUtc(2027, 1, 18).toISOString()).toBe('2027-01-18T00:00:00.000Z')
  })

  it('anchors to 00:00 BST in summer (previous day 23:00 UTC)', () => {
    // BST is in effect from the last Sunday in March (01:00 UTC) to the
    // last Sunday in October.
    expect(londonMidnightUtc(2027, 7, 1).toISOString()).toBe('2027-06-30T23:00:00.000Z')
  })

  it('is correct on the DST transition day itself (midnight is still GMT)', () => {
    // UK clocks spring forward at 01:00 on the last Sunday of March, so
    // London midnight that morning is still GMT = 00:00 UTC.
    expect(londonMidnightUtc(2027, 3, 28).toISOString()).toBe('2027-03-28T00:00:00.000Z')
  })

  it('handles month and year boundaries', () => {
    expect(londonMidnightUtc(2028, 1, 1).toISOString()).toBe('2028-01-01T00:00:00.000Z')
    expect(londonMidnightUtc(2027, 12, 31).toISOString()).toBe('2027-12-31T00:00:00.000Z')
  })
})

describe('londonDaysBetween', () => {
  it('counts whole London calendar days', () => {
    const a = londonMidnightUtc(2027, 1, 18)
    expect(londonDaysBetween(a, a)).toBe(0)
    expect(londonDaysBetween(a, new Date('2027-01-19T23:59:00Z'))).toBe(1)
    expect(londonDaysBetween(a, new Date('2027-01-18T00:00:01Z'))).toBe(0)
    expect(londonDaysBetween(a, new Date('2027-01-17T23:59:59Z'))).toBe(-1)
  })

  it('is unaffected by the BST transition (calendar days, not 24h periods)', () => {
    // Cohort starts the day before clocks spring forward.
    const start = londonMidnightUtc(2027, 3, 27)
    const nextDay = new Date('2027-03-28T12:00:00Z') // 13:00 BST
    expect(londonDaysBetween(start, nextDay)).toBe(1)
  })

  it('counts whole days across month-length boundaries', () => {
    // 2027 is not a leap year: Jan 31 → Mar 1 is 29 days.
    expect(londonDaysBetween(londonMidnightUtc(2027, 1, 31), londonMidnightUtc(2027, 3, 1))).toBe(29)
  })
})

describe('addLondonDays', () => {
  it('adds whole days keeping London-midnight anchoring', () => {
    const start = londonMidnightUtc(2027, 1, 18)
    expect(addLondonDays(start, 1).toISOString()).toBe('2027-01-19T00:00:00.000Z')
    expect(addLondonDays(start, 13).toISOString()).toBe('2027-01-31T00:00:00.000Z')
    expect(addLondonDays(start, 0).toISOString()).toBe('2027-01-18T00:00:00.000Z')
  })

  it('crosses the DST transition without drifting', () => {
    const start = londonMidnightUtc(2027, 3, 27) // day before BST starts
    // Mar 28 midnight is still GMT (clocks spring forward at 01:00 that day).
    expect(addLondonDays(start, 1).toISOString()).toBe('2027-03-28T00:00:00.000Z')
    // Mar 29 midnight is BST → 23:00 UTC on Mar 28. The calendar date is
    // what matters: still exactly 2 London days after the start.
    expect(addLondonDays(start, 2).toISOString()).toBe('2027-03-28T23:00:00.000Z')
    expect(londonDaysBetween(start, addLondonDays(start, 2))).toBe(2)
  })

  it('supports negative offsets', () => {
    const start = londonMidnightUtc(2027, 1, 18)
    expect(addLondonDays(start, -1).toISOString()).toBe('2027-01-17T00:00:00.000Z')
  })
})

describe('releasedCountFor', () => {
  const cohortStart = londonMidnightUtc(2027, 1, 18)

  it('releases everything when there is no cohort (instant)', () => {
    expect(releasedCountFor(null, 14, new Date('2020-01-01T00:00:00Z'))).toBe(14)
  })

  it('releases nothing before the cohort starts (early buyers)', () => {
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-17T23:59:59Z'))).toBe(0)
    expect(releasedCountFor(cohortStart, 14, new Date('2026-06-01T00:00:00Z'))).toBe(0)
  })

  it('releases the first video on the cohort start day itself', () => {
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-18T00:00:00Z'))).toBe(1)
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-18T23:59:59Z'))).toBe(1)
  })

  it('releases one more video per London day', () => {
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-19T10:00:00Z'))).toBe(2)
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-25T00:00:00Z'))).toBe(8)
  })

  it('caps at the total video count after the course ends', () => {
    expect(releasedCountFor(cohortStart, 14, new Date('2027-01-31T23:00:00Z'))).toBe(14)
    expect(releasedCountFor(cohortStart, 14, new Date('2027-06-01T00:00:00Z'))).toBe(14)
  })

  it('a late buyer on their purchase day sees exactly one video', () => {
    const purchase = londonMidnightUtc(2027, 3, 15)
    expect(releasedCountFor(purchase, 14, new Date('2027-03-15T14:30:00Z'))).toBe(1)
    expect(releasedCountFor(purchase, 14, new Date('2027-03-16T09:00:00Z'))).toBe(2)
  })

  it('is unaffected by DST transitions mid-course', () => {
    // A summer cohort spanning the BST transition.
    const summerStart = londonMidnightUtc(2027, 3, 27)
    expect(releasedCountFor(summerStart, 14, new Date('2027-03-28T12:00:00Z'))).toBe(2)
    expect(releasedCountFor(summerStart, 14, new Date('2027-03-29T12:00:00Z'))).toBe(3)
  })
})

describe('videoReleaseDate', () => {
  it('maps positions to London-midnight instants', () => {
    const cohortStart = londonMidnightUtc(2027, 1, 18)
    expect(videoReleaseDate(cohortStart, 1)?.toISOString()).toBe('2027-01-18T00:00:00.000Z')
    expect(videoReleaseDate(cohortStart, 2)?.toISOString()).toBe('2027-01-19T00:00:00.000Z')
    expect(videoReleaseDate(cohortStart, 14)?.toISOString()).toBe('2027-01-31T00:00:00.000Z')
  })

  it('returns null without a cohort (instant release)', () => {
    expect(videoReleaseDate(null, 1)).toBeNull()
  })
})