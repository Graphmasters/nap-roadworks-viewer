// Text for the vehicle restrictions and the validity of a record (inspector and record list). Pure
// string and number work, no DOM, so the wording can be unit-tested in Node.

import type { Activity, LaneRestrictionInfo, Recurrence, TimeOfDayRange, ValidityInfo, ValidityPeriod, VehicleCriterion, VehicleScope } from '../src/index'

const ALL_LANES = 'allLanesCompleteCarriageway'

/** Same mapping as the parser's vehicle summary lines, so list tooltips and inspector rows agree. */
const OPERATORS: Record<string, string> = {
  greaterThan: '>',
  greaterThanOrEqualTo: '≥',
  lessThan: '<',
  lessThanOrEqualTo: '≤',
  equalTo: '=',
}

export function operatorSymbol(op: string | undefined): string {
  if (!op) return '='
  return OPERATORS[op] ?? op
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** A length of time in days and hours (or hours and minutes below a day), e.g. `2 days 3 h`. */
export function durationText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const mins = Math.round(ms / MINUTE)
  if (mins < 60) return `${mins} min`
  if (mins < 24 * 60) {
    const hrs = Math.floor(mins / 60)
    const rest = mins % 60
    return rest ? `${hrs} h ${rest} min` : `${hrs} h`
  }
  const hours = Math.round(ms / HOUR)
  const days = Math.floor(hours / 24)
  const hrs = hours % 24
  return `${days} ${days === 1 ? 'day' : 'days'}${hrs ? ` ${hrs} h` : ''}`
}

/** UTC time like the app's `formatTime`; kept here so this module stays free of DOM imports. */
export function utcText(iso: string | undefined): string {
  if (!iso) return '–'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toISOString().replace('T', ' ').replace(/:\d\d\.\d+Z$|:\d\dZ$/, ' UTC')
}

/** An interval in UTC with its duration, plus the times as published (with their offset) for a tooltip. */
export function intervalText(from: string | undefined, to: string | undefined): { text: string; title: string } {
  const s = from ? Date.parse(from) : NaN
  const e = to ? Date.parse(to) : NaN
  const duration = !Number.isNaN(s) && !Number.isNaN(e) && e >= s ? durationText(e - s) : ''
  const text = `${from ? utcText(from) : 'open start'} – ${to ? utcText(to) : 'open end'}${duration ? ` (${duration})` : ''}`
  const title = `As published: ${from ?? '(no start)'} – ${to ?? '(no end)'}`
  return { text, title }
}

const DAY_ORDER = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTH_ORDER = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEK_ORDER = ['firstWeekOfMonth', 'secondWeekOfMonth', 'thirdWeekOfMonth', 'fourthWeekOfMonth', 'fifthWeekOfMonth']
const WEEK_SHORT = ['1st', '2nd', '3rd', '4th', '5th']

/**
 * Known values in calendar order with runs of three or more written as a range (`Mon–Fri`).
 * Values outside the enumeration are appended as published rather than dropped.
 */
function compress(values: string[], order: string[], short: string[]): string {
  const idx = [...new Set(values.map((v) => order.indexOf(v)).filter((i) => i >= 0))].sort((a, b) => a - b)
  const parts: string[] = []
  for (let k = 0; k < idx.length; ) {
    let end = k
    while (end + 1 < idx.length && idx[end + 1] === idx[end]! + 1) end++
    if (end - k >= 2) parts.push(`${short[idx[k]!]}–${short[idx[end]!]}`)
    else for (let j = k; j <= end; j++) parts.push(short[idx[j]!]!)
    k = end + 1
  }
  parts.push(...new Set(values.filter((v) => !order.includes(v))))
  return parts.join(', ')
}

export const daysText = (days: string[]) => compress(days, DAY_ORDER, DAY_SHORT)
export const monthsText = (months: string[]) => compress(months, MONTH_ORDER, MONTH_SHORT)

