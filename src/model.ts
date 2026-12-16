// The normalised core model shared by all modules (concept §6.4). Modules work on these objects,
// never on XML DOM nodes.

import type { Geometry } from 'geojson'

export type DatexVersion = '2' | '3' | 'unknown'

/** How a geometry was obtained (concept §5.2). */
export type GeometryConfidence = 'direct' | 'decoded' | 'approximate' | 'matched' | 'none'

/**
 * Where a record's drawn geometry comes from, in order of preference: a gmlLineString, the points
 * of a LinearElementByPoints, the gmlPolygons of a gmlMultiPolygon (v3 AreaLocation), a straight
 * line through structured OpenLR location reference points, loose point coordinates.
 */
export type GeometrySource = 'gmlLineString' | 'linearElementByPoints' | 'gmlPolygon' | 'openlr' | 'points'

/**
 * The kind of record, derived in this order: a closure (`fullClosure`), or a closure that the record
 * limits to some vehicles (`restriction`, which is not a full closure), a partial closure, a weight
 * limit for the whole carriageway (`restriction`, also without a closure), a weight or width limit
 * for a single lane (`laneRestriction`), roadworks, else `unknown`.
 */
export type RestrictionType = 'fullClosure' | 'restriction' | 'partialClosure' | 'laneRestriction' | 'roadworks' | 'unknown'

/**
 * What the restriction type was derived from. `vehicleScope`: a closure management type that the
 * vehicle scope limits to some vehicles. `weightLimit`: a weight limit for the whole carriageway on
 * a record that reports no closure and closes no lane. `laneRestriction`: a weight or width limit
 * for a single lane, or a width limit for the whole carriageway. `laneImpact`: the lane counts of the
 * impact (numberOfOperationalLanes, numberOfLanesRestricted, originalNumberOfLanes) of a record
 * without lane status, as in DATEX II v3.
 */
export type TypeBasis = 'managementType' | 'laneStatus' | 'laneImpact' | 'recordType' | 'vehicleScope' | 'weightLimit' | 'laneRestriction' | 'none'

export type Severity = 'error' | 'warning' | 'info'

/** Validation layer a finding belongs to. The UI keeps these visibly apart. */
export type FindingLayer =
  | 'xml'
  | 'datex'
  | 'xsd'
  | 'profile'
  | 'extension'
  | 'semantic'
  | 'location'
  | 'lanes'
  | 'passability'
  | 'rtti'

export interface Finding {
  ruleId: string
  severity: Severity
  layer: FindingLayer
  /** One-line, human-readable statement. */
  message: string
  /** Longer explanation, assumptions and what to check. */
  explanation?: string
  situationId?: string
  recordIds?: string[]
  xmlPath?: string
  line?: number
  column?: number
  rawValue?: string
  remedy?: string
}

export type NormalizedLaneStatus = 'open' | 'closed' | 'restricted' | 'noStopping' | 'other' | 'unknown'

export interface LaneState {
  source: 'datex2'
  /** Position in the lane-status string (0-based, lanes only). */
  laneReference?: string
  /** `direction` = direction of the location, `oncoming` = opposite carriageway. */
  direction?: 'direction' | 'oncoming' | 'both'
  rawStatus?: string
  normalizedStatus?: NormalizedLaneStatus
  /** Field the value came from. */
  field?: 'laneStatusCoded' | 'extendedLaneStatusCoded'
  xmlPath?: string
  validFrom?: string
  validTo?: string
}

export interface LaneCode {
  field: 'laneStatusCoded' | 'extendedLaneStatusCoded'
  value: string
  xmlPath: string
}

export interface LaneImpact {
  numberOfLanesRestricted?: number
  originalNumberOfLanes?: number
  numberOfOperationalLanes?: number
  capacityRemaining?: number
}

/** One OpenLR location reference point as written in the feed (structured encoding). */
export interface OpenlrLrp {
  lat?: number
  lon?: number
  /** Coordinate text as written, kept for messages about invalid values. */
  rawLat?: string
  rawLon?: string
  /** Functional road class, normalised to `FRC0`…`FRC7` when recognised. */
  frc?: string
  fow?: string
  bearing?: number
  /** Lowest FRC to the next LRP. */
  lfrcnp?: string
  /** Distance to the next LRP in metres. */
  dnp?: number
  /** True for `openlrLastLocationReferencePoint`. */
  last: boolean
  xmlPath: string
}

