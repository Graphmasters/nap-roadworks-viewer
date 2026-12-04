import { describe, expect, it } from 'vitest'
import type { ValidityInfo, ValidityPeriod, VehicleScope } from '../src/index'
import {
  ACTIVITY_TEXT,
  characteristicRows,
  daysText,
  durationText,
  exceptionText,
  hasWeightOrWidthLimit,
  intervalText,
  involvedVehicles,
  isRestrictionComment,
  laneRows,
  limitTooltip,
  monthsText,
  operatorSymbol,
  otherRows,
  periodText,
  recurrenceText,
  recurringText,
  RESTRICTED_FOR,
  restrictionFilterKeeps,
  type RestrictionFilter,
  scopeRows,
  scopeTooltip,
  tabledRestrictions,
  timelineSegments,
  validityStatusText,
  vehiclesNamed,
  weeksText,
} from '../app/restrictions'

const H = 3_600_000

function period(p: Partial<ValidityPeriod>): ValidityPeriod {
  return { timesOfDay: [], recurrences: [], ...p }
}

function scope(s: Partial<VehicleScope>): VehicleScope {
  return { limited: false, sources: [], vehicleTypes: [], loadTypes: [], criteria: [], laneRestrictions: [], selectors: [], summary: [], ...s }
}

describe('durationText', () => {
  it('uses minutes, hours and days', () => {
    expect(durationText(45 * 60_000)).toBe('45 min')
    expect(durationText(3 * H)).toBe('3 h')
    expect(durationText(3 * H + 20 * 60_000)).toBe('3 h 20 min')
    expect(durationText(24 * H)).toBe('1 day')
    expect(durationText(51 * H)).toBe('2 days 3 h')
  })

  it('gives nothing for negative or unreadable lengths', () => {
    expect(durationText(-1)).toBe('')
    expect(durationText(NaN)).toBe('')
  })
})

describe('intervalText', () => {
  it('shows UTC with the duration and keeps the published offset for the tooltip', () => {
    const t = intervalText('2026-03-02T08:00:00+01:00', '2026-03-04T11:00:00+01:00')
    expect(t.text).toBe('2026-03-02 07:00 UTC – 2026-03-04 10:00 UTC (2 days 3 h)')
    expect(t.title).toContain('2026-03-02T08:00:00+01:00')
  })

  it('names open ends', () => {
    expect(intervalText('2026-03-02T08:00:00Z', undefined).text).toBe('2026-03-02 08:00 UTC – open end')
  })
})

