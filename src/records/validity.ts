// The validity of a situation record: parsed from the `validity` element, classified as continuous
// or scheduled, and evaluated at an instant. Times are kept as written. The analysis has no clock of
// its own; `isActiveAt` runs only when a caller passes an instant (the app's "active now" filter).

import type { Recurrence, TimeOfDayRange, ValidityInfo, ValidityPeriod } from '../model'
import { child, childrenNamed, descendants, textAt, walk, xsiType, type XmlElement } from '../xml/tree'

/** Gaps up to this long between periods do not count as a break (feeds write 23:59:59, then 00:00:00). */
const GAP_TOLERANCE_MS = 1000

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const WEEKS = ['firstWeekOfMonth', 'secondWeekOfMonth', 'thirdWeekOfMonth', 'fourthWeekOfMonth', 'fifthWeekOfMonth']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

export type Activity = 'yes' | 'no' | 'unknown'

function texts(el: XmlElement, local: string): string[] {
  return childrenNamed(el, local)
    .map((c) => c.text)
    .filter(Boolean)
}

/** `applicable…` children of a `recurringDayWeekMonthPeriod` that the viewer evaluates. */
const EVALUATED = new Set(['applicableDay', 'applicableWeek', 'applicableMonth'])

/** True when the element holds any text, whatever its structure, apart from the named leaf. */
const hasContent = (el: XmlElement, except?: string) => [...walk(el)].some((e) => !e.children.length && !!e.text && e.local !== except)

function periodOf(el: XmlElement): ValidityPeriod {
  const timesOfDay: TimeOfDayRange[] = []
  for (const t of childrenNamed(el, 'recurringTimePeriodOfDay')) {
    const from = textAt(t, 'startTimeOfPeriod')
    const to = textAt(t, 'endTimeOfPeriod')
    if (from && to) timesOfDay.push({ from, to })
  }
  // An empty `<recurringDayWeekMonthPeriod/>` is common and restricts nothing. Restricting elements
  // the viewer does not evaluate (DATEX II v3 `applicableInstanceOfDayWithinMonth`, calendar weeks of a
  // month, `recurringSpecialDay`) are kept as `unresolved`, so the period is not mistaken for a
  // continuous one.
  const recurrences: Recurrence[] = []
  for (const r of childrenNamed(el, 'recurringDayWeekMonthPeriod')) {
    const unresolved = r.children.filter((c) => /^applicable/.test(c.local) && !EVALUATED.has(c.local) && hasContent(c)).map((c) => c.local)
    const rec: Recurrence = { days: texts(r, 'applicableDay'), weeks: texts(r, 'applicableWeek'), months: texts(r, 'applicableMonth') }
    if (unresolved.length) rec.unresolved = unresolved
    if (rec.days.length || rec.weeks.length || rec.months.length || unresolved.length) recurrences.push(rec)
  }
  // Special days sit in the period itself (DATEX II v3) or in `periodExtension/periodExtended` (v2.3).
  // `intersectWithApplicableDays` (mandatory in the schemas, an xs:boolean): true means the period is the
  // intersection of the applicable days and the special day, so the special day narrows every
  // day/week/month recurrence; false means the union, an alternative of its own. A missing or unreadable
  // flag is read both ways, which can only answer 'unknown' on the days the special day might affect.
  for (const sd of descendants(el, 'recurringSpecialDay')) {
    if (!hasContent(sd, 'intersectWithApplicableDays')) continue
    const flag = textAt(sd, 'intersectWithApplicableDays')?.trim()
    const intersect = flag === 'true' || flag === '1'
    const union = flag === 'false' || flag === '0'
    if (!union && recurrences.length) {
      for (const r of recurrences) r.unresolved = [...new Set([...(r.unresolved ?? []), 'recurringSpecialDay'])]
    }
    if (!intersect || !recurrences.length) recurrences.push({ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] })
  }
  const nameEl = child(el, 'periodName')
  const name = nameEl ? descendants(nameEl, 'value')[0]?.text || nameEl.text || undefined : undefined
  return { from: textAt(el, 'startOfPeriod'), to: textAt(el, 'endOfPeriod'), name, timesOfDay, recurrences }
}

const hasRecurrence = (p: ValidityPeriod) => p.timesOfDay.length > 0 || p.recurrences.length > 0

/** Reads the `validity` of a situation record. DATEX II v2 and v3 share the names the viewer evaluates. */
export function parseValidity(rec: XmlElement): ValidityInfo {
  const validity = child(rec, 'validity')
  const spec = child(validity, 'validityTimeSpecification')
  const periods = childrenNamed(spec, 'validPeriod').map(periodOf)
  const exceptions = childrenNamed(spec, 'exceptionPeriod')
    .map(periodOf)
    .filter((p) => p.from || p.to || hasRecurrence(p))
  const declaresPeriods =
    childrenNamed(spec, 'validPeriod').length > 0 ||
    childrenNamed(spec, 'exceptionPeriod').length > 0 ||
    [...walk(rec)].some((e) => /^TimePeriod/.test(xsiType(e) ?? ''))
  const info: ValidityInfo = {
    status: textAt(validity, 'validityStatus'),
    from: textAt(spec, 'overallStartTime'),
    to: textAt(spec, 'overallEndTime'),
    periods,
    exceptions,
    declaresPeriods,
    schedule: 'continuous',
  }
  info.schedule = scheduleOf(info)
  return info
}