/** An OpenLR location reference found in a record's location (see `src/location/openlr.ts`). */
export interface OpenlrReference {
  encoding: 'structured' | 'binary'
  kind: 'line' | 'point' | 'area' | 'unknown'
  /** Direction section of a line (`OpenlrLinear`). */
  role?: 'firstDirection' | 'oppositeDirection'
  /** Point reference type, e.g. `OpenlrPointAlongLine`. */
  pointType?: string
  lrps: OpenlrLrp[]
  positiveOffset?: number
  negativeOffset?: number
  orientation?: string
  sideOfRoad?: string
  /** Length of the binary text (binary encoding only). */
  binaryLength?: number
  xmlPath: string
}

export interface LaneDetail {
  /** `laneNumber` values (supplementaryPositionalDescription / carriageway / lane). */
  laneNumbers: string[]
  /** `laneUsage` values. */
  laneUsages: string[]
  /** True when a `lane` element carries both laneNumber and laneUsage. */
  laneNumberWithUsage: boolean
  /**
   * True when a `lane` element carries a laneUsage without laneNumber (RRP-RTTI lane closures: use them
   * jointly for lanes with a non-generic usage). `hardShoulder` does not count: the hard shoulder is not
   * a numbered lane (laneNumber 1 is the lane next to it) and is not counted as a driving lane.
   */
  laneUsageWithoutNumber: boolean
  residualRoadWidth?: number
}

/** A time of day as written in the feed, e.g. `22:00:00` or `22:00:00+01:00`. */
export interface TimeOfDayRange {
  from: string
  to: string
}

/** One `day / week / month` recurrence (`recurringDayWeekMonthPeriod`). An empty list means "every". */
export interface Recurrence {
  /** `monday` … `sunday`. */
  days: string[]
  /** `firstWeekOfMonth` … `fifthWeekOfMonth`. */
  weeks: string[]
  /** `january` … `december`. */
  months: string[]
  /**
   * Local names of restricting elements the viewer reads but does not evaluate, for example
   * `recurringSpecialDay` or the DATEX II v3 `applicableInstanceOfDayWithinMonth`. A period with such an
   * element counts as scheduled, and `isActiveAt` answers `unknown` when only these could decide.
   */
  unresolved?: string[]
}

/** A `validPeriod` or `exceptionPeriod`. Recurrences narrow the interval; without any, the whole interval counts. */
export interface ValidityPeriod {
  /** `startOfPeriod` and `endOfPeriod` as written. */
  from?: string
  to?: string
  name?: string
  /** `recurringTimePeriodOfDay` entries (alternatives). */
  timesOfDay: TimeOfDayRange[]
  /** `recurringDayWeekMonthPeriod` entries (alternatives). Empty elements are dropped. */
  recurrences: Recurrence[]
}

/** The validity of a record: overall window, status and periods. */
export interface ValidityInfo {
  /** `validityStatus`, e.g. `definedByValidityTimeSpec`, `active`, `suspended`. */
  status?: string
  /** `overallStartTime` and `overallEndTime` as written. */
  from?: string
  to?: string
  periods: ValidityPeriod[]
  exceptions: ValidityPeriod[]
  /** Any period element is present, even one that restricts nothing (RTTI schedule capability). */
  declaresPeriods: boolean
  /** `continuous`: in force without a break from `from` to `to`. `scheduled`: only at certain times. */
  schedule: 'continuous' | 'scheduled'
}

/** An element of a `VehicleCharacteristics` that is a criterion, e.g. gross weight greater than 12. */
export interface VehicleCriterion {
  /** Element name of the value, e.g. `grossVehicleWeight`, `vehicleHeight`, `fuelType`. */
  name: string
  /** `comparisonOperator`, e.g. `greaterThan`, when given. */
  operator?: string
  value: string
  /** `typeOfWeight` of a weight criterion (DATEX II v3): `actual` or `maximumPermitted`, when given. */
  typeOfWeight?: string
}

/** A `laneRestriction` that carries a weight or a width (German roadworks profile, `impactExtended`). */
export interface LaneRestrictionInfo {
  /** `LaneEnum` value, e.g. `lane1` or `allLanesCompleteCarriageway`. */
  lane: string
  /** `maxVehicleWeight` as published (the profile says tonnes, some feeds publish kilograms). */
  maxVehicleWeight?: number
  /** `minLaneWidth` in metres. */
  minLaneWidth?: number
}