describe('recurring periods', () => {
  it('compresses consecutive days and months into ranges', () => {
    expect(daysText(['friday', 'monday', 'wednesday', 'tuesday', 'thursday'])).toBe('Mon–Fri')
    expect(daysText(['saturday', 'sunday'])).toBe('Sat, Sun')
    expect(daysText(['monday', 'wednesday', 'thursday', 'friday', 'holiday'])).toBe('Mon, Wed–Fri, holiday')
    expect(monthsText(['january', 'february', 'march', 'december'])).toBe('Jan–Mar, Dec')
  })

  it('de-duplicates values outside the enumeration', () => {
    expect(daysText(['monday', 'funday', 'funday'])).toBe('Mon, funday')
    expect(monthsText(['june', 'midsummer', 'midsummer', 'june'])).toBe('Jun, midsummer')
  })

  it('names unresolved elements and marks them as not evaluated', () => {
    expect(recurrenceText({ days: ['tuesday'], weeks: [], months: [], unresolved: ['recurringSpecialDay'] })).toBe('Tue, special days (not evaluated)')
    expect(recurrenceText({ days: [], weeks: [], months: [], unresolved: ['applicableInstanceOfDayWithinMonth'] })).toBe('nth weekday of the month (not evaluated)')
    expect(recurrenceText({ days: [], weeks: [], months: [], unresolved: ['applicableCalenderWeekWithinMonth'] })).toBe('calendar weeks of the month (not evaluated)')
    // Unknown names are shown as published.
    expect(recurrenceText({ days: ['monday'], weeks: ['firstWeekOfMonth'], months: ['june'], unresolved: ['applicableSomethingNew', 'recurringSpecialDay'] })).toBe(
      'Mon, 1st week, Jun, applicableSomethingNew, special days (not evaluated)',
    )
    expect(recurrenceText({ days: ['monday'], weeks: [], months: [] })).toBe('Mon')
    expect(
      recurringText(
        period({
          recurrences: [
            { days: ['monday'], weeks: [], months: [] },
            { days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay'] },
          ],
          timesOfDay: [{ from: '22:00:00', to: '06:00:00' }],
        }),
      ),
    ).toBe('Mon or special days (not evaluated) 22:00–06:00')
  })

  it('names weeks of the month', () => {
    expect(weeksText(['thirdWeekOfMonth', 'firstWeekOfMonth'])).toBe('1st and 3rd week')
    expect(weeksText(['firstWeekOfMonth', 'secondWeekOfMonth', 'fourthWeekOfMonth'])).toBe('1st, 2nd and 4th week')
    expect(weeksText([])).toBe('')
  })

  it('names each unresolved element and each unknown week once', () => {
    expect(recurrenceText({ days: [], weeks: [], months: [], unresolved: ['recurringSpecialDay', 'recurringSpecialDay'] })).toBe('special days (not evaluated)')
    expect(recurrenceText({ days: ['monday'], weeks: [], months: [], unresolved: ['applicableSomethingNew', 'recurringSpecialDay', 'applicableSomethingNew'] })).toBe(
      'Mon, applicableSomethingNew, special days (not evaluated)',
    )
    expect(weeksText(['lastWeekOfMonth', 'firstWeekOfMonth', 'lastWeekOfMonth', 'firstWeekOfMonth'])).toBe('1st and lastWeekOfMonth week')
    expect(weeksText(['lastWeekOfMonth', 'lastWeekOfMonth'])).toBe('lastWeekOfMonth week')
  })

  it('writes days with times of day', () => {
    const p = period({
      recurrences: [{ days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'], weeks: [], months: [] }],
      timesOfDay: [{ from: '22:00:00', to: '06:00:00' }],
    })
    expect(recurringText(p)).toBe('Mon–Fri 22:00–06:00')
  })

  it('keeps a written offset and non-zero seconds', () => {
    expect(recurringText(period({ timesOfDay: [{ from: '22:00:00+01:00', to: '06:00:30' }] }))).toBe('22:00+01:00–06:00:30')
  })

  it('adds the interval and name of a period, and prefixes exceptions', () => {
    const p = period({ from: '2026-03-01T00:00:00Z', to: '2026-03-02T00:00:00Z', name: 'night' })
    expect(periodText(p)).toBe('2026-03-01 00:00 UTC – 2026-03-02 00:00 UTC (1 day) · night')
    expect(exceptionText(period({ recurrences: [{ days: ['sunday'], weeks: [], months: [] }] }))).toBe('Except: Sun')
  })
})

describe('validity wording', () => {
  it('states the status in plain words', () => {
    expect(validityStatusText('definedByValidityTimeSpec')).toBe('by time specification')
    expect(validityStatusText('suspended')).toBe('suspended')
    expect(validityStatusText('active')).toBe('active')
    expect(validityStatusText(undefined)).toBe('not given')
  })

  it('states whether the record is in force now', () => {
    expect(ACTIVITY_TEXT.yes).toBe('In force now')
    expect(ACTIVITY_TEXT.no).toBe('Not in force now')
    expect(ACTIVITY_TEXT.unknown).toBe('Schedule not evaluated')
  })
})

describe('timelineSegments', () => {
  const v: ValidityInfo = { from: '2026-03-01T00:00:00Z', to: '2026-03-11T00:00:00Z', periods: [], exceptions: [], declaresPeriods: true, schedule: 'scheduled' }

  it('places periods as fractions of the overall window and clips them', () => {
    const segs = timelineSegments(v, [
      { from: '2026-03-01T00:00:00Z', to: '2026-03-02T00:00:00Z' },
      { from: '2026-03-10T00:00:00Z', to: '2026-03-20T00:00:00Z' },
    ])
    expect(segs).toHaveLength(2)
    expect(segs![0]).toEqual({ left: 0, width: 0.1 })
    expect(segs![1]!.left).toBeCloseTo(0.9)
    expect(segs![1]!.width).toBeCloseTo(0.1)
  })

  it('gives nothing without a bounded window', () => {
    expect(timelineSegments({ ...v, to: undefined }, [])).toBeUndefined()
  })
})

describe('vehicle scope', () => {
  it('maps comparison operators to symbols', () => {
    expect(operatorSymbol('greaterThan')).toBe('>')
    expect(operatorSymbol('lessThanOrEqualTo')).toBe('≤')
    expect(operatorSymbol(undefined)).toBe('=')
    expect(operatorSymbol('somethingElse')).toBe('somethingElse')
  })

  it('lists types, load, criteria, carriageway weight as published and residual height', () => {
    const rows = scopeRows(
      scope({
        limited: true,
        vehicleTypes: ['lorry'],
        loadTypes: ['hazardousMaterials'],
        criteria: [{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }],
        carriagewayMaxWeight: 12000,
        residualHeight: 4.1,
      }),
    )
    expect(rows.map((r) => [r.label, r.value, r.source])).toEqual([
      ['Vehicle types', 'lorry', 'forVehiclesWithCharacteristicsOf'],
      ['Load type', 'hazardousMaterials', 'forVehiclesWithCharacteristicsOf'],
      ['Gross weight', '> 12', 'forVehiclesWithCharacteristicsOf'],
      ['Max weight, whole carriageway', '12000 (as published; profile unit: tonnes)', 'impactExtended/laneRestriction'],
      ['Residual height', '4.1 m', 'residualHeight'],
    ])
  })

  it('splits the rows into vehicle characteristics and other rows', () => {
    const s = scope({
      limited: true,
      vehicleTypes: ['lorry'],
      criteria: [{ name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }],
      uninterpreted: true,
      carriagewayMaxWeight: 12000,
      residualHeight: 4.1,
    })
    expect(characteristicRows(s).map((r) => r.label)).toEqual(['Vehicle types', 'Gross weight', 'Vehicle criteria', 'Max weight, whole carriageway'])
    expect(otherRows(s)).toEqual([{ label: 'Residual height', value: '4.1 m', source: 'residualHeight' }])
    expect(scopeRows(s)).toEqual([...characteristicRows(s), ...otherRows(s)])
    // A closure for all traffic with a residual height has no characteristics.
    const height = scope({ residualHeight: 3.8 })
    expect(characteristicRows(height)).toEqual([])
    expect(otherRows(height).map((r) => r.label)).toEqual(['Residual height'])
    expect(otherRows(scope({}))).toEqual([])
  })

  it('tells whether forVehiclesWithCharacteristicsOf names the vehicles', () => {
    expect(vehiclesNamed(scope({ limited: true, sources: ['forVehiclesWithCharacteristicsOf'], vehicleTypes: ['lorry'] }))).toBe(true)
    expect(vehiclesNamed(scope({ limited: true, sources: ['forVehiclesWithCharacteristicsOf', 'laneRestriction'], carriagewayMaxWeight: 12 }))).toBe(true)
    // The type comes only from a weight limit for the whole carriageway.
    expect(vehiclesNamed(scope({ limited: true, sources: ['laneRestriction'], carriagewayMaxWeight: 12 }))).toBe(false)
    expect(vehiclesNamed(scope({}))).toBe(false)
  })

  it('uses the restriction wording for the lead-in', () => {
    expect(RESTRICTED_FOR).toBe('restricted for vehicles with characteristics of')
  })

  it('writes lane rows and names the whole carriageway', () => {
    expect(
      laneRows([
        { lane: 'allLanesCompleteCarriageway', maxVehicleWeight: 12000 },
        { lane: 'lane1', minLaneWidth: 2.5 },
      ]),
    ).toEqual([
      { lane: 'whole carriageway', maxWeight: '12000', minWidth: '–' },
      { lane: 'lane1', maxWeight: '–', minWidth: '2.5 m' },
    ])
  })

  it('separates involved vehicles from restrictions', () => {
    const s = scope({ selectors: ['lorry'], summary: ['lorry', 'involved: lorry; load hazardousMaterials'] })
    expect(involvedVehicles(s)).toEqual(['lorry; load hazardousMaterials'])
    expect(scopeRows(s)).toEqual([])
    // The tooltip names the characteristics the restriction is for, not the vehicles involved.
    expect(scopeTooltip(s)).toBe('restricted for vehicles with characteristics of lorry')
    expect(scopeTooltip(scope({}))).toBeUndefined()
  })

  it('gives the tag tooltip the same characteristics as the inspector and the reason', () => {
    const s = scope({
      limited: true,
      selectors: ['lorry; grossVehicleWeight > 12'],
      laneRestrictions: [{ lane: 'lane1', maxVehicleWeight: 3.5 }],
      carriagewayMaxWeight: 7.5,
      residualHeight: 3.8,
      summary: ['lorry; grossVehicleWeight > 12', 'involved: car', 'lane1: max weight 3.5', 'whole carriageway: max weight 7.5', 'residual height 3.8 m'],
    })
    expect(scopeTooltip(s)).toBe('restricted for vehicles with characteristics of lorry; grossVehicleWeight > 12; whole carriageway: max weight 7.5')
    // A weight limit alone is a characteristic too: no heavier vehicle may use the carriageway.
    expect(scopeTooltip(scope({ limited: true, carriagewayMaxWeight: 7.5 }))).toBe('restricted for vehicles with characteristics of whole carriageway: max weight 7.5')
  })

  it('lists the whole-carriageway weight with the vehicle characteristics and the residual height apart', () => {
    const s = scope({ limited: true, vehicleTypes: ['lorry'], carriagewayMaxWeight: 12000, residualHeight: 4.1 })
    expect(characteristicRows(s).map((r) => r.label)).toEqual(['Vehicle types', 'Max weight, whole carriageway'])
    expect(otherRows(s).map((r) => r.label)).toEqual(['Residual height'])
  })

  it('tells whether a record has a weight or width limit, restriction or not', () => {
    const lane1 = { lane: 'lane1', maxVehicleWeight: 3.5 }
    const whole = { lane: 'allLanesCompleteCarriageway', maxVehicleWeight: 12000 }
    const width = { lane: 'allLanesCompleteCarriageway', minLaneWidth: 3.25 }
    expect(hasWeightOrWidthLimit(scope({ laneRestrictions: [lane1] }))).toBe(true)
    expect(hasWeightOrWidthLimit(scope({ laneRestrictions: [width] }))).toBe(true)
    expect(hasWeightOrWidthLimit(scope({ limited: true, carriagewayMaxWeight: 12000, laneRestrictions: [whole] }))).toBe(true)
    // Not a limit: a selector, a residual height, the vehicles involved, an entry that sets neither, no scope at all.
    expect(hasWeightOrWidthLimit(scope({ limited: true, selectors: ['lorry'], sources: ['forVehiclesWithCharacteristicsOf'] }))).toBe(false)
    expect(hasWeightOrWidthLimit(scope({ residualHeight: 3.8, sources: ['residualHeight'] }))).toBe(false)
    expect(hasWeightOrWidthLimit(scope({ laneRestrictions: [{ lane: 'lane1' }] }))).toBe(false)
    expect(hasWeightOrWidthLimit(scope({}))).toBe(false)
    expect(hasWeightOrWidthLimit(undefined)).toBe(false)
  })

  it('words the tooltip of the limit tag like the table of weight and width limits', () => {
    const s = scope({
      laneRestrictions: [
        { lane: 'allLanesCompleteCarriageway', maxVehicleWeight: 3.5 },
        { lane: 'lane2', maxVehicleWeight: 7.5, minLaneWidth: 2.75 },
        { lane: 'lane3', minLaneWidth: 3 },
        { lane: 'lane4' },
      ],
    })
    // One entry per lane; an entry that sets neither is left out.
    expect(limitTooltip(s)).toBe('Weight and width limits: whole carriageway: max weight 3.5; lane2: max weight 7.5, min width 2.75 m; lane3: min width 3 m')
    expect(limitTooltip(scope({ laneRestrictions: [{ lane: 'lane1' }] }))).toBeUndefined()
    expect(limitTooltip(scope({}))).toBeUndefined()
    expect(limitTooltip(undefined)).toBeUndefined()
  })

  it('keeps the records the Restriction select asks for', () => {
    // restriction × limit: a plain record, a restriction without a limit, a lane limit, a weight-limit restriction.
    const cases: Array<[boolean, boolean]> = [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ]
    const kept = (filter: RestrictionFilter) => cases.map(([restriction, limit]) => restrictionFilterKeeps(filter, restriction, limit))
    expect(kept('any')).toEqual([true, true, true, true])
    expect(kept('yes')).toEqual([false, true, false, true])
    expect(kept('no')).toEqual([true, false, true, false])
    expect(kept('limit')).toEqual([false, false, true, true])
  })

  it('shows the weight type of a criterion next to its value', () => {
    const weight = { name: 'grossVehicleWeight', operator: 'greaterThan', value: '12' }
    expect(scopeRows(scope({ limited: true, criteria: [weight] }))).toEqual([{ label: 'Gross weight', value: '> 12', source: 'forVehiclesWithCharacteristicsOf' }])
    expect(scopeRows(scope({ limited: true, criteria: [{ ...weight, typeOfWeight: 'maximumPermitted' }] }))).toEqual([
      { label: 'Gross weight', value: '> 12 (maximumPermitted)', source: 'forVehiclesWithCharacteristicsOf' },
    ])
  })

  it('adds a row for criteria that were not interpreted, and only then', () => {
    const notInterpreted = { label: 'Vehicle criteria', value: 'not interpreted', source: 'forVehiclesWithCharacteristicsOf' }
    expect(scopeRows(scope({ limited: true, uninterpreted: true, vehicleTypes: ['lorry'] }))).toEqual([
      { label: 'Vehicle types', value: 'lorry', source: 'forVehiclesWithCharacteristicsOf' },
      notInterpreted,
    ])
    expect(scopeRows(scope({ limited: true, uninterpreted: true }))).toEqual([notInterpreted])
    expect(scopeRows(scope({ limited: true, vehicleTypes: ['lorry'] }))).toEqual([{ label: 'Vehicle types', value: 'lorry', source: 'forVehiclesWithCharacteristicsOf' }])
    expect(scopeRows(scope({ limited: true, uninterpreted: false }))).toEqual([])
    // The row follows the criteria that were read and comes before the weight.
    const labels = scopeRows(scope({ limited: true, uninterpreted: true, criteria: [{ name: 'vehicleLength', operator: 'greaterThan', value: '10' }], carriagewayMaxWeight: 7500 })).map((r) => r.label)
    expect(labels).toHaveLength(3)
    expect(labels.slice(1)).toEqual(['Vehicle criteria', 'Max weight, whole carriageway'])
  })

  it('leaves a single weight-only whole-carriageway entry out of the lane table', () => {
    const ALL = 'allLanesCompleteCarriageway'
    const whole = { lane: ALL, maxVehicleWeight: 12000 }
    const lane1 = { lane: 'lane1', maxVehicleWeight: 7500 }
    const lane2 = { lane: 'lane2', minLaneWidth: 2.75 }
    // One weight-only entry for the whole carriageway: already shown as its own row.
    expect(tabledRestrictions(scope({ laneRestrictions: [whole] }))).toEqual([])
    expect(tabledRestrictions(scope({ laneRestrictions: [lane1, whole, lane2] }))).toEqual([lane1, lane2])
    // Two or more: the row shows only the smallest, so all stay.
    const stricter = { lane: ALL, maxVehicleWeight: 7500 }
    expect(tabledRestrictions(scope({ laneRestrictions: [whole, stricter] }))).toEqual([whole, stricter])
    expect(tabledRestrictions(scope({ laneRestrictions: [whole, lane1, stricter] }))).toEqual([whole, lane1, stricter])
    // A whole-carriageway entry with a width stays, and does not count as weight-only.
    const wholeWithWidth = { lane: ALL, maxVehicleWeight: 12000, minLaneWidth: 3.25 }
    expect(tabledRestrictions(scope({ laneRestrictions: [wholeWithWidth] }))).toEqual([wholeWithWidth])
    // The row shows the smallest whole-carriageway weight, including that of an entry with a width,
    // so a weight-only entry next to such an entry stays in the table, or its weight would be shown nowhere.
    expect(tabledRestrictions(scope({ laneRestrictions: [wholeWithWidth, whole] }))).toEqual([wholeWithWidth, whole])
    const heavier = { lane: ALL, maxVehicleWeight: 20000 }
    expect(tabledRestrictions(scope({ laneRestrictions: [wholeWithWidth, heavier] }))).toEqual([wholeWithWidth, heavier])
    // A whole-carriageway entry that holds only a width does not count as a weight.
    const widthOnly = { lane: ALL, minLaneWidth: 3 }
    expect(tabledRestrictions(scope({ laneRestrictions: [widthOnly, whole] }))).toEqual([widthOnly])
    // Per-lane entries always stay.
    expect(tabledRestrictions(scope({ laneRestrictions: [lane1, lane2] }))).toEqual([lane1, lane2])
    expect(tabledRestrictions(scope({}))).toEqual([])
  })

  it('recognises restriction comments', () => {
    expect(isRestrictionComment({ type: 'heavyDutyTransportRestriction' })).toBe(true)
    expect(isRestrictionComment({ type: 'additionalRestriction' })).toBe(true)
    expect(isRestrictionComment({ type: 'description' })).toBe(false)
    expect(isRestrictionComment({})).toBe(false)
  })
})
