import { describe, expect, it } from 'vitest'
import { isActiveAt, mergedIntervals, validityOverlap, type ValidityInfo, type XmlElement } from '../src/index'
import { parseValidity } from '../src/records/validity'
import { XSI_NS } from '../src/xml/tree'

// Element trees are built by hand: parseValidity reads only local names, text and xsi:type, so a
// small builder keeps each case readable without a document around it.
function E(local: string, ...content: Array<XmlElement | string | undefined>): XmlElement {
  const children = content.filter((c): c is XmlElement => typeof c === 'object')
  const text = content.filter((c): c is string => typeof c === 'string').join('')
  const el: XmlElement = { name: local, local, ns: '', attrs: {}, children, text, start: 0, end: 0, line: 1 }
  for (const c of children) c.parent = el
  return el
}
const typed = (el: XmlElement, type: string) => ((el.attrs[`{${XSI_NS}}type`] = type), el)
const opt = (local: string, text?: string) => (text ? E(local, text) : undefined)

const hours = (from: string, to: string) => typed(E('recurringTimePeriodOfDay', E('startTimeOfPeriod', from), E('endTimeOfPeriod', to)), 'TimePeriodByHour')
const dwm = (o: { days?: string[]; weeks?: string[]; months?: string[] } = {}) =>
  E(
    'recurringDayWeekMonthPeriod',
    ...(o.days ?? []).map((d) => E('applicableDay', d)),
    ...(o.weeks ?? []).map((w) => E('applicableWeek', w)),
    ...(o.months ?? []).map((m) => E('applicableMonth', m)),
  )
const period = (from?: string, to?: string, ...inner: XmlElement[]) => E('validPeriod', opt('startOfPeriod', from), opt('endOfPeriod', to), ...inner)
const exception = (from?: string, to?: string, ...inner: XmlElement[]) => E('exceptionPeriod', opt('startOfPeriod', from), opt('endOfPeriod', to), ...inner)

function validity(o: { status?: string; from?: string; to?: string; spec?: XmlElement[] } = {}): ValidityInfo {
  const { status = 'definedByValidityTimeSpec', from = '2026-06-01T00:00:00+02:00', to = '2026-06-30T00:00:00+02:00' } = o
  return parseValidity(
    E('situationRecord', E('validity', opt('validityStatus', status), E('validityTimeSpecification', opt('overallStartTime', from), opt('overallEndTime', to), ...(o.spec ?? [])))),
  )
}

const at = (s: string) => Date.parse(s)