type Interval = [start: number, end: number]

function parseBound(s: string | undefined, open: number): number {
  return s ? Date.parse(s) : open
}

/** Merges intervals that overlap or touch (within the gap tolerance). */
function mergeSorted(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0])
  const out: Interval[] = []
  for (const [s, e] of sorted) {
    const last = out[out.length - 1]
    if (last && s <= last[1] + GAP_TOLERANCE_MS) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

/**
 * `continuous` when nothing interrupts the validity: no exceptions, no recurring times, and the
 * explicit periods (if any) cover the whole overall window. A period that only repeats the overall
 * window, or two that follow each other, is not a schedule.
 */
function scheduleOf(v: ValidityInfo): ValidityInfo['schedule'] {
  if (v.exceptions.length || v.periods.some(hasRecurrence)) return 'scheduled'
  if (!v.periods.length) return 'continuous'
  const lo = parseBound(v.from, -Infinity)
  const hi = parseBound(v.to, Infinity)
  const intervals: Interval[] = v.periods.map((p) => [parseBound(p.from, -Infinity), parseBound(p.to, Infinity)])
  if (Number.isNaN(lo) || Number.isNaN(hi) || intervals.some(([s, e]) => Number.isNaN(s) || Number.isNaN(e))) return 'scheduled'
  return mergeSorted(intervals).some(([s, e]) => s <= lo + GAP_TOLERANCE_MS && e >= hi - GAP_TOLERANCE_MS) ? 'continuous' : 'scheduled'
}

/** Explicit periods with touching or overlapping ones merged, for display. Recurring periods are left out. */
export function mergedIntervals(v: ValidityInfo): Array<{ from?: string; to?: string; count: number }> {
  const plain = v.periods.filter((p) => !hasRecurrence(p))
  const parsed = plain.map((p) => ({ p, s: parseBound(p.from, -Infinity), e: parseBound(p.to, Infinity) }))
  const valid = parsed.filter((x) => !Number.isNaN(x.s) && !Number.isNaN(x.e)).sort((a, b) => a.s - b.s)
  const out: Array<{ from?: string; to?: string; count: number; end: number }> = []
  for (const x of valid) {
    const last = out[out.length - 1]
    if (last && x.s <= last.end + GAP_TOLERANCE_MS) {
      if (x.e > last.end) {
        last.end = x.e
        last.to = x.p.to
      }
      last.count++
    } else out.push({ from: x.p.from, to: x.p.to, count: 1, end: x.e })
  }
  const unparsable = parsed.filter((x) => Number.isNaN(x.s) || Number.isNaN(x.e)).map((x) => ({ from: x.p.from, to: x.p.to, count: 1 }))
  return [...out.map(({ from, to, count }) => ({ from, to, count })), ...unparsable]
}

function within(t: number, from?: string, to?: string): Activity {
  if (from) {
    const f = Date.parse(from)
    if (Number.isNaN(f)) return 'unknown'
    if (t < f) return 'no'
  }
  if (to) {
    const e = Date.parse(to)
    if (Number.isNaN(e)) return 'unknown'
    if (t > e) return 'no'
  }
  return 'yes'
}

/** UTC offset in minutes written at the end of a time (`Z`, `+02:00`, `-0500`), if any. */
function offsetOf(s: string | undefined): number | undefined {
  const m = s ? /(Z|([+-])(\d{2}):?(\d{2}))$/.exec(s) : null
  if (!m) return undefined
  if (m[1] === 'Z') return 0
  return (m[2] === '-' ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4]))
}

function secondsOfDay(s: string): number | undefined {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?/.exec(s)
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : undefined
}

function localParts(t: number, offsetMin: number) {
  const d = new Date(t + offsetMin * 60_000)
  return { dow: d.getUTCDay(), dom: d.getUTCDate(), month: d.getUTCMonth(), secs: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds() }
}

/** One recurrence at a local date: its days, weeks and months must all match; unevaluated parts leave it `unknown`. */
function recurrenceHolds(r: Recurrence, p: ReturnType<typeof localParts>): Activity {
  const matches =
    (!r.days.length || r.days.includes(DAYS[p.dow]!)) &&
    (!r.weeks.length || r.weeks.includes(WEEKS[Math.ceil(p.dom / 7) - 1]!)) &&
    (!r.months.length || r.months.includes(MONTHS[p.month]!))
  if (!matches) return 'no'
  return r.unresolved?.length ? 'unknown' : 'yes'
}

