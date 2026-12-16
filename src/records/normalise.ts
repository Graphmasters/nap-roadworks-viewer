// Converts one DATEX II `situation` element tree (v2 or v3) into the normalised model. Both
// versions share most local names, so the code matches on local names and ignores prefixes.

import type { LaneCode, LaneDetail, LaneImpact, RestrictionType, RoadEvent, Situation, TypeBasis } from '../model'
import { laneEvidenceOf, laneStatesFromCode } from '../lanes/codes'
import { linearElementLines, type LinearElementLine } from '../location/linear-element'
import { decodeOpenlr } from '../location/openlr'
import { utmToWgs84, utmZoneOf } from '../location/projection'
import { parseValidity } from './validity'
import { vehicleScopeOf } from './vehicles'
import {
  child,
  childrenNamed,
  descendants,
  firstDescendant,
  path,
  textAt,
  walk,
  xmlPath,
  xsiType,
  type XmlElement,
} from '../xml/tree'

/** `roadOrCarriagewayOrLaneManagementType` values that claim the road or carriageway is closed. */
export const FULL_CLOSURE_TYPES = new Set(['roadClosed', 'carriagewayClosures'])

/** Management types that reduce capacity without closing the carriageway. */
export const PARTIAL_CLOSURE_TYPES = new Set([
  'laneClosures',
  'narrowLanes',
  'singleAlternateLineTraffic',
  'contraflow',
  'lanesDeviated',
  'intermittentShortTermClosures',
  'hardShoulderRunningNotInOperation',
  'carPoolLaneInOperation',
  'useOfSpecifiedLanesOrCarriagewaysAllowed',
  'useSpecifiedLanesOrCarriageways',
  'doNotUseSpecifiedLanesOrCarriageways',
  'twoWayTrafficOnCarriageway',
])

const WORKS_RECORD_TYPES = new Set(['MaintenanceWorks', 'ConstructionWorks', 'Roadworks', 'RoadOrCarriagewayOrLaneManagement'])

/** Location referencing elements → label shown to users. */
const LOCATION_METHODS: Record<string, string> = {
  gmlLineString: 'gmlLineString',
  pointCoordinates: 'pointCoordinates',
  locationForDisplay: 'locationForDisplay',
  coordinatesForDisplay: 'coordinatesForDisplay',
  alertCLinear: 'alertC (linear)',
  alertCPoint: 'alertC (point)',
  tpegLinearLocation: 'TPEG (linear)',
  tpegPointLocation: 'TPEG (point)',
  linearWithinLinearElement: 'linear element reference',
  pointAlongLinearElement: 'point along linear element',
  areaLocation: 'area',
  namedArea: 'named area',
  gmlMultiPolygon: 'gmlMultiPolygon',
}

/** Display-only point elements: v2 `locationForDisplay`, v3 `coordinatesForDisplay`. */
export const DISPLAY_POINT_ELEMENTS = ['locationForDisplay', 'coordinatesForDisplay']

/** Location method of a line written as coordinate text in a linearExtension (see collectGeometry). */
export const LINEAR_EXTENSION_TEXT = 'linearExtension (coordinate text)'

/**
 * A polygon ring as a flat posList, read like `PendingGeometry.lines`. A ring in ETRS89 / UTM is
 * already [lat, lon, …] in WGS 84 degrees and marked `projected`.
 */
export interface PolygonRing {
  flat: number[]
  projected?: true
}