/** `1st and 3rd week`; weeks are counted within the month. */
export function weeksText(weeks: string[]): string {
  const idx = [...new Set(weeks.map((w) => WEEK_ORDER.indexOf(w)).filter((i) => i >= 0))].sort((a, b) => a - b)
  const names = [...idx.map((i) => WEEK_SHORT[i]!), ...new Set(weeks.filter((w) => !WEEK_ORDER.includes(w)))]
  if (!names.length) return ''
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return `${list} week`
}

/** A time of day as published, without zero seconds: `22:00:00+01:00` becomes `22:00+01:00`. */
function clock(t: string): string {
  return t.replace(/^(\d{2}:\d{2}):00(?=$|[Z+-])/, '$1')
}

export function timeOfDayText(r: TimeOfDayRange): string {
  return `${clock(r.from)}–${clock(r.to)}`
}

/** Restricting elements the parser reads but does not evaluate, in words (the element name is the fallback). */
const UNRESOLVED_TEXT: Record<string, string> = {
  recurringSpecialDay: 'special days',
  applicableInstanceOfDayWithinMonth: 'nth weekday of the month',
  applicableCalenderWeekWithinMonth: 'calendar weeks of the month',
}

export function recurrenceText(r: Recurrence): string {
  const parts = [daysText(r.days), weeksText(r.weeks), monthsText(r.months)].filter(Boolean)
  if (r.unresolved?.length) parts.push(`${[...new Set(r.unresolved.map((u) => UNRESOLVED_TEXT[u] ?? u))].join(', ')} (not evaluated)`)
  return parts.join(', ')
}

/** The recurring part of a period, e.g. `Mon–Fri 22:00–06:00`. Alternatives are joined with "or". */
export function recurringText(p: ValidityPeriod): string {
  const when = p.recurrences.map(recurrenceText).filter(Boolean).join(' or ')
  const times = p.timesOfDay.map(timeOfDayText).join(', ')
  return [when, times].filter(Boolean).join(' ')
}

/** One period: its recurring part, its interval, or both (`Mon–Fri 22:00–06:00, 2026-03-01 … – …`). */
export function periodText(p: ValidityPeriod): string {
  const rec = recurringText(p)
  const win = p.from || p.to ? intervalText(p.from, p.to).text : ''
  const body = [rec, win].filter(Boolean).join(', ') || 'no times given'
  return p.name ? `${body} · ${p.name}` : body
}

export const exceptionText = (p: ValidityPeriod) => `Except: ${periodText(p)}`

const STATUS_TEXT: Record<string, string> = {
  active: 'active',
  suspended: 'suspended',
  definedByValidityTimeSpec: 'by time specification',
  planned: 'planned',
}

export function validityStatusText(status: string | undefined): string {
  if (!status) return 'not given'
  return STATUS_TEXT[status] ?? status
}

export const SCHEDULE_TEXT: Record<ValidityInfo['schedule'], string> = { continuous: 'Continuous', scheduled: 'Scheduled' }

export const ACTIVITY_TEXT: Record<Activity, string> = { yes: 'In force now', no: 'Not in force now', unknown: 'Schedule not evaluated' }
export const ACTIVITY_KIND: Record<Activity, string> = { yes: 'ok', no: 'muted', unknown: 'warning' }

/** Where a scope row was read from, as shown in the `prov` tag. */
export type ScopeSource = 'forVehiclesWithCharacteristicsOf' | 'impactExtended/laneRestriction' | 'residualHeight' | 'vehicleCharacteristics'

export interface ScopeRow {
  label: string
  value: string
  source: ScopeSource
}

const CRITERION_LABEL: Record<string, string> = {
  grossVehicleWeight: 'Gross weight',
  heaviestAxleWeight: 'Axle weight',
  vehicleHeight: 'Height',
  vehicleLength: 'Length',
  vehicleWidth: 'Width',
  numberOfAxles: 'Axles',
  fuelType: 'Fuel type',
  vehicleUsage: 'Usage',
}