/** The recurrences of a period (alternatives) at `t`, read in the UTC offset `off`, shifted back by `shiftDays`. */
function recurrencesHold(p: ValidityPeriod, t: number, off: number | undefined, shiftDays: number): Activity {
  if (!p.recurrences.length) return 'yes'
  if (off === undefined) return 'unknown'
  const local = localParts(t - shiftDays * 86_400_000, off)
  let result: Activity = 'no'
  for (const r of p.recurrences) {
    const m = recurrenceHolds(r, local)
    if (m === 'yes') return 'yes'
    if (m === 'unknown') result = 'unknown'
  }
  return result
}

/**
 * Whether a period holds at `t`. A time of day uses the offset written with it, else that of the
 * period's start, else `fallbackOffset`; without any offset the answer is `unknown`. For a time
 * range that wraps past midnight (22:00–06:00), the hours after midnight belong to the previous day
 * when days, weeks or months are given.
 */
function periodHolds(p: ValidityPeriod, t: number, fallbackOffset: number | undefined): Activity {
  const win = within(t, p.from, p.to)
  if (win !== 'yes') return win
  if (!hasRecurrence(p)) return 'yes'
  const offset = offsetOf(p.from) ?? offsetOf(p.to) ?? fallbackOffset
  if (!p.timesOfDay.length) return recurrencesHold(p, t, offset, 0)
  // Times of day are alternatives. Each is read in its own offset, and the days, weeks and months are
  // read in that same offset, so a range written as 22:00:00Z is not matched against local days.
  let result: Activity = 'no'
  for (const range of p.timesOfDay) {
    const off = offsetOf(range.from) ?? offsetOf(range.to) ?? offset
    const a = secondsOfDay(range.from)
    const b = secondsOfDay(range.to)
    if (off === undefined || a === undefined || b === undefined) {
      result = 'unknown'
      continue
    }
    const s = localParts(t, off).secs
    const wraps = a > b
    const inRange = a === b || (wraps ? s >= a || s < b : s >= a && s < b)
    if (!inRange) continue
    const m = recurrencesHold(p, t, off, wraps && s < b ? 1 : 0)
    if (m === 'yes') return 'yes'
    if (m === 'unknown') result = 'unknown'
  }
  return result
}

/**
 * Whether the validity is in force at `at`: `suspended` and times outside the overall window give
 * `no`; then the valid periods, recurring times and exceptions decide. `unknown` when a time cannot
 * be read or has no UTC offset to evaluate it in.
 */
export function isActiveAt(v: ValidityInfo, at: number | Date): Activity {
  const t = typeof at === 'number' ? at : at.getTime()
  if (Number.isNaN(t)) return 'unknown'
  if (v.status === 'suspended') return 'no'
  const overall = within(t, v.from, v.to)
  if (overall !== 'yes') return overall
  const fallback = offsetOf(v.from) ?? offsetOf(v.to)

  let exceptionUnknown = false
  for (const ex of v.exceptions) {
    const m = periodHolds(ex, t, fallback)
    if (m === 'yes') return 'no'
    if (m === 'unknown') exceptionUnknown = true
  }

  let base: Activity = v.periods.length ? 'no' : 'yes'
  for (const p of v.periods) {
    const m = periodHolds(p, t, fallback)
    if (m === 'yes') {
      base = 'yes'
      break
    }
    if (m === 'unknown') base = 'unknown'
  }
  return base === 'yes' && exceptionUnknown ? 'unknown' : base
}

/** The explicit intervals of a validity, or undefined when recurring times or exceptions are involved. */
function explicitIntervals(v: ValidityInfo, lo: number, hi: number): Interval[] | undefined {
  if (v.exceptions.length || v.periods.some(hasRecurrence)) return undefined
  if (!v.periods.length) return [[lo, hi]]
  const out: Interval[] = []
  for (const p of v.periods) {
    const s = parseBound(p.from, lo)
    const e = parseBound(p.to, hi)
    if (Number.isNaN(s) || Number.isNaN(e)) return undefined
    const clipped: Interval = [Math.max(s, lo), Math.min(e, hi)]
    if (clipped[0] <= clipped[1]) out.push(clipped)
  }
  return out
}

/**
 * Whether the validity of two records overlaps. Compares the overall windows, then the explicit
 * periods. `unknown` when a time is missing or unreadable, or when recurring times or exceptions
 * are involved (those are not compared).
 */
export function validityOverlap(a: ValidityInfo, b: ValidityInfo): Activity {
  if (!a.from || !a.to || !b.from || !b.to) return 'unknown'
  const [s1, e1, s2, e2] = [a.from, a.to, b.from, b.to].map((x) => Date.parse(x)) as [number, number, number, number]
  if ([s1, e1, s2, e2].some(Number.isNaN)) return 'unknown'
  if (!(s1 <= e2 && s2 <= e1)) return 'no'
  const ia = explicitIntervals(a, s1, e1)
  const ib = explicitIntervals(b, s2, e2)
  if (!ia || !ib) return 'unknown'
  return ia.some(([s, e]) => ib.some(([s3, e3]) => s <= e3 && s3 <= e)) ? 'yes' : 'no'
}