/** Raw coordinates kept until the file-wide axis order is known. */
export interface PendingGeometry {
  lines: number[][]
  /** Lines written as bare "lat lon" text in a linearExtension, not as a posList (same reading as `lines`). */
  textLines?: number[][]
  /** gmlLineStrings in ETRS89 / UTM (EPSG:25832 or 25833), converted to flat [lat, lon, …] in WGS 84 degrees. */
  projectedLines?: Array<{ epsg: 25832 | 25833; flat: number[] }>
  /** A gmlLineString labelled ETRS89 / UTM whose coordinates are degrees. Not drawn, not checked. */
  labelMismatch?: 'EPSG:25832' | 'EPSG:25833'
  /** srsName of each gmlLineString, as written (one entry per element that has one). */
  srsNames?: string[]
  /** LinearElementByPoints polylines, cut to their fromPoint/toPoint (explicit lat/lon). */
  elementLines: LinearElementLine[]
  /** LinearElementByPoints read from linear locations, including those that could not be drawn. */
  elementsByPoints?: number
  /** gmlPolygons of a v3 gmlMultiPolygon (AreaLocation): per polygon its rings, the exterior first. */
  polygons?: PolygonRing[][]
  /** Points with explicit latitude/longitude elements (unambiguous axis order). */
  points: Array<[lat: number, lon: number]>
  /** True when `points` come only from display points (`locationForDisplay`, `coordinatesForDisplay`). */
  displayOnly: boolean
  /** Largest number of significant decimals in posList and pointCoordinates text. */
  coordinateDecimals?: number
  warnings: string[]
}

export interface NormalisedSituation {
  situation: Situation
  events: RoadEvent[]
  geometries: PendingGeometry[]
  duplicateRecordIds: string[]
  /** The geometry of `situation.overall`, to resolve with the axis order of the file. */
  overallGeometry?: PendingGeometry
}

export function normaliseSituation(sit: XmlElement, basePath: string): NormalisedSituation {
  const situationId = sit.attrs['id'] ?? `(situation at line ${sit.line})`
  const situationPath = xmlPath(sit, basePath)
  const situationSpan = { start: sit.start, end: sit.end, line: sit.line }
  const events: RoadEvent[] = []
  const geometries: PendingGeometry[] = []
  const seen = new Set<string>()
  const duplicates: string[] = []

  for (const rec of childrenNamed(sit, 'situationRecord')) {
    const id = rec.attrs['id'] ?? `(record at line ${rec.line})`
    if (seen.has(id)) duplicates.push(id)
    seen.add(id)
    const { event, geometry } = normaliseRecord(rec, situationId, basePath, situationSpan)
    events.push(event)
    geometries.push(geometry)
  }

  const related = [
    ...descendants(child(sit, 'relatedSituation'), 'objectReference').map((e) => e.attrs['id']),
    ...childrenNamed(sit, 'relatedSituation').map((e) => e.attrs['id']),
  ].filter((x): x is string => !!x)

  const overallEl = path(sit, 'situationExtension', 'situationExtended', 'overallSituation')
  const overall = overallEl ? normaliseRecord(overallEl, situationId, basePath, situationSpan) : undefined
  if (overall) overall.event.overall = true

  return {
    situation: {
      id: situationId,
      version: sit.attrs['version'],
      severity: textAt(sit, 'overallSeverity'),
      recordIds: events.map((e) => e.id),
      relatedSituationIds: [...new Set(related)],
      overall: overall?.event,
      span: situationSpan,
      xmlPath: situationPath,
    },
    events,
    geometries,
    duplicateRecordIds: duplicates,
    overallGeometry: overall?.geometry,
  }
}

function num(s: string | undefined): number | undefined {
  if (s === undefined) return undefined
  const n = Number(s)
  return Number.isFinite(n) ? n : undefined
}

/**
 * What the lane counts of an impact say about the record's direction: `closure` when no lane is
 * operational, `partial` when fewer lanes are operational than the road has, `open` when all are
 * operational and none is restricted, undefined otherwise. A restricted lane alone is no closure: it
 * may only be narrowed or limited in weight.
 */
export function laneImpactEvidence(li: LaneImpact): 'closure' | 'partial' | 'open' | undefined {
  const { numberOfOperationalLanes: operational, originalNumberOfLanes: original, numberOfLanesRestricted: restricted } = li
  if (operational === 0) return 'closure'
  if (operational === undefined || original === undefined) return undefined
  if (operational < original) return 'partial'
  return !restricted ? 'open' : undefined
}