export function criterionRow(c: VehicleCriterion): ScopeRow {
  const label = CRITERION_LABEL[c.name] ?? c.name
  const compared = c.operator || /Weight$|Height$|Length$|Width$|Axles$/.test(c.name) ? `${operatorSymbol(c.operator)} ${c.value}` : c.value
  const value = c.typeOfWeight ? `${compared} (${c.typeOfWeight})` : compared
  return { label, value, source: 'forVehiclesWithCharacteristicsOf' }
}

export const WEIGHT_NOTE = 'as published; profile unit: tonnes'

/** Lead-in shown above the vehicle characteristics of a restriction. */
export const RESTRICTED_FOR = 'restricted for vehicles with characteristics of'

/** Whether the feed names the vehicles in forVehiclesWithCharacteristicsOf (and not only through a weight limit). */
export function vehiclesNamed(s: VehicleScope): boolean {
  return s.sources.includes('forVehiclesWithCharacteristicsOf')
}

const carriagewayWeightRow = (s: VehicleScope): ScopeRow[] =>
  s.carriagewayMaxWeight !== undefined
    ? [{ label: 'Max weight, whole carriageway', value: `${s.carriagewayMaxWeight} (${WEIGHT_NOTE})`, source: 'impactExtended/laneRestriction' }]
    : []

/**
 * The vehicle characteristics of the scope, in the order they are read: vehicle selector, then the
 * weight limit for the whole carriageway, which no heavier vehicle may use. These rows go below
 * {@link RESTRICTED_FOR}.
 */
export function characteristicRows(s: VehicleScope): ScopeRow[] {
  const rows: ScopeRow[] = []
  if (s.vehicleTypes.length) rows.push({ label: 'Vehicle types', value: s.vehicleTypes.join(', '), source: 'forVehiclesWithCharacteristicsOf' })
  if (s.loadTypes.length) rows.push({ label: 'Load type', value: s.loadTypes.join(', '), source: 'forVehiclesWithCharacteristicsOf' })
  rows.push(...s.criteria.map(criterionRow))
  if (s.uninterpreted) rows.push({ label: 'Vehicle criteria', value: 'not interpreted', source: 'forVehiclesWithCharacteristicsOf' })
  rows.push(...carriagewayWeightRow(s))
  return rows
}

/** Rows that are not vehicle characteristics: the residual height, a clearance. */
export function otherRows(s: VehicleScope): ScopeRow[] {
  return s.residualHeight !== undefined ? [{ label: 'Residual height', value: `${s.residualHeight} m`, source: 'residualHeight' }] : []
}

/** All rows of the Restrictions block: the characteristics, then the other rows. */
export function scopeRows(s: VehicleScope): ScopeRow[] {
  return [...characteristicRows(s), ...otherRows(s)]
}

/** Vehicles involved in the event (a broken-down lorry): context, not a restriction. */
export function involvedVehicles(s: VehicleScope): string[] {
  return s.summary.filter((x) => x.startsWith('involved: ')).map((x) => x.slice('involved: '.length))
}

/**
 * The lane entries for the table. The weight row shows the smallest whole-carriageway weight, so a
 * weight-only entry for the whole carriageway is left out only when it is the only entry with a
 * whole-carriageway weight; otherwise all entries stay.
 */
export function tabledRestrictions(s: VehicleScope): LaneRestrictionInfo[] {
  const weighted = s.laneRestrictions.filter((l) => l.lane === ALL_LANES && l.maxVehicleWeight !== undefined)
  const shownAsRow = weighted.length === 1 && weighted[0]!.minLaneWidth === undefined ? weighted[0] : undefined
  return shownAsRow ? s.laneRestrictions.filter((l) => l !== shownAsRow) : s.laneRestrictions
}

export interface LaneRow {
  lane: string
  maxWeight: string
  minWidth: string
}

export function laneRows(lrs: LaneRestrictionInfo[]): LaneRow[] {
  return lrs.map((l) => ({
    lane: l.lane === ALL_LANES ? 'whole carriageway' : l.lane,
    maxWeight: l.maxVehicleWeight !== undefined ? String(l.maxVehicleWeight) : '–',
    minWidth: l.minLaneWidth !== undefined ? `${l.minLaneWidth} m` : '–',
  }))
}