/** Which vehicles a record applies to or restricts. */
export interface VehicleScope {
  /**
   * True when the record is limited to vehicles with certain characteristics: it has a
   * `forVehiclesWithCharacteristicsOf` selector with content, or a weight limit for the whole
   * carriageway (`allLanesCompleteCarriageway`), which no heavier vehicle may use. A selector whose
   * content the viewer does not read still counts. A reported closure (`roadClosed`,
   * `carriagewayClosures`) with `limited` true has the type `restriction` (basis `vehicleScope`), and
   * so does a record with a whole-carriageway weight limit that reports no closure and closes no lane
   * (basis `weightLimit`). A record that closes lanes, by its management type or its lane status,
   * keeps its type (`partialClosure`, or `fullClosure` for all lanes) with `limited` true. Use
   * `type === 'restriction'` to ask whether a record is a restriction. Only the selector names the
   * vehicles; a weight limit alone is read as the vehicles, not stated.
   */
  limited: boolean
  /** True when a selector has content the viewer does not read (v3 `emissions`, other elements). It still limits the record. */
  uninterpreted?: boolean
  /** Elements the scope was read from. `vehicleCharacteristics` (vehicles involved) never limits a record. */
  sources: Array<'forVehiclesWithCharacteristicsOf' | 'vehicleCharacteristics' | 'laneRestriction' | 'residualHeight'>
  vehicleTypes: string[]
  loadTypes: string[]
  criteria: VehicleCriterion[]
  laneRestrictions: LaneRestrictionInfo[]
  /** Weight limit for the whole carriageway, as published. */
  carriagewayMaxWeight?: number
  /** `residualHeight` (metres): the largest height that can pass. A clearance, not a closure scope. */
  residualHeight?: number
  /** One line per `forVehiclesWithCharacteristicsOf` selector with content, e.g. `lorry; grossVehicleWeight > 12`. */
  selectors: string[]
  /** One line per selector or limit, for lists and tooltips. */
  summary: string[]
  xmlPath?: string
}

export interface SourceSpan {
  /** Character offsets in the decoded document. */
  start: number
  end: number
  line: number
}

export interface RoadEvent {
  /** situationRecord id. */
  id: string
  /**
   * True for the `overallSituation` of a situation (`Situation.overall`), which is a situation record
   * of its own and not one of the situation's `situationRecord` elements.
   */
  overall?: boolean
  version?: string
  situationId: string
  publicationId?: string
  /** `xsi:type` of the situation record, e.g. `MaintenanceWorks`. */
  recordType?: string
  type: RestrictionType
  typeBasis: TypeBasis
  /** Raw `roadOrCarriagewayOrLaneManagementType` value(s). */
  managementTypes: string[]
  complianceOption?: string
  causeType?: string
  /** Situation record ids named as cause (`managedCause`). */
  causeRecordIds: string[]
  description?: string
  comments: Array<{ type?: string; lang?: string; text: string }>
  validity: ValidityInfo
  geometry?: Geometry
  geometryConfidence: GeometryConfidence
  /** Explanation of where the geometry came from or why there is none. */
  geometryNote?: string
  /** Location element the drawn geometry was built from. */
  geometrySource?: GeometrySource
  /** Set when a gmlLineString is labelled EPSG:25832 or EPSG:25833 but its coordinates are degrees: not drawn, not checked. */
  crsLabelMismatch?: 'EPSG:25832' | 'EPSG:25833'
  /** Distinct srsName values of the record's gmlLineStrings, as written. For the profile checks. */
  gmlSrsNames?: string[]
  /** Location referencing methods present in the record (gmlLineString, alertC, openlr, …). */
  locationMethods: string[]
  roadNumber?: string
  roadName?: string
  carriageway?: string
  direction?: string
  laneCodes: LaneCode[]
  laneStates: LaneState[]
  laneImpact: LaneImpact
  /** `situationRecordCreationTime`. */
  createdAt?: string
  /** `situationRecordVersionTime`. */
  versionTime?: string
  /** `situationRecordFirstSupplierVersionTime`. */
  firstSupplierVersionTime?: string
  probabilityOfOccurrence?: string
  /** `urgentRoadworks` (v2) as a boolean. */
  urgentRoadworks?: boolean
  roadworksDuration?: string
  /** `mobilityType` (e.g. `mobile`, `stationary`). */
  mobilityType?: string
  /** Work type values: maintenanceWorkType, constructionWorkType (v3), roadMaintenanceType (v2). */
  workTypes: string[]
  /**
   * `roadworksLayout` as written (German roadworks profiles, `roadworksExtended`): the RSA standard plan
   * (*Regelplan*) of the works, e.g. `B I/5`. Publishers write it in different ways, some as free text.
   */
  roadworksLayout?: string
  /** `operatorActionStatus` / `actionStatus` (e.g. `implemented`, `terminated`). */
  operatorActionStatus?: string
  laneDetail: LaneDetail
  speedManagementTypes: string[]
  temporarySpeedLimit?: number
  generalNetworkManagementTypes: string[]
  /** The vehicles the record applies to or is limited to, when it says so. */
  vehicleScope?: VehicleScope
  /** Raw `directionRelativeOnLinearSection` (relative to the linear element, not to a polyline). */
  directionRelative?: string
  /** Raw `directionBoundOnLinearSection` (compass or ring direction). */
  directionBound?: string
  /** Raw `alertCAffectedDirection`. */
  alertCAffectedDirection?: string
  /** `xsi:type` of the `linearElement` the direction refers to, e.g. `LinearElementByCode`. */
  linearElementKind?: string
  /** Largest number of significant decimals in the record's coordinate text. */
  coordinateDecimals?: number
  /** `lengthAffected` in metres (supplementaryPositionalDescription), when given. */
  lengthAffected?: number
  /** Set when a gmlLineString has zero length (all positions equal): that position as [lat, lon]. */
  zeroLengthLine?: [lat: number, lon: number]
  /** Explicit latitude/longitude points of the record (pointCoordinates, display points). */
  referencePoints: Array<[lat: number, lon: number]>
  /** OpenLR references in the location (decoded when structured). */
  openlr: OpenlrReference[]
  xmlPath: string
  span: SourceSpan
  situationSpan: SourceSpan
  sourceProfile?: string
  warnings: string[]
}