function commentsOf(rec: XmlElement): RoadEvent['comments'] {
  const out: RoadEvent['comments'] = []
  for (const gpc of childrenNamed(rec, 'generalPublicComment')) {
    const type =
      textAt(gpc, 'commentType') ??
      textAt(gpc, 'commentExtension', 'commentExtended', 'commentType2') ??
      textAt(gpc, '_generalPublicCommentExtension', 'commentType2')
    for (const v of descendants(child(gpc, 'comment'), 'value')) {
      if (v.text) out.push({ type, lang: v.attrs['lang'], text: v.text })
    }
  }
  return out
}

function deepestText(el: XmlElement | undefined, local: string): string | undefined {
  for (const d of descendants(el, local)) if (d.text) return d.text
  return undefined
}

function textsOf(el: XmlElement | undefined, ...locals: string[]): string[] {
  const out: string[] = []
  for (const l of locals) for (const d of descendants(el, l)) if (d.text) out.push(d.text)
  return [...new Set(out)]
}

function laneDetailOf(rec: XmlElement): LaneDetail {
  const laneNumbers = new Set<string>()
  const laneUsages = new Set<string>()
  let withUsage = false
  let usageOnly = false
  for (const lane of descendants(rec, 'lane')) {
    const n = textAt(lane, 'laneNumber')
    const u = textAt(lane, 'laneUsage')
    if (n) laneNumbers.add(n)
    if (u) laneUsages.add(u)
    if (n && u) withUsage = true
    // The hard shoulder is outside the lane numbering (lane 1 is the lane next to it), so it has no number.
    else if (u && u !== 'hardShoulder') usageOnly = true
    // v2 `affectedCarriagewayAndLanes/lane` is an enumeration value such as `lane1`.
    if (!lane.children.length && lane.text) laneNumbers.add(lane.text)
  }
  for (const n of textsOf(rec, 'laneNumber')) laneNumbers.add(n)
  for (const u of textsOf(rec, 'laneUsage')) laneUsages.add(u)
  return {
    laneNumbers: [...laneNumbers],
    laneUsages: [...laneUsages],
    laneNumberWithUsage: withUsage,
    laneUsageWithoutNumber: usageOnly,
    residualRoadWidth: num(deepestText(rec, 'residualRoadWidth')),
  }
}

/** Significant decimals of a coordinate token (trailing zeros do not count). */
function decimalsOf(token: string): number {
  const i = token.indexOf('.')
  if (i < 0) return 0
  return token.slice(i + 1).replace(/[eE].*$/, '').replace(/0+$/, '').length
}

