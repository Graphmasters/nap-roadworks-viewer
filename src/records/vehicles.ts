// Which vehicles a record applies to or is limited to. Read from the DATEX II
// `forVehiclesWithCharacteristicsOf` selector (v2 and v3) and from the weight limits of the German
// roadworks profiles (`impactExtended/laneRestriction`, `residualHeight`).
//
// A weight limit for the whole carriageway (`laneRestriction` with `allLanesCompleteCarriageway`) is
// the profile's general restriction for the carriageway: the maximum weight of the vehicles allowed
// on it, so every heavier vehicle is kept off the road. Next to a closure it is read as "closed for
// vehicles above the limit". The profile schema documents no such interaction; that reading comes from
// published feeds that pair the two with a text like "closed for vehicles over 12 t". Weights are kept
// as published: the profile type is tonnes, some feeds publish kilograms, so no unit is assumed.

import type { LaneRestrictionInfo, VehicleCriterion, VehicleScope } from '../model'
import { descendants, textAt, walk, xmlPath, type XmlElement } from '../xml/tree'

/** `LaneEnum` value of a `laneRestriction` that applies to the whole carriageway, not to one lane. */
export const ALL_LANES = 'allLanesCompleteCarriageway'

/** Summary line for a selector that has content the viewer does not read (v3 `emissions`, extensions). */
const NOT_INTERPRETED = 'criteria not interpreted'

const OPERATORS: Record<string, string> = {
  greaterThan: '>',
  greaterThanOrEqualTo: '≥',
  lessThan: '<',
  lessThanOrEqualTo: '≤',
  equalTo: '=',
}