export interface Situation {
  id: string
  version?: string
  severity?: string
  recordIds: string[]
  /** Ids of related situations (v3 `relatedSituation`). */
  relatedSituationIds: string[]
  /**
   * The `overallSituation` of the German roadworks profiles (`situationExtension/situationExtended`):
   * a situation record of its own that sums the situation up. It is read like a record, with a
   * location, but it is not one of `recordIds` and not in `AnalysisResult.events`: no check, no
   * passability and no RTTI indicator looks at it. A `managedCause` link to it resolves to it.
   */
  overall?: RoadEvent
  span: SourceSpan
  xmlPath: string
}

export type Passability = 'passable' | 'restricted' | 'closed' | 'conditional' | 'conflicting' | 'unknown'

export type LaneEvidence = 'closure' | 'partial' | 'parking_stopping_only' | 'open' | 'absent' | 'unknown'

/**
 * What a router should do with a record. `block_for_vehicles`: the road is closed only for the
 * vehicles in the record's `vehicleScope`, so block it for matching vehicles and keep it open for others.
 */
export type RoutingAction = 'block' | 'do_not_block' | 'manual_review' | 'block_for_vehicles'

export interface PassabilityFinding {
  ruleId: string
  situationId: string
  recordIds: string[]
  classification: Passability
  reportedClosure: boolean
  laneEvidence: LaneEvidence
  severity: Severity
  evidence: Array<{ recordId: string; xmlPath?: string; rawValue?: string; interpretation: string }>
  routingAction: RoutingAction
  assumptions: string[]
  message: string
}

export interface RecordPassability {
  recordId: string
  classification: Passability
  /** Whether this record itself claims a full closure. */
  reportedClosure: boolean
  laneEvidence: LaneEvidence
  routingAction: RoutingAction
  /** The vehicles the record is limited to, when it says so (always set with `block_for_vehicles`). */
  vehicleScope?: VehicleScope
  reasons: string[]
}

export interface NamespaceInfo {
  uri: string
  prefixes: string[]
  elementCount: number
  /** Most frequent element local names in this namespace (name → count). */
  topElements: Record<string, number>
  classification: NamespaceClass
}

export type NamespaceClass =
  | 'datex2-base'
  | 'datex2-other'
  | 'infrastructure'
  | 'foreign'

export interface ExtensionUse {
  /** Element that opens the extension (e.g. `impactExtension`, `_situationRecordExtension`). */
  container: string
  mechanism: 'v2-extension' | 'v3-extension' | 'foreign-namespace'
  count: number
  /** Element names found inside the extension (name → count). */
  contents: Record<string, number>
}