function normaliseRecord(
  rec: XmlElement,
  situationId: string,
  basePath: string,
  situationSpan: RoadEvent['situationSpan'],
): { event: RoadEvent; geometry: PendingGeometry } {
  const id = rec.attrs['id'] ?? `(record at line ${rec.line})`
  const recordType = xsiType(rec)
  const warnings: string[] = []

  // validity
  const validity = parseValidity(rec)

  // management, cause
  const managementTypes = [
    ...new Set(descendants(rec, 'roadOrCarriagewayOrLaneManagementType').map((e) => e.text).filter(Boolean)),
  ]
  const causeEl = child(rec, 'cause')
  // v2 writes the id on managedCause itself; v3 on its objectReference child.
  const causeRecordIds = [
    ...new Set(
      descendants(causeEl, 'managedCause')
        .map((e) => e.attrs['id'] ?? child(e, 'objectReference')?.attrs['id'])
        .concat(descendants(causeEl, 'causingSituationRecordReference').map((e) => e.attrs['id']))
        .filter((x): x is string => !!x),
    ),
  ]

  // lanes
  const laneCodes: LaneCode[] = []
  for (const field of ['laneStatusCoded', 'extendedLaneStatusCoded'] as const) {
    for (const e of descendants(rec, field)) if (e.text) laneCodes.push({ field, value: e.text, xmlPath: xmlPath(e, basePath) })
  }
  const laneStates = laneCodes.flatMap((c) => laneStatesFromCode(c.value, c.field, c.xmlPath, { validFrom: validity.from, validTo: validity.to }))
  const impact = child(rec, 'impact')
  const laneImpact: LaneImpact = {
    numberOfLanesRestricted: num(textAt(impact, 'numberOfLanesRestricted')),
    originalNumberOfLanes: num(textAt(impact, 'originalNumberOfLanes')) ?? num(deepestText(rec, 'originalNumberOfLanes')),
    numberOfOperationalLanes: num(textAt(impact, 'numberOfOperationalLanes')),
    capacityRemaining: num(textAt(impact, 'capacityRemaining')),
  }

  // restriction type
  let type: RestrictionType = 'unknown'
  let typeBasis: TypeBasis = 'none'
  const lanes = laneEvidenceOf(laneCodes)
  const reportsClosure = managementTypes.some((t) => FULL_CLOSURE_TYPES.has(t))
  const vehicleScope = vehicleScopeOf(rec, basePath)
  if (reportsClosure && vehicleScope?.limited) {
    // A closure that applies to vehicles with certain characteristics is a restriction, not a full closure.
    type = 'restriction'
    typeBasis = 'vehicleScope'
  } else if (reportsClosure) {
    type = 'fullClosure'
    typeBasis = 'managementType'
  } else if (managementTypes.some((t) => PARTIAL_CLOSURE_TYPES.has(t))) {
    type = 'partialClosure'
    typeBasis = 'managementType'
  } else if (lanes.evidence === 'closure') {
    type = 'fullClosure'
    typeBasis = 'laneStatus'
  } else if (lanes.evidence === 'partial') {
    type = 'partialClosure'
    typeBasis = 'laneStatus'
  } else if (lanes.evidence === 'absent' && laneImpactEvidence(laneImpact) === 'closure') {
    // No lane status (v3 has none): the lane counts of the impact. They describe the record's direction.
    type = 'fullClosure'
    typeBasis = 'laneImpact'
  } else if (lanes.evidence === 'absent' && laneImpactEvidence(laneImpact) === 'partial') {
    type = 'partialClosure'
    typeBasis = 'laneImpact'
  } else if (vehicleScope?.carriagewayMaxWeight !== undefined) {
    // A weight limit for the whole carriageway (allLanesCompleteCarriageway) applies to every lane, so no
    // heavier vehicle can use the road: a restriction, although no closure is reported and no lane is closed.
    type = 'restriction'
    typeBasis = 'weightLimit'
  } else if (vehicleScope?.laneRestrictions.length) {
    // Any other weight or width limit: one for a single lane (lane1, hardShoulder, ...), or a width for
    // the whole carriageway. The other lanes stay open to every vehicle; no closure of any kind.
    type = 'laneRestriction'
    typeBasis = 'laneRestriction'
  } else if (recordType && WORKS_RECORD_TYPES.has(recordType)) {
    type = 'roadworks'
    typeBasis = 'recordType'
  }

  // location
  const location = child(rec, 'groupOfLocations') ?? child(rec, 'locationReference') ?? rec
  const methods = new Set<string>()
  for (const e of walk(location)) {
    const m = LOCATION_METHODS[e.local]
    if (m) methods.add(m)
  }
  const geometry = collectGeometry(location, [])
  if (geometry.textLines?.length) {
    methods.add('gmlLineString')
    methods.add(LINEAR_EXTENSION_TEXT)
  }
  const openlr = decodeOpenlr(location, basePath)
  if (openlr.some((r) => r.encoding === 'structured')) methods.add('OpenLR (structured)')
  if (openlr.some((r) => r.encoding === 'binary')) methods.add('OpenLR (binary)')

  const comments = commentsOf(rec)
  const description =
    comments.find((c) => c.type === 'description')?.text ?? comments.find((c) => c.type === 'roadworksName')?.text ?? comments[0]?.text

  const event: RoadEvent = {
    id,
    version: rec.attrs['version'],
    situationId,
    recordType,
    type,
    typeBasis,
    managementTypes,
    complianceOption: textAt(rec, 'complianceOption'),
    causeType: deepestText(causeEl, 'causeType'),
    causeRecordIds,
    description,
    comments,
    validity,
    geometryConfidence: 'none',
    locationMethods: [...methods],
    roadNumber: deepestText(location, 'roadNumber'),
    roadName: deepestText(path(firstDescendant(location, 'roadName'), 'values'), 'value') ?? deepestText(firstDescendant(location, 'roadName'), 'value'),
    carriageway: deepestText(location, 'carriageway'),
    direction:
      deepestText(location, 'directionRelativeOnLinearSection') ??
      deepestText(location, 'alertCAffectedDirection') ??
      deepestText(location, 'alertCDirectionCoded') ??
      deepestText(location, 'tpegDirection') ??
      deepestText(location, 'directionBoundOnLinearSection'),
    laneCodes,
    laneStates,
    laneImpact,
    createdAt: textAt(rec, 'situationRecordCreationTime'),
    versionTime: textAt(rec, 'situationRecordVersionTime'),
    firstSupplierVersionTime: textAt(rec, 'situationRecordFirstSupplierVersionTime'),
    probabilityOfOccurrence: textAt(rec, 'probabilityOfOccurrence'),
    urgentRoadworks: ((u) => (u === undefined ? undefined : u === 'true' || u === '1'))(deepestText(rec, 'urgentRoadworks')),
    roadworksDuration: deepestText(rec, 'roadworksDuration'),
    mobilityType: deepestText(rec, 'mobilityType'),
    workTypes: textsOf(rec, 'roadMaintenanceType', 'maintenanceWorkType', 'constructionWorkType'),
    roadworksLayout: textAt(rec, 'roadworksExtension', 'roadworksExtended', 'roadworksLayout'),
    operatorActionStatus: deepestText(rec, 'operatorActionStatus'),
    laneDetail: laneDetailOf(rec),
    speedManagementTypes: textsOf(rec, 'speedManagementType'),
    temporarySpeedLimit: num(deepestText(rec, 'temporarySpeedLimit')),
    generalNetworkManagementTypes: textsOf(rec, 'generalNetworkManagementType'),
    vehicleScope,
    lengthAffected: num(deepestText(location, 'lengthAffected')),
    directionRelative: deepestText(location, 'directionRelativeOnLinearSection'),
    directionBound: deepestText(location, 'directionBoundOnLinearSection'),
    alertCAffectedDirection: deepestText(location, 'alertCAffectedDirection'),
    linearElementKind: xsiType(firstDescendant(location, 'linearElement')),
    coordinateDecimals: geometry.coordinateDecimals,
    referencePoints: geometry.points.map(([lat, lon]) => [lat, lon] as [number, number]),
    openlr,
    xmlPath: xmlPath(rec, basePath),
    span: { start: rec.start, end: rec.end, line: rec.line },
    situationSpan,
    warnings,
  }
  const gmlSrsNames = [...new Set(geometry.srsNames ?? [])]
  if (gmlSrsNames.length) event.gmlSrsNames = gmlSrsNames
  return { event, geometry }
}