function num(s: string | undefined): number | undefined {
  if (s === undefined) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

/** True when the element holds any text at all, whether or not the viewer reads it. */
const hasContent = (el: XmlElement) => [...walk(el)].some((e) => !e.children.length && !!e.text)

interface Selector {
  vehicleTypes: string[]
  loadTypes: string[]
  criteria: VehicleCriterion[]
  /** One line, e.g. `lorry; grossVehicleWeight > 12`. Empty when the element carries no value. */
  line: string
  /** The element holds content (beyond extensions) that is not read. */
  unread: boolean
}

/** Reads one `VehicleCharacteristics` element. Extension content is ignored. */
function readCharacteristics(vc: XmlElement): Selector {
  const out: Selector = { vehicleTypes: [], loadTypes: [], criteria: [], line: '', unread: false }
  const parts: string[] = []
  for (const c of vc.children) {
    if (/Extension$/.test(c.local)) continue
    if (c.local === 'vehicleType') {
      if (c.text) {
        out.vehicleTypes.push(c.text)
        parts.push(c.text)
      }
    } else if (c.local === 'loadType') {
      if (c.text) {
        out.loadTypes.push(c.text)
        parts.push(`load ${c.text}`)
      }
    } else if (/Characteristic$/.test(c.local)) {
      // e.g. grossWeightCharacteristic: comparisonOperator + grossVehicleWeight (+ typeOfWeight in v3)
      const operator = textAt(c, 'comparisonOperator')
      // Only the gross weight characteristic has a weight type (DATEX II v3).
      const typeOfWeight = c.local === 'grossWeightCharacteristic' ? textAt(c, 'typeOfWeight') : undefined
      const read = (x: XmlElement) => x.local === 'comparisonOperator' || (x.local === 'typeOfWeight' && c.local === 'grossWeightCharacteristic') || /Extension$/.test(x.local)
      const valueEl = c.children.find((x) => !read(x) && x.text)
      if (valueEl) {
        out.criteria.push({ name: valueEl.local, operator, value: valueEl.text, ...(typeOfWeight ? { typeOfWeight } : {}) })
        parts.push(`${valueEl.local} ${operator ? (OPERATORS[operator] ?? operator) : '='} ${valueEl.text}${typeOfWeight ? ` (${typeOfWeight})` : ''}`)
        // Anything else next to the value (a qualifier, a second value) is not read.
        if (c.children.some((x) => x !== valueEl && !read(x) && hasContent(x))) out.unread = true
      } else if (hasContent(c)) out.unread = true
    } else if (c.text && !c.children.length) {
      out.criteria.push({ name: c.local, value: c.text })
      parts.push(`${c.local} ${c.text}`)
    } else if (hasContent(c)) out.unread = true
  }
  if (out.unread) parts.push(NOT_INTERPRETED)
  out.line = parts.join('; ')
  return out
}

/**
 * The vehicles a record applies to or is limited to, or undefined when it says nothing about them.
 * A weight limit for the whole carriageway limits the record to the vehicles up to that weight.
 */
export function vehicleScopeOf(rec: XmlElement, basePath: string): VehicleScope | undefined {
  const sources: VehicleScope['sources'] = []
  const vehicleTypes = new Set<string>()
  const loadTypes = new Set<string>()
  const criteria: VehicleCriterion[] = []
  const summary: string[] = []
  const selectors: string[] = []
  let at: XmlElement | undefined
  let uninterpreted = false

  // The selector: the vehicles the record applies to (alternatives).
  for (const sel of descendants(rec, 'forVehiclesWithCharacteristicsOf')) {
    const s = readCharacteristics(sel)
    // A selector with content the viewer cannot read still restricts the record, for vehicles it does not know.
    if (!s.line && hasContent(sel)) {
      s.line = NOT_INTERPRETED
      s.unread = true
    }
    if (!s.line) continue
    if (s.unread) uninterpreted = true
    if (!sources.includes('forVehiclesWithCharacteristicsOf')) sources.push('forVehiclesWithCharacteristicsOf')
    s.vehicleTypes.forEach((x) => vehicleTypes.add(x))
    s.loadTypes.forEach((x) => loadTypes.add(x))
    criteria.push(...s.criteria)
    summary.push(s.line)
    selectors.push(s.line)
    at ??= sel
  }
  const limitedBySelector = sources.includes('forVehiclesWithCharacteristicsOf')

  // Vehicles involved (a broken-down lorry, an accident): shown, but they never limit the record.
  for (const vc of descendants(rec, 'vehicleCharacteristics')) {
    const s = readCharacteristics(vc)
    if (!s.line) s.line = hasContent(vc) ? NOT_INTERPRETED : ''
    if (!s.line) continue
    if (!sources.includes('vehicleCharacteristics')) sources.push('vehicleCharacteristics')
    summary.push(`involved: ${s.line}`)
    at ??= vc
  }

  // Weight limits of the German roadworks profiles.
  const laneRestrictions: LaneRestrictionInfo[] = []
  let carriagewayMaxWeight: number | undefined
  for (const lr of descendants(rec, 'laneRestriction')) {
    const lane = textAt(lr, 'lane')
    const maxVehicleWeight = num(textAt(lr, 'maxVehicleWeight'))
    const minLaneWidth = num(textAt(lr, 'minLaneWidth'))
    // An entry with neither a weight nor a width carries no vehicle information.
    if (!lane || (maxVehicleWeight === undefined && minLaneWidth === undefined)) continue
    laneRestrictions.push({ lane, maxVehicleWeight, minLaneWidth })
    // Several entries for the whole carriageway: the strictest one counts.
    if (lane === ALL_LANES && maxVehicleWeight !== undefined) {
      carriagewayMaxWeight = carriagewayMaxWeight === undefined ? maxVehicleWeight : Math.min(carriagewayMaxWeight, maxVehicleWeight)
    }
    const where = lane === ALL_LANES ? 'whole carriageway' : lane
    if (maxVehicleWeight !== undefined) summary.push(`${where}: max weight ${maxVehicleWeight}`)
    if (minLaneWidth !== undefined) summary.push(`${where}: min width ${minLaneWidth} m`)
    at ??= lr
  }
  if (laneRestrictions.length) sources.push('laneRestriction')

  const rh = descendants(rec, 'residualHeight')[0]
  const residualHeight = num(rh?.text)
  if (rh && residualHeight !== undefined) {
    sources.push('residualHeight')
    summary.push(`residual height ${residualHeight} m`)
    at ??= rh
  }

  if (!sources.length) return undefined
  return {
    limited: limitedBySelector || carriagewayMaxWeight !== undefined,
    ...(uninterpreted ? { uninterpreted } : {}),
    sources,
    vehicleTypes: [...vehicleTypes],
    loadTypes: [...loadTypes],
    criteria,
    laneRestrictions,
    carriagewayMaxWeight,
    residualHeight,
    selectors,
    summary,
    xmlPath: at ? xmlPath(at, basePath) : undefined,
  }
}