describe('parseValidity: schedule', () => {
  it('is continuous without periods', () => {
    const v = validity()
    expect(v).toMatchObject({ status: 'definedByValidityTimeSpec', from: '2026-06-01T00:00:00+02:00', to: '2026-06-30T00:00:00+02:00', periods: [], exceptions: [] })
    expect(v.declaresPeriods).toBe(false)
    expect(v.schedule).toBe('continuous')
  })

  it('is continuous when a period only repeats the overall window', () => {
    const v = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00')] })
    expect(v.declaresPeriods).toBe(true)
    expect(v.schedule).toBe('continuous')
  })

  it('merges periods that touch within one second', () => {
    const v = validity({
      from: '2026-06-10T23:00:00+02:00',
      to: '2026-06-11T02:00:00+02:00',
      spec: [period('2026-06-11T00:00:00+02:00', '2026-06-11T02:00:00+02:00'), period('2026-06-10T23:00:00+02:00', '2026-06-10T23:59:59+02:00')],
    })
    expect(v.schedule).toBe('continuous')
    expect(mergedIntervals(v)).toEqual([{ from: '2026-06-10T23:00:00+02:00', to: '2026-06-11T02:00:00+02:00', count: 2 }])
  })

  it('is scheduled when the periods leave a gap', () => {
    const v = validity({
      from: '2026-06-10T23:00:00+02:00',
      to: '2026-06-11T02:00:00+02:00',
      spec: [period('2026-06-10T23:00:00+02:00', '2026-06-10T23:59:58+02:00'), period('2026-06-11T00:00:00+02:00', '2026-06-11T02:00:00+02:00')],
    })
    expect(v.schedule).toBe('scheduled')
    expect(mergedIntervals(v)).toHaveLength(2)
  })

  it('is scheduled when the periods do not cover the overall window', () => {
    expect(validity({ spec: [period('2026-06-05T00:00:00+02:00', '2026-06-30T00:00:00+02:00')] }).schedule).toBe('scheduled')
    expect(validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-29T00:00:00+02:00')] }).schedule).toBe('scheduled')
  })

  it('treats missing bounds as open', () => {
    // Open overall end and an open period end: nothing is left uncovered.
    expect(validity({ to: '', spec: [period('2026-06-01T00:00:00+02:00')] }).schedule).toBe('continuous')
    // An open overall end that a bounded period cannot reach.
    expect(validity({ to: '', spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00')] }).schedule).toBe('scheduled')
    // No overall window at all, but a bounded period.
    expect(validity({ from: '', to: '', spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00')] }).schedule).toBe('scheduled')
  })

  it('is scheduled when a period cannot be read', () => {
    expect(validity({ spec: [period('tomorrow', '2026-06-30T00:00:00+02:00')] }).schedule).toBe('scheduled')
  })

  it('is scheduled with exceptions, and ignores empty ones', () => {
    const v = validity({ spec: [exception('2026-06-15T00:00:00+02:00', '2026-06-16T00:00:00+02:00')] })
    expect(v.exceptions).toHaveLength(1)
    expect(v.schedule).toBe('scheduled')
    const empty = validity({ spec: [exception()] })
    expect(empty.exceptions).toEqual([])
    expect(empty.declaresPeriods).toBe(true)
    expect(empty.schedule).toBe('continuous')
  })

  it('ignores an empty recurring element', () => {
    const v = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', dwm())] })
    expect(v.periods[0]!.recurrences).toEqual([])
    expect(v.schedule).toBe('continuous')
  })

  it('reads recurring times, days, weeks, months and a period name', () => {
    const named = period(undefined, undefined, hours('22:00:00', '06:00:00'), dwm({ days: ['monday', 'friday'], weeks: ['firstWeekOfMonth'], months: ['june'] }))
    named.children.push(E('periodName', E('values', E('value', 'Nachtarbeiten'))))
    const v = validity({ spec: [named] })
    expect(v.periods).toEqual([
      {
        from: undefined,
        to: undefined,
        name: 'Nachtarbeiten',
        timesOfDay: [{ from: '22:00:00', to: '06:00:00' }],
        recurrences: [{ days: ['monday', 'friday'], weeks: ['firstWeekOfMonth'], months: ['june'] }],
      },
    ])
    expect(v.schedule).toBe('scheduled')
  })

  it('keeps the old meaning of declaresPeriods: any period element or TimePeriod* type', () => {
    expect(validity({ spec: [period()] }).declaresPeriods).toBe(true)
    expect(validity({ spec: [exception()] }).declaresPeriods).toBe(true)
    // A TimePeriod* type anywhere in the record, even outside a validPeriod, counts.
    const typedOnly = validity({ spec: [hours('08:00', '10:00')] })
    expect(typedOnly.declaresPeriods).toBe(true)
    expect(typedOnly.periods).toEqual([])
    expect(typedOnly.schedule).toBe('continuous')
  })
})

describe('isActiveAt', () => {
  it('follows the overall window and the status', () => {
    const v = validity()
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, new Date('2026-05-31T23:00:00+02:00'))).toBe('no')
    expect(isActiveAt(v, at('2026-06-30T00:00:01+02:00'))).toBe('no')
    expect(isActiveAt(validity({ status: 'suspended' }), at('2026-06-10T12:00:00+02:00'))).toBe('no')
  })

  it('follows explicit intervals', () => {
    const v = validity({ spec: [period('2026-06-02T00:00:00+02:00', '2026-06-03T00:00:00+02:00'), period('2026-06-10T00:00:00+02:00', '2026-06-11T00:00:00+02:00')] })
    expect(isActiveAt(v, at('2026-06-02T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-05T12:00:00+02:00'))).toBe('no')
  })

  it('evaluates a night range across midnight in the offset of the overall start', () => {
    const v = validity({ spec: [period(undefined, undefined, hours('22:00:00', '06:00:00'))] })
    expect(isActiveAt(v, at('2026-06-10T23:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-11T03:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-11T06:00:00+02:00'))).toBe('no')
    expect(isActiveAt(v, at('2026-06-11T12:00:00+02:00'))).toBe('no')
    // 21:30 UTC is 23:30 at +02:00: inside, although 21:30 itself is not.
    expect(isActiveAt(v, at('2026-06-10T21:30:00Z'))).toBe('yes')
  })

  it('counts the hours after midnight to the previous day when days are given', () => {
    // 2026-06-12 is a Friday.
    const v = validity({ spec: [period(undefined, undefined, hours('22:00:00', '06:00:00'), dwm({ days: ['friday'] }))] })
    expect(isActiveAt(v, at('2026-06-12T23:00:00+02:00'))).toBe('yes') // Friday night
    expect(isActiveAt(v, at('2026-06-13T03:00:00+02:00'))).toBe('yes') // Saturday early, still Friday night
    expect(isActiveAt(v, at('2026-06-12T03:00:00+02:00'))).toBe('no') // Friday early belongs to Thursday night
    expect(isActiveAt(v, at('2026-06-13T23:00:00+02:00'))).toBe('no') // Saturday night
  })

  it('evaluates weekdays, months and weeks of the month', () => {
    const weekdays = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] }))] })
    expect(isActiveAt(weekdays, at('2026-06-15T12:00:00+02:00'))).toBe('yes') // Monday
    expect(isActiveAt(weekdays, at('2026-06-13T12:00:00+02:00'))).toBe('no') // Saturday

    const june = validity({ to: '2026-08-01T00:00:00+02:00', spec: [period(undefined, undefined, dwm({ months: ['june'] }))] })
    expect(isActiveAt(june, at('2026-06-20T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(june, at('2026-07-20T12:00:00+02:00'))).toBe('no')

    const firstWeek = validity({ spec: [period(undefined, undefined, dwm({ weeks: ['firstWeekOfMonth'] }))] })
    expect(isActiveAt(firstWeek, at('2026-06-03T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(firstWeek, at('2026-06-10T12:00:00+02:00'))).toBe('no')
  })

  it('switches off during exceptions', () => {
    const v = validity({ spec: [exception('2026-06-15T00:00:00+02:00', '2026-06-16T00:00:00+02:00')] })
    expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('no')
    expect(isActiveAt(v, at('2026-06-17T12:00:00+02:00'))).toBe('yes')
    const sundays = validity({ spec: [exception(undefined, undefined, dwm({ days: ['sunday'] }))] })
    expect(isActiveAt(sundays, at('2026-06-14T12:00:00+02:00'))).toBe('no')
    expect(isActiveAt(sundays, at('2026-06-15T12:00:00+02:00'))).toBe('yes')
  })

  it('prefers the offset written with a time over that of the overall start', () => {
    const own = validity({ spec: [period(undefined, undefined, hours('08:00:00Z', '10:00:00Z'))] })
    expect(isActiveAt(own, at('2026-06-10T09:00:00Z'))).toBe('yes')
    expect(isActiveAt(own, at('2026-06-10T07:00:00Z'))).toBe('no')
    const inherited = validity({ spec: [period(undefined, undefined, hours('08:00:00', '10:00:00'))] })
    // 09:00 UTC is 11:00 at the +02:00 of overallStartTime.
    expect(isActiveAt(inherited, at('2026-06-10T09:00:00Z'))).toBe('no')
    expect(isActiveAt(inherited, at('2026-06-10T07:00:00Z'))).toBe('yes')
  })

  it('answers unknown without an offset or with unreadable times', () => {
    const noOffset = validity({ from: '2026-06-01T00:00:00', to: '2026-06-30T00:00:00', spec: [period(undefined, undefined, hours('08:00:00', '10:00:00'))] })
    expect(isActiveAt(noOffset, at('2026-06-10T09:00:00Z'))).toBe('unknown')
    expect(isActiveAt(validity({ from: 'soon' }), at('2026-06-10T09:00:00Z'))).toBe('unknown')
    expect(isActiveAt(validity({ spec: [period('later', '2026-06-20T00:00:00+02:00')] }), at('2026-06-10T09:00:00Z'))).toBe('unknown')
    expect(isActiveAt(validity(), Number.NaN)).toBe('unknown')
    // An exception that cannot be evaluated makes a "yes" uncertain.
    const exceptionNoOffset = validity({ from: '2026-06-01T00:00:00', to: '2026-06-30T00:00:00', spec: [exception(undefined, undefined, hours('08:00:00', '10:00:00'))] })
    expect(isActiveAt(exceptionNoOffset, at('2026-06-10T09:00:00Z'))).toBe('unknown')
  })
})

describe('unresolved recurrences', () => {
  // DATEX II v3 restricting elements the viewer does not evaluate. Note the schema's spelling "Calender".
  const instance = (text?: string) => E('applicableInstanceOfDayWithinMonth', ...(text ? [text] : []))
  const special = (...inner: XmlElement[]) => E('recurringSpecialDay', ...inner)
  const publicHoliday = () => special(E('specialDayType', 'publicHoliday'))
  // `intersectWithApplicableDays` is mandatory in the schemas: true narrows the applicable days, false adds an alternative.
  const holiday = (intersect: boolean) => special(E('intersectWithApplicableDays', String(intersect)), E('specialDayType', 'publicHoliday'))

  it('keeps an nth-weekday element as unresolved and is scheduled', () => {
    const v = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableDay', 'tuesday'), instance('firstInstance')))] })
    expect(v.periods[0]!.recurrences).toEqual([{ days: ['tuesday'], weeks: [], months: [], unresolved: ['applicableInstanceOfDayWithinMonth'] }])
    expect(v.schedule).toBe('scheduled')
    // 2026-06-16 is a Tuesday: the day matches, the nth weekday is not evaluated.
    expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('unknown')
    // 2026-06-17 is a Wednesday: the resolved day already rules it out.
    expect(isActiveAt(v, at('2026-06-17T12:00:00+02:00'))).toBe('no')
  })

  it('keeps calendar weeks of the month as unresolved', () => {
    const v = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableCalenderWeekWithinMonth', 'week2')))] })
    expect(v.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['applicableCalenderWeekWithinMonth'] }])
    expect(v.schedule).toBe('scheduled')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('unknown')
    // Outside the overall window the answer stays no.
    expect(isActiveAt(v, at('2026-07-10T12:00:00+02:00'))).toBe('no')
  })

  it('keeps a special day with content as unresolved, in a valid period', () => {
    const v = validity({ spec: [period(undefined, undefined, publicHoliday())] })
    expect(v.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
    expect(v.schedule).toBe('scheduled')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('unknown')
  })

  it('turns a "yes" into unknown when an exception holds only a special day', () => {
    const v = validity({ spec: [exception(undefined, undefined, publicHoliday())] })
    expect(v.exceptions).toHaveLength(1)
    expect(v.schedule).toBe('scheduled')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('unknown')
    expect(isActiveAt(v, at('2026-07-10T12:00:00+02:00'))).toBe('no')
    // An exception whose resolved day does not match leaves the record in force.
    const sundayInstance = validity({ spec: [exception(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableDay', 'sunday'), instance('lastInstance')))] })
    expect(isActiveAt(sundayInstance, at('2026-06-15T12:00:00+02:00'))).toBe('yes') // Monday
    expect(isActiveAt(sundayInstance, at('2026-06-14T12:00:00+02:00'))).toBe('unknown') // Sunday
  })

  it('ignores empty unresolved elements like an empty recurring element', () => {
    const emptySpecial = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', special())] })
    expect(emptySpecial.periods[0]!.recurrences).toEqual([])
    expect(emptySpecial.schedule).toBe('continuous')

    const emptyInstance = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', E('recurringDayWeekMonthPeriod', instance()))] })
    expect(emptyInstance.periods[0]!.recurrences).toEqual([])
    expect(emptyInstance.schedule).toBe('continuous')

    // Next to an evaluated day, an empty nth-weekday element adds nothing.
    const withDay = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableDay', 'tuesday'), instance()))] })
    expect(withDay.periods[0]!.recurrences).toEqual([{ days: ['tuesday'], weeks: [], months: [] }])
    expect(isActiveAt(withDay, at('2026-06-16T12:00:00+02:00'))).toBe('yes')

    // An exception holding only an empty special day is dropped.
    const emptyException = validity({ spec: [exception(undefined, undefined, special())] })
    expect(emptyException.exceptions).toEqual([])
    expect(emptyException.schedule).toBe('continuous')
    expect(isActiveAt(emptyException, at('2026-06-10T12:00:00+02:00'))).toBe('yes')
  })

  it('ORs alternatives: a matching resolved one wins over an unresolved one', () => {
    // intersectWithApplicableDays=false: the special day is an alternative of its own (a union).
    const v = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), holiday(false))] })
    expect(v.periods[0]!.recurrences).toHaveLength(2)
    expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('yes') // Monday
    expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('unknown') // Tuesday: only the special day could hold
    // The unresolved alternative first in document order does not hide the matching one.
    const reversed = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', instance('secondInstance')), dwm({ days: ['monday'] }))] })
    expect(isActiveAt(reversed, at('2026-06-15T12:00:00+02:00'))).toBe('yes')
    // Two resolved alternatives that both miss: no.
    const neither = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), dwm({ days: ['friday'] }))] })
    expect(isActiveAt(neither, at('2026-06-16T12:00:00+02:00'))).toBe('no')
  })

  const flagged = (flag: string) => special(E('intersectWithApplicableDays', flag), E('specialDayType', 'publicHoliday'))

  it('narrows the applicable days when the special day intersects them', () => {
    // "Mondays that are public holidays": an ordinary Monday cannot be decided, a Tuesday is certainly out.
    // The flag is an xs:boolean: true and 1 both mean true.
    for (const flag of [holiday(true), flagged('1'), flagged(' true ')]) {
      const v = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), flag)] })
      expect(v.periods[0]!.recurrences).toEqual([{ days: ['monday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
      expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('unknown') // Monday
      expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('no') // Tuesday
    }
    // As an exception, "not on Mondays that are public holidays": ordinary Mondays are undecided, Tuesdays are in force.
    const except = validity({ spec: [period(), exception(undefined, undefined, dwm({ days: ['monday'] }), holiday(true))] })
    expect(isActiveAt(except, at('2026-06-15T12:00:00+02:00'))).toBe('unknown')
    expect(isActiveAt(except, at('2026-06-16T12:00:00+02:00'))).toBe('yes')
  })

  it('adds the special day as an alternative of its own when the flag is false or 0', () => {
    // "Mondays or public holidays": a Monday is in, any other day could be a holiday.
    for (const flag of [holiday(false), flagged('0'), flagged(' false ')]) {
      const v = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), flag)] })
      expect(v.periods[0]!.recurrences).toEqual([
        { days: ['monday'], weeks: [], months: [] },
        { days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
      ])
      expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('yes') // Monday
      expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('unknown') // Tuesday
    }
  })

  it('reads a missing or unreadable flag both ways, so it answers unknown wherever the special day could matter', () => {
    // Intersection would give "no" on a Tuesday, union would give "yes" on a holiday: neither is safe alone.
    for (const flag of [publicHoliday(), flagged('maybe'), flagged('')]) {
      const v = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), flag)] })
      expect(v.periods[0]!.recurrences).toEqual([
        { days: ['monday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
        { days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
      ])
      expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('unknown') // Monday
      expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('unknown') // Tuesday
      // Without any day recurrence it is a single alternative.
      const alone = validity({ spec: [period(undefined, undefined, flag)] })
      expect(alone.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
    }
    // As an exception the same holds: no definite "in force" on a day the exception might cover.
    const except = validity({ spec: [period(), exception(undefined, undefined, dwm({ days: ['monday'] }), publicHoliday())] })
    expect(isActiveAt(except, at('2026-06-16T12:00:00+02:00'))).toBe('unknown')
  })

  it('reads a special day in the v2.3 extension and ignores one that holds only the flag', () => {
    const extended = E('periodExtension', E('periodExtended', holiday(false)))
    const v = validity({ spec: [period(undefined, undefined, extended)] })
    expect(v.schedule).toBe('scheduled')
    expect(v.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
    expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('unknown')
    const exceptionExtended = validity({ spec: [period(), exception(undefined, undefined, extended)] })
    expect(exceptionExtended.schedule).toBe('scheduled')
    // Only the mandatory flag, nothing that says which special days: no restriction.
    const flagOnly = validity({ spec: [period(undefined, undefined, special(E('intersectWithApplicableDays', 'true')))] })
    expect(flagOnly.periods[0]!.recurrences).toEqual([])
    expect(flagOnly.schedule).toBe('continuous')
  })
})