function collectGeometry(location: XmlElement, warnings: string[]): PendingGeometry {
  const lines: number[][] = []
  const projectedLines: Array<{ epsg: 25832 | 25833; flat: number[] }> = []
  let labelMismatch: 'EPSG:25832' | 'EPSG:25833' | undefined
  let decimals: number | undefined
  // Only values that can be WGS 84 degrees count: projected coordinates (metres) say nothing
  // about the resolution in degrees.
  const noteDecimals = (tokens: Array<string | undefined>) => {
    for (const t of tokens) if (t && Math.abs(Number(t)) <= 180) decimals = Math.max(decimals ?? 0, decimalsOf(t))
  }
  const srsNames: string[] = []
  for (const ls of descendants(location, 'gmlLineString')) {
    const srsName = ls.attrs['srsName'] ?? child(ls, 'srsName')?.text
    if (srsName?.trim()) srsNames.push(srsName.trim())
    const pl = child(ls, 'posList') ?? firstDescendant(ls, 'posList')
    if (!pl) continue
    const dim = Number(pl.attrs['srsDimension'] ?? ls.attrs['srsDimension'] ?? 2) || 2
    const zone = utmZoneOf(srsName)
    const tokens = pl.text.split(/[\s,]+/).filter(Boolean)
    if (!zone && tokens.every((t) => Math.abs(Number(t)) <= 180)) noteDecimals(tokens)
    const values = tokens.map(Number)
    if (values.some((v) => !Number.isFinite(v))) {
      warnings.push('posList contains values that are not numbers')
      continue
    }
    if (values.length % dim !== 0) {
      warnings.push(`posList has ${values.length} values, not a multiple of srsDimension ${dim}`)
      continue
    }
    const flat: number[] = []
    for (let i = 0; i < values.length; i += dim) flat.push(values[i]!, values[i + 1]!)
    if (flat.length < 4) {
      warnings.push('gmlLineString has fewer than two positions')
      continue
    }
    if (zone) {
      // Degrees under a UTM label: the label contradicts the values, so the line is neither drawn nor
      // reinterpreted. UTM eastings and northings are never within ±180 for these zones.
      if (flat.every((v) => Math.abs(v) <= 180)) {
        labelMismatch ??= zone === 32 ? 'EPSG:25832' : 'EPSG:25833'
        continue
      }
      // Metres in ETRS89 / UTM: converted here, so the file's axis-order vote never sees them.
      const wgs: number[] = []
      for (let i = 0; i < flat.length; i += 2) wgs.push(...utmToWgs84(zone, flat[i]!, flat[i + 1]!))
      projectedLines.push({ epsg: zone === 32 ? 25832 : 25833, flat: wgs })
      continue
    }
    lines.push(flat)
  }
  // Some feeds (the Hamburg publication, for one) write the line as bare "lat lon" text in a
  // linearExtension instead of a posList. It is read like a posList.
  const textLines: number[][] = []
  for (const le of descendants(location, 'linearExtension')) {
    const tokens = bareCoordinateTokens(le)
    if (!tokens) continue
    noteDecimals(tokens)
    textLines.push(tokens.map(Number))
  }
  const points: Array<[number, number]> = []
  let displayOnly = true
  for (const pc of descendants(location, 'pointCoordinates')) {
    // OpenLR coordinates are read by the OpenLR decoder, not as point geometry.
    if (pc.parent && pc.parent.local.toLowerCase().startsWith('openlr')) continue
    const lat = num(textAt(pc, 'latitude'))
    const lon = num(textAt(pc, 'longitude'))
    if (lat !== undefined && lon !== undefined) {
      points.push([lat, lon])
      displayOnly = false
      noteDecimals([textAt(pc, 'latitude'), textAt(pc, 'longitude')])
    }
  }
  for (const local of DISPLAY_POINT_ELEMENTS) {
    for (const lfd of descendants(location, local)) {
      const lat = num(textAt(lfd, 'latitude'))
      const lon = num(textAt(lfd, 'longitude'))
      if (lat !== undefined && lon !== undefined) points.push([lat, lon])
    }
  }
  const byPoints = linearElementLines(location, warnings)
  const polygons = gmlPolygons(location, warnings, noteDecimals)
  return {
    lines,
    textLines,
    projectedLines,
    labelMismatch,
    srsNames,
    elementLines: byPoints.lines,
    elementsByPoints: byPoints.elements,
    polygons,
    points,
    displayOnly: points.length > 0 && displayOnly,
    coordinateDecimals: decimals,
    warnings,
  }
}