const RESTRICTION_COMMENTS = new Set(['heavyDutyTransportRestriction', 'additionalRestriction'])

/** Free-text comments that state a restriction; they belong next to the machine-readable scope. */
export function isRestrictionComment(c: { type?: string }): boolean {
  return !!c.type && RESTRICTION_COMMENTS.has(c.type)
}

/**
 * Tooltip for the record list's `restriction` tag: the same characteristics as the inspector and the
 * passability reason (the selector lines, and the whole-carriageway weight).
 */
export function scopeTooltip(s: VehicleScope | undefined): string | undefined {
  if (!s) return undefined
  const lines = [...s.selectors, ...(s.carriagewayMaxWeight !== undefined ? [`whole carriageway: max weight ${s.carriagewayMaxWeight}`] : [])]
  return lines.length ? `${RESTRICTED_FOR} ${lines.join('; ')}` : undefined
}

/** Whether an entry of `laneRestrictions` sets a weight or a width (the parser keeps no other entries). */
const setsLimit = (l: LaneRestrictionInfo) => l.maxVehicleWeight !== undefined || l.minLaneWidth !== undefined

/**
 * Whether the record has a weight or width limit for a lane or for the whole carriageway
 * (`laneRestriction`). It does not matter whether the limit makes the record a restriction. The
 * residual height is a clearance and does not count.
 */
export function hasWeightOrWidthLimit(s: VehicleScope | undefined): boolean {
  return !!s && s.laneRestrictions.some(setsLimit)
}

/** Tooltip for the record list's `limit` tag: the entries of the table under "Weight and width limits", one per lane. */
export function limitTooltip(s: VehicleScope | undefined): string | undefined {
  if (!s) return undefined
  const parts = s.laneRestrictions.filter(setsLimit).map((l) => {
    const where = l.lane === ALL_LANES ? 'whole carriageway' : l.lane
    const limits = [l.maxVehicleWeight !== undefined ? `max weight ${l.maxVehicleWeight}` : '', l.minLaneWidth !== undefined ? `min width ${l.minLaneWidth} m` : '']
    return `${where}: ${limits.filter(Boolean).join(', ')}`
  })
  return parts.length ? `Weight and width limits: ${parts.join('; ')}` : undefined
}

/** The options of the record list's Restriction select. */
export type RestrictionFilter = 'any' | 'yes' | 'no' | 'limit'

/**
 * Whether the Restriction select keeps a record. `yes` keeps restrictions, `no` keeps every other
 * record, and `limit` keeps records with a weight or width limit, restriction or not.
 */
export function restrictionFilterKeeps(filter: RestrictionFilter, isRestriction: boolean, hasLimit: boolean): boolean {
  switch (filter) {
    case 'yes':
      return isRestriction
    case 'no':
      return !isRestriction
    case 'limit':
      return hasLimit
    default:
      return true
  }
}

/**
 * Explicit periods as fractions of the overall window, for the timeline bar. Undefined when the
 * window has no readable start and end. Periods are clipped to the window.
 */
export function timelineSegments(v: ValidityInfo, merged: Array<{ from?: string; to?: string }>): Array<{ left: number; width: number }> | undefined {
  const lo = v.from ? Date.parse(v.from) : NaN
  const hi = v.to ? Date.parse(v.to) : NaN
  if (Number.isNaN(lo) || Number.isNaN(hi) || hi <= lo) return undefined
  const out: Array<{ left: number; width: number }> = []
  for (const m of merged) {
    const s = m.from ? Date.parse(m.from) : lo
    const e = m.to ? Date.parse(m.to) : hi
    if (Number.isNaN(s) || Number.isNaN(e)) continue
    const a = Math.max(s, lo)
    const b = Math.min(e, hi)
    if (b < a) continue
    out.push({ left: (a - lo) / (hi - lo), width: (b - a) / (hi - lo) })
  }
  return out
}