describe('isActiveAt: several times of day and their offsets', () => {
  it('tries every time-of-day range', () => {
    // 2026-06-12 Fri, 13 Sat, 14 Sun, 15 Mon; overall window and both ranges in +02:00.
    const v = validity({ spec: [period(undefined, undefined, hours('22:00:00', '06:00:00'), hours('03:00:00', '09:00:00'), dwm({ days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] }))] })
    // Sat 04:00: in both ranges. 22–06 wraps, so 04:00 belongs to Friday night (yes); 03–09 is Saturday (no).
    expect(isActiveAt(v, at('2026-06-13T04:00:00+02:00'))).toBe('yes')
    // Sat 07:00: only 03–09 holds, and Saturday is not a weekday.
    expect(isActiveAt(v, at('2026-06-13T07:00:00+02:00'))).toBe('no')
    // Mon 04:00: 22–06 attributes it to Sunday night (no); 03–09 is Monday (yes). The second range decides.
    expect(isActiveAt(v, at('2026-06-15T04:00:00+02:00'))).toBe('yes')
    // Mon 08:00: only 03–09 holds, Monday.
    expect(isActiveAt(v, at('2026-06-15T08:00:00+02:00'))).toBe('yes')
    // Sun 23:00: only 22–06 holds, and Sunday night is not a weekday night.
    expect(isActiveAt(v, at('2026-06-14T23:00:00+02:00'))).toBe('no')
    // Fri 23:00: Friday night.
    expect(isActiveAt(v, at('2026-06-12T23:00:00+02:00'))).toBe('yes')
    // Mon 12:00: in neither range.
    expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('no')
  })

  it('reads the days in the offset of the range that matched', () => {
    // Overall window in +02:00, the range written in UTC (22:00Z–06:00Z), Fridays only.
    const v = validity({ spec: [period(undefined, undefined, hours('22:00:00Z', '06:00:00Z'), dwm({ days: ['friday'] }))] })
    // 2026-06-13T01:00+02:00 = Fri 2026-06-12 23:00Z: inside 22–06 before midnight UTC, so Friday: yes.
    // Read in +02:00 it would be Saturday 01:00 and fail.
    expect(isActiveAt(v, at('2026-06-13T01:00:00+02:00'))).toBe('yes')
    // 2026-06-12T01:00+02:00 = Thu 2026-06-11 23:00Z: Thursday night in UTC: no.
    // Read in +02:00 it would be Friday 01:00 and match.
    expect(isActiveAt(v, at('2026-06-12T01:00:00+02:00'))).toBe('no')
    // 2026-06-13T07:00+02:00 = Sat 05:00Z: after midnight UTC, so it belongs to Friday night: yes.
    expect(isActiveAt(v, at('2026-06-13T07:00:00+02:00'))).toBe('yes')
    // 2026-06-13T08:00+02:00 = Sat 06:00Z: the range has ended.
    expect(isActiveAt(v, at('2026-06-13T08:00:00+02:00'))).toBe('no')
    // 2026-06-12T23:30+02:00 = Fri 21:30Z: not yet inside 22:00Z, although 23:30 local would be.
    expect(isActiveAt(v, at('2026-06-12T23:30:00+02:00'))).toBe('no')
  })

  it('takes the offset from the period end when only endOfPeriod has one', () => {
    const v = validity({
      from: '2026-06-01T00:00:00',
      to: '2026-06-30T00:00:00',
      spec: [period('2026-06-01T00:00:00', '2026-06-30T00:00:00+02:00', hours('08:00:00', '10:00:00'))],
    })
    // 07:00Z is 09:00 at the +02:00 of endOfPeriod: inside; 09:00Z is 11:00: outside.
    expect(isActiveAt(v, at('2026-06-10T07:00:00Z'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-10T09:00:00Z'))).toBe('no')
  })
})

describe('validity edge cases', () => {
  it('counts weeks of the month as days 1–7, 8–14, … (ceil(day / 7))', () => {
    const week = (w: string) => validity({ spec: [period(undefined, undefined, dwm({ weeks: [w] }))] })
    expect(isActiveAt(week('firstWeekOfMonth'), at('2026-06-07T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(week('firstWeekOfMonth'), at('2026-06-08T12:00:00+02:00'))).toBe('no')
    expect(isActiveAt(week('secondWeekOfMonth'), at('2026-06-14T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(week('thirdWeekOfMonth'), at('2026-06-21T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(week('fourthWeekOfMonth'), at('2026-06-28T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(week('fifthWeekOfMonth'), at('2026-06-28T12:00:00+02:00'))).toBe('no')
    expect(isActiveAt(week('fifthWeekOfMonth'), at('2026-06-29T12:00:00+02:00'))).toBe('yes')
  })

  it('tolerates one second at the edges of the overall window', () => {
    const one = (from: string, to: string) => validity({ spec: [period(from, to)] }).schedule
    expect(one('2026-06-01T00:00:00+02:00', '2026-06-29T23:59:59+02:00')).toBe('continuous')
    expect(one('2026-06-01T00:00:01+02:00', '2026-06-30T00:00:00+02:00')).toBe('continuous')
    expect(one('2026-06-01T00:00:00+02:00', '2026-06-29T23:59:58+02:00')).toBe('scheduled')
    expect(one('2026-06-01T00:00:02+02:00', '2026-06-30T00:00:00+02:00')).toBe('scheduled')
  })

  it('ignores an incomplete recurring time of day', () => {
    const only = (...inner: XmlElement[]) => validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', typed(E('recurringTimePeriodOfDay', ...inner), 'TimePeriodByHour'))] })
    for (const v of [only(E('startTimeOfPeriod', '08:00:00')), only(E('endTimeOfPeriod', '10:00:00')), only()]) {
      expect(v.periods[0]!.timesOfDay).toEqual([])
      expect(v.schedule).toBe('continuous')
    }
  })

  it('is in force when a readable valid period matches after an unreadable one', () => {
    const v = validity({ spec: [period('later', '2026-06-20T00:00:00+02:00'), period('2026-06-05T00:00:00+02:00', '2026-06-15T00:00:00+02:00')] })
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-17T12:00:00+02:00'))).toBe('unknown')
  })
})

describe('isActiveAt: offsets and the local date', () => {
  // 2026-06-14 is a Sunday, 2026-06-15 a Monday, 2026-06-16 a Tuesday.
  it('reads days in the offset of the period, not in UTC, also without times of day', () => {
    const v = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', dwm({ days: ['monday'] }))] })
    // Monday 01:00 at +02:00 is still Sunday 23:00 in UTC.
    expect(isActiveAt(v, at('2026-06-15T01:00:00+02:00'))).toBe('yes')
    // Tuesday 01:00 at +02:00 is still Monday 23:00 in UTC.
    expect(isActiveAt(v, at('2026-06-16T01:00:00+02:00'))).toBe('no')
  })

  it('answers unknown for recurring days without any UTC offset', () => {
    const v = validity({ from: '2026-06-01T00:00:00', to: '2026-06-30T00:00:00', spec: [period('2026-06-01T00:00:00', '2026-06-30T00:00:00', dwm({ days: ['monday'] }))] })
    expect(isActiveAt(v, at('2026-06-15T12:00:00Z'))).toBe('unknown')
  })

  it('takes the offset of a time of day before that of the period, and that of the period before the overall window', () => {
    // Overall window in +02:00, the period bounds in UTC.
    const byPeriod = validity({ spec: [period('2026-06-01T00:00:00Z', '2026-06-29T00:00:00Z', hours('08:00:00', '10:00:00'))] })
    // 09:00Z is 09:00 in the period's offset (inside), but 11:00 at +02:00.
    expect(isActiveAt(byPeriod, at('2026-06-10T09:00:00Z'))).toBe('yes')
    // 07:00Z is 07:00 in the period's offset (outside), but 09:00 at +02:00.
    expect(isActiveAt(byPeriod, at('2026-06-10T07:00:00Z'))).toBe('no')

    // The same period, the range written in +05:00 (on its start, or only on its end): 08:00–10:00+05:00 is 03:00–05:00Z.
    for (const range of [hours('08:00:00+05:00', '10:00:00+05:00'), hours('08:00:00', '10:00:00+05:00')]) {
      const byRange = validity({ spec: [period('2026-06-01T00:00:00Z', '2026-06-29T00:00:00Z', range)] })
      expect(isActiveAt(byRange, at('2026-06-10T04:00:00Z'))).toBe('yes')
      expect(isActiveAt(byRange, at('2026-06-10T09:00:00Z'))).toBe('no')
    }
  })

  it('takes the offset of the period end before that of the overall window', () => {
    // Period start without an offset, period end in UTC, overall window in +02:00.
    const v = validity({ spec: [period('2026-06-01T00:00:00', '2026-06-29T00:00:00Z', hours('08:00:00', '10:00:00'))] })
    expect(isActiveAt(v, at('2026-06-10T09:00:00Z'))).toBe('yes') // 09:00 UTC; 11:00 at +02:00
    expect(isActiveAt(v, at('2026-06-10T07:00:00Z'))).toBe('no') // 07:00 UTC; 09:00 at +02:00
  })

  it('falls back to the offset of overallEndTime when overallStartTime has none', () => {
    const v = validity({ from: '2026-06-01T00:00:00', to: '2026-06-30T00:00:00+02:00', spec: [period(undefined, undefined, hours('08:00:00', '10:00:00'))] })
    expect(isActiveAt(v, at('2026-06-10T07:00:00Z'))).toBe('yes') // 09:00 at +02:00
    expect(isActiveAt(v, at('2026-06-10T09:00:00Z'))).toBe('no') // 11:00 at +02:00
  })
})

describe('isActiveAt: time-of-day ranges', () => {
  const ranges = (...r: XmlElement[]) => validity({ spec: [period(undefined, undefined, ...r)] })

  it('reads a range whose start equals its end as the whole day', () => {
    for (const v of [ranges(hours('00:00:00', '00:00:00')), ranges(hours('08:00:00', '08:00:00'))]) {
      for (const t of ['00:00:00', '07:59:59', '08:00:00', '12:00:00', '23:59:59']) expect(isActiveAt(v, at(`2026-06-10T${t}+02:00`))).toBe('yes')
    }
  })

  it('excludes the end of a range that does not wrap', () => {
    const v = ranges(hours('08:00:00', '10:00:00'))
    expect(isActiveAt(v, at('2026-06-10T08:00:00+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-10T09:59:59+02:00'))).toBe('yes')
    expect(isActiveAt(v, at('2026-06-10T10:00:00+02:00'))).toBe('no')
  })

  it('goes on after a range that cannot be evaluated', () => {
    const t = at('2026-06-10T09:00:00+02:00')
    const unreadable = hours('soon', '10:00:00')
    const matching = hours('08:00:00', '10:00:00')
    const missing = hours('12:00:00', '14:00:00')
    expect(isActiveAt(ranges(unreadable, matching), t)).toBe('yes')
    expect(isActiveAt(ranges(missing, unreadable), t)).toBe('unknown')
    expect(isActiveAt(ranges(unreadable, missing), t)).toBe('unknown')

    // The same with a range that has no offset anywhere (overall window and period without one).
    const noOffset = (...r: XmlElement[]) => validity({ from: '2026-06-01T00:00:00', to: '2026-06-30T00:00:00', spec: [period(undefined, undefined, ...r)] })
    const unevaluable = hours('08:00:00', '10:00:00')
    const t0 = at('2026-06-10T09:00:00Z')
    expect(isActiveAt(noOffset(unevaluable, hours('08:00:00Z', '10:00:00Z')), t0)).toBe('yes')
    expect(isActiveAt(noOffset(hours('12:00:00Z', '14:00:00Z'), unevaluable), t0)).toBe('unknown')
    expect(isActiveAt(noOffset(unevaluable, hours('12:00:00Z', '14:00:00Z')), t0)).toBe('unknown')
  })

  it('does not stop at a range whose days are undecided when a later range holds', () => {
    // Alternatives: "Sundays that are the last Sunday of the month" (unresolved) or Mondays.
    // At Mon 2026-06-15 04:00 (+02:00) both ranges hold. 22:00–06:00 wraps, so 04:00 belongs to
    // Sunday night: the Sunday alternative is undecided, Monday misses, so this range says unknown.
    // 03:00–09:00 does not wrap: Monday, so the Monday alternative says yes and decides.
    const v = validity({
      spec: [
        period(
          undefined,
          undefined,
          hours('22:00:00', '06:00:00'),
          hours('03:00:00', '09:00:00'),
          E('recurringDayWeekMonthPeriod', E('applicableDay', 'sunday'), E('applicableInstanceOfDayWithinMonth', 'lastInstance')),
          dwm({ days: ['monday'] }),
        ),
      ],
    })
    expect(isActiveAt(v, at('2026-06-15T04:00:00+02:00'))).toBe('yes')
    // Sun 2026-06-14 04:00: 22–06 gives Saturday night (no), 03–09 gives Sunday (undecided).
    expect(isActiveAt(v, at('2026-06-14T04:00:00+02:00'))).toBe('unknown')
  })
})

describe('unresolved recurrences: generic and special days', () => {
  const holiday = (intersect: boolean) => E('recurringSpecialDay', E('intersectWithApplicableDays', String(intersect)), E('specialDayType', 'publicHoliday'))

  it('keeps any applicable… element it does not evaluate as unresolved, and ignores an empty one', () => {
    const v = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableSomethingNew', 'x')))] })
    expect(v.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['applicableSomethingNew'] }])
    expect(v.schedule).toBe('scheduled')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('unknown')

    // Nested text counts too.
    const nested = validity({ spec: [period(undefined, undefined, E('recurringDayWeekMonthPeriod', E('applicableDay', 'monday'), E('applicableSomethingNew', E('inner', 'y'))))] })
    expect(nested.periods[0]!.recurrences).toEqual([{ days: ['monday'], weeks: [], months: [], unresolved: ['applicableSomethingNew'] }])

    const empty = validity({ spec: [period('2026-06-01T00:00:00+02:00', '2026-06-30T00:00:00+02:00', E('recurringDayWeekMonthPeriod', E('applicableSomethingNew')))] })
    expect(empty.periods[0]!.recurrences).toEqual([])
    expect(empty.schedule).toBe('continuous')
  })

  it('narrows every day recurrence with an intersecting special day', () => {
    const v = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), dwm({ days: ['friday'] }), holiday(true))] })
    expect(v.periods[0]!.recurrences).toEqual([
      { days: ['monday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
      { days: ['friday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
    ])
    expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('unknown') // Monday
    expect(isActiveAt(v, at('2026-06-12T12:00:00+02:00'))).toBe('unknown') // Friday
    expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('no') // Tuesday
    // Several special days narrow the same recurrence once: the marker is not repeated.
    const twice = validity({ spec: [period(undefined, undefined, dwm({ days: ['monday'] }), holiday(true), holiday(true))] })
    expect(twice.periods[0]!.recurrences).toEqual([{ days: ['monday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
  })

  it('keeps an intersecting special day as an alternative of its own when there are only times of day', () => {
    const v = validity({ spec: [period(undefined, undefined, hours('08:00:00', '10:00:00'), holiday(true))] })
    expect(v.periods[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
    expect(isActiveAt(v, at('2026-06-10T09:00:00+02:00'))).toBe('unknown')
    expect(isActiveAt(v, at('2026-06-10T12:00:00+02:00'))).toBe('no')
  })

  it('reads a special day in an exception both directly and in the v2.3 extension', () => {
    const direct = exception(undefined, undefined, dwm({ days: ['monday'] }), holiday(true))
    const extended = exception(undefined, undefined, dwm({ days: ['monday'] }), E('periodExtension', E('periodExtended', holiday(true))))
    for (const ex of [direct, extended]) {
      const v = validity({ spec: [period(), ex] })
      expect(v.exceptions[0]!.recurrences).toEqual([{ days: ['monday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
      expect(isActiveAt(v, at('2026-06-15T12:00:00+02:00'))).toBe('unknown') // Monday: maybe a holiday
      expect(isActiveAt(v, at('2026-06-16T12:00:00+02:00'))).toBe('yes') // Tuesday
    }
    // Without a day recurrence the extended special day is an exception of its own.
    const alone = validity({ spec: [period(), exception(undefined, undefined, E('periodExtension', E('periodExtended', holiday(false))))] })
    expect(alone.exceptions[0]!.recurrences).toEqual([{ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] }])
    expect(isActiveAt(alone, at('2026-06-16T12:00:00+02:00'))).toBe('unknown')
  })
})

describe('validityOverlap', () => {
  const night = validity({ from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00', spec: [period('2026-06-10T22:00:00+02:00', '2026-06-11T05:00:00+02:00')] })
  const day = validity({ from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00', spec: [period('2026-06-10T08:00:00+02:00', '2026-06-10T18:00:00+02:00')] })

  it('compares the overall windows', () => {
    expect(validityOverlap(validity(), validity({ from: '2026-06-20T00:00:00+02:00', to: '2026-07-20T00:00:00+02:00' }))).toBe('yes')
    expect(validityOverlap(validity(), validity({ from: '2026-07-01T00:00:00+02:00', to: '2026-07-20T00:00:00+02:00' }))).toBe('no')
  })

  it('compares the explicit periods inside overlapping windows', () => {
    expect(validityOverlap(night, day)).toBe('no')
    expect(validityOverlap(night, validity({ from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00' }))).toBe('yes')
    const evening = validity({ from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00', spec: [period('2026-06-10T17:00:00+02:00', '2026-06-10T23:00:00+02:00')] })
    expect(validityOverlap(night, evening)).toBe('yes')
  })

  it('answers unknown for recurring times, exceptions and missing bounds', () => {
    const recurring = validity({ from: '2026-06-10T00:00:00+02:00', to: '2026-06-12T00:00:00+02:00', spec: [period(undefined, undefined, hours('22:00:00', '06:00:00'))] })
    expect(validityOverlap(recurring, day)).toBe('unknown')
    expect(validityOverlap(validity({ spec: [exception('2026-06-15T00:00:00+02:00', '2026-06-16T00:00:00+02:00')] }), validity())).toBe('unknown')
    expect(validityOverlap(validity({ to: '' }), validity())).toBe('unknown')
  })
})

describe('mergedIntervals', () => {
  it('lists explicit periods merged and in order, without recurring ones, unreadable ones last', () => {
    const v = validity({
      spec: [
        period('2026-06-20T00:00:00+02:00', '2026-06-22T00:00:00+02:00'),
        period('nonsense', '2026-06-04T00:00:00+02:00'),
        period('2026-06-02T00:00:00+02:00', '2026-06-04T00:00:00+02:00'),
        period('2026-06-03T00:00:00+02:00', '2026-06-05T00:00:00+02:00'),
        period(undefined, undefined, hours('22:00:00', '06:00:00')),
      ],
    })
    expect(mergedIntervals(v)).toEqual([
      { from: '2026-06-02T00:00:00+02:00', to: '2026-06-05T00:00:00+02:00', count: 2 },
      { from: '2026-06-20T00:00:00+02:00', to: '2026-06-22T00:00:00+02:00', count: 1 },
      { from: 'nonsense', to: '2026-06-04T00:00:00+02:00', count: 1 },
    ])
  })

  it('keeps the later end when a period lies inside another', () => {
    const v = validity({ spec: [period('2026-06-02T00:00:00+02:00', '2026-06-10T00:00:00+02:00'), period('2026-06-03T00:00:00+02:00', '2026-06-04T00:00:00+02:00')] })
    expect(mergedIntervals(v)).toEqual([{ from: '2026-06-02T00:00:00+02:00', to: '2026-06-10T00:00:00+02:00', count: 2 }])
  })
})