/**
 * The gmlPolygons of a location (v3 AreaLocation / gmlMultiPolygon): the exterior ring first, then
 * any interior rings, each as a flat posList. A ring that is not closed is closed here, with a
 * warning. A ring that cannot be read, or has fewer than three distinct positions, is dropped with a
 * warning, and with a dropped exterior the whole polygon. Rings in ETRS89 / UTM are reprojected like
 * a gmlLineString; degrees under a UTM label are not drawn.
 */
function gmlPolygons(location: XmlElement, warnings: string[], noteDecimals: (tokens: string[]) => void): PendingGeometry['polygons'] {
  const out: NonNullable<PendingGeometry['polygons']> = []
  const ring = (el: XmlElement, srsName: string | undefined): PolygonRing | undefined => {
    const what = `gmlPolygon ${el.local} ring`
    const pl = child(el, 'posList') ?? firstDescendant(el, 'posList')
    if (!pl) {
      warnings.push(`${what} has no posList`)
      return undefined
    }
    const dim = Number(pl.attrs['srsDimension'] ?? el.attrs['srsDimension'] ?? 2) || 2
    const zone = utmZoneOf(el.attrs['srsName'] ?? srsName)
    const tokens = pl.text.split(/[\s,]+/).filter(Boolean)
    const values = tokens.map(Number)
    if (values.some((v) => !Number.isFinite(v)) || values.length % dim !== 0) {
      warnings.push(`${what} posList is not a list of positions with srsDimension ${dim}`)
      return undefined
    }
    let flat: number[] = []
    for (let i = 0; i < values.length; i += dim) flat.push(values[i]!, values[i + 1]!)
    let projected: true | undefined
    if (zone) {
      if (flat.every((v) => Math.abs(v) <= 180)) {
        warnings.push(`${what} is labelled ETRS89 / UTM but its coordinates are degrees; not drawn`)
        return undefined
      }
      const wgs: number[] = []
      for (let i = 0; i < flat.length; i += 2) wgs.push(...utmToWgs84(zone, flat[i]!, flat[i + 1]!))
      flat = wgs
      projected = true
    } else noteDecimals(tokens)
    const distinct = new Set<string>()
    for (let i = 0; i < flat.length; i += 2) distinct.add(`${flat[i]} ${flat[i + 1]}`)
    if (distinct.size < 3) {
      warnings.push(`${what} has fewer than three distinct positions`)
      return undefined
    }
    const n = flat.length
    if (flat[0] !== flat[n - 2] || flat[1] !== flat[n - 1]) {
      warnings.push(`${what} is not closed (its last position differs from its first); closed for drawing`)
      flat.push(flat[0]!, flat[1]!)
    }
    return projected ? { flat, projected } : { flat }
  }
  for (const poly of descendants(location, 'gmlPolygon')) {
    const srsName = poly.attrs['srsName']
    const ext = child(poly, 'exterior')
    const exterior = ext ? ring(ext, srsName) : undefined
    if (!ext) warnings.push('gmlPolygon has no exterior ring')
    if (!exterior) continue
    const interiors = childrenNamed(poly, 'interior')
      .map((el) => ring(el, srsName))
      .filter((r): r is PolygonRing => !!r)
    out.push([exterior, ...interiors])
  }
  return out
}

/**
 * The text of a `linearExtension` that is nothing but a list of WGS 84 numbers, e.g.
 * `<linearExtension><xs:any>53.6 10.0 53.7 10.1</xs:any></linearExtension>`: at least two
 * positions, all within ±180. Undefined for structured extensions (gml, OpenLR, …) and for any
 * other text.
 */
function bareCoordinateTokens(le: XmlElement): string[] | undefined {
  if (le.children.some((c) => c.children.length)) return undefined
  const tokens = [le.text, ...le.children.map((c) => c.text)].join(' ').split(/\s+/).filter(Boolean)
  if (tokens.length < 4 || tokens.length % 2 !== 0) return undefined
  return tokens.every((t) => Number.isFinite(Number(t)) && Math.abs(Number(t)) <= 180) ? tokens : undefined
}