export interface FeedMeta {
  datexVersion: DatexVersion
  modelBaseVersion?: string
  rootElement?: string
  rootNamespace?: string
  /** Publication type, e.g. `SituationPublication`. */
  publicationType?: string
  publicationTime?: string
  country?: string
  nationalIdentifier?: string
  lang?: string
  soapEnvelope: boolean
  hasDoctype: boolean
  namespaces: NamespaceInfo[]
  extensions: ExtensionUse[]
  elementCount: number
  maxDepth: number
  characters: number
  compressed: boolean
  encoding: string
  /** Statistics used for axis-order detection of gml posList values. */
  axisOrder: AxisOrderDecision
}

export type AxisOrder = 'latlon' | 'lonlat'

export interface AxisOrderDecision {
  order: AxisOrder
  /** How the order was chosen. */
  basis: 'specification' | 'reference-points' | 'override'
  votesLatLon: number
  votesLonLat: number
}

export interface WellFormedness {
  ok: boolean
  error?: { message: string; line: number; column: number }
}

export interface AnalysisResult {
  fileName?: string
  wellFormed: WellFormedness
  meta: FeedMeta
  situations: Situation[]
  events: RoadEvent[]
  findings: Finding[]
  /** Findings per rule beyond the stored cap are counted, not stored. */
  findingCounts: Record<string, number>
  passability: PassabilityFinding[]
  recordPassability: Record<string, RecordPassability>
  profileId: string
  /** RTTI 5-Star indicators (https://tisa.org/rtti-5-star-rating-specification/). */
  rtti?: RttiAssessment
  durationMs: number
}

// RTTI 5-Star indicators. Plain data so the result can cross the worker boundary.

export type RttiUseCase = 'plannedRoadworks' | 'unplannedRoadworks' | 'plannedClosure' | 'unplannedClosure'

export type RttiWeight = 'critical' | 'high' | 'medium' | 'low'

export interface RttiCriterionResult {
  id: string
  name: string
  weight: RttiWeight
  /** `ceiling`: the file caps the level; `info`: shown without a level; `not-from-file`: needs other evidence. */
  kind: 'ceiling' | 'info' | 'not-from-file'
  /** 0–5; 0 means even 1★ is not met. Set when kind is `ceiling`. */
  ceiling?: number
  /** One-line summary of the evidence. */
  evidence: string
  /** What each star level requires in the spec table (index 0 = 1★). */
  levels?: string[]
  /** Records per level or category, e.g. `[{ label: '5★', count: 12 }]`. */
  distribution?: Array<{ label: string; count: number }>
  /** Records that limit the ceiling (capped). */
  recordIds?: string[]
  /** Total number of limiting records (before capping). */
  recordCount?: number
  /** Finding rule ids with details. */
  ruleIds?: string[]
  /** For `not-from-file`: what would be needed. */
  needs?: string
  /** Sub-criterion of another criterion (e.g. direction under linear referencing). */
  parent?: string
  /** Assumptions made for this criterion. */
  notes?: string[]
}

export interface RttiUseCaseResult {
  useCase: RttiUseCase
  label: string
  /** Spec table the thresholds come from, e.g. `Table 15`. */
  table: string
  situationIds: string[]
  recordIds: string[]
  /** How planned/unplanned was decided, e.g. `{ 'lead time ≥ 24 h': 40 }`. */
  basis: Record<string, number>
  criteria: RttiCriterionResult[]
}

/** Why one record holds down a criterion (shown in the inspector's QA tab). */
export interface RttiRecordNote {
  criterion: string
  name: string
  weight?: RttiWeight
  /** The level this record alone allows (0–5), when the criterion has a per-record level. */
  level?: number
  text: string
  ruleIds?: string[]
}

export interface RttiAssessment {
  specVersion: string
  specUrl: string
  useCases: RttiUseCaseResult[]
  /** Use case of every rated record. */
  recordUseCase: Record<string, RttiUseCase>
  /** Per record: the criteria it holds down and why. Records without notes hold nothing down. */
  recordNotes: Record<string, RttiRecordNote[]>
  /** Per record that is not rated: the reason. */
  notRated: Record<string, string>
  /** Records not rated, grouped by reason. */
  outOfScope: Array<{ reason: string; recordIds: string[] }>
  /** Feed-wide notes (e.g. static speed limits not applicable). */
  notes: string[]
  /** OpenLR summary for the feed. */
  openlr: OpenlrSummary
}

export interface OpenlrSummary {
  records: number
  recordsWithOpenlr: number
  structured: number
  binary: number
  lines: number
  points: number
  areas: number
  lrps: number
  validLrps: number
}
