// Passability analysis across the records of a situation (concept §4.7, §5.6).
//
// Source statements (an explicit closure), lane evidence (laneStatusCoded / extended) and the
// cause links between records are evaluated separately and then compared. The result is an
// analysis hypothesis, never a legal statement about whether a road may be used.

import { laneEvidenceOf, oneSideFullyClosed, type LaneCodeSummary } from '../lanes/codes'
import type {
  Finding,
  LaneEvidence,
  Passability,
  PassabilityFinding,
  RecordPassability,
  RoadEvent,
  Situation,
  VehicleScope,
} from '../model'
import { linesOf, matchEvent } from '../matching/score'
import { FULL_CLOSURE_TYPES, laneImpactEvidence } from '../records/normalise'
import { validityOverlap } from '../records/validity'
import { ALL_LANES } from '../records/vehicles'

/** True when the two records' lines cover the same road section (at least half of `a`). */
function sameSection(a: RoadEvent, b: RoadEvent): boolean {
  const la = linesOf(a.geometry)
  const lb = linesOf(b.geometry)
  if (!la.length || !lb.length) return false
  return matchEvent(la, [{ key: 'b', lines: lb }], { bufferM: 30, maxSamples: 60 }).ranked[0]!.components.coverage >= 0.5
}

export interface PassabilityOutput {
  findings: PassabilityFinding[]
  records: Record<string, RecordPassability>
  /** Reference problems (missing or cyclic cause links) as report findings. */
  referenceFindings: Finding[]
}

const LANE_EVIDENCE_TEXT: Record<LaneEvidence, string> = {
  closure: 'all driving lanes closed',
  partial: 'some driving lanes closed',
  parking_stopping_only: 'only no-stopping / no-parking restrictions, no lane closed',
  open: 'all driving lanes open',
  absent: 'no lane status',
  unknown: 'lane status could not be interpreted',
}

/** Evidence lead-in for a closure without a `forVehiclesWithCharacteristicsOf` selector that has content (absent or empty). */
const NO_VEHICLES_NAMED = 'forVehiclesWithCharacteristicsOf names no vehicles'

/** What a closure with a weight limit and no selector with content says about its vehicles (reasons and evidence). */
const WEIGHT_ALONE = `${NO_VEHICLES_NAMED}: the weight limit alone does not say which vehicles the closure applies to.`

/** Assumption for a restriction whose type comes only from a weight limit for the whole carriageway. */
const WEIGHT_LIMIT_ASSUMPTION = 'The weight limit is read as the vehicles the closure applies to; it does not replace forVehiclesWithCharacteristicsOf.'

/** Whether the validity of two records overlaps (explicit periods are compared, recurring ones are not). */
const overlap = (a: RoadEvent, b: RoadEvent) => validityOverlap(a.validity, b.validity)

export function reportsFullClosure(e: RoadEvent): boolean {
  return e.managementTypes.some((t) => FULL_CLOSURE_TYPES.has(t))
}

/** True when the record is in force only at certain times (periods, recurring times, exceptions). */
const scheduled = (e: RoadEvent) => e.validity.schedule === 'scheduled'

/** A statement that vehicles can pass, read from a record: a residual road width or a vehicle weight limit above zero. */
interface PassageStatement {
  /** The value as published, for the evidence. */
  rawValue: string
  /** For a sentence: `residual road width 3.5 m`. */
  text: string
  interpretation: string
}

/**
 * What a record states about vehicles that can pass. A residual road width above zero says that part of
 * the road stays open; a maximum vehicle weight above zero (for the whole carriageway or for one lane)
 * says that vehicles up to that weight are allowed. Zero says that nothing passes, which agrees with
 * closed lanes. The residual height is a clearance and a minimum lane width is not a passage, so
 * neither counts.
 */
function passageStatements(e: RoadEvent): PassageStatement[] {
  const out: PassageStatement[] = []
  const width = e.laneDetail.residualRoadWidth
  if (width !== undefined && width > 0)
    out.push({ rawValue: String(width), text: `a residual road width of ${width} m`, interpretation: `Residual road width ${width} m: part of the road stays open.` })
  for (const l of e.vehicleScope?.laneRestrictions ?? []) {
    if (l.maxVehicleWeight === undefined || l.maxVehicleWeight <= 0) continue
    const where = l.lane === ALL_LANES ? 'the whole carriageway' : l.lane
    out.push({
      rawValue: String(l.maxVehicleWeight),
      text: `a maximum vehicle weight of ${l.maxVehicleWeight} for ${where}`,
      interpretation: `Maximum vehicle weight ${l.maxVehicleWeight} for ${where}: vehicles up to this weight are allowed.`,
    })
  }
  return out
}

/**
 * A record `c` whose lane status closes all lanes, with the closure records it confirms, for DQ-RW-003.
 * The passage is stated by `c`, by a closure record, or by both. `situationId` is the situation of the
 * record that is checked: a closure may take its cause from another situation, and its finding belongs
 * to its own situation, as DQ-RW-001 and DQ-RW-002 do.
 */
interface PassageConflict {
  situationId: string
  c: RoadEvent
  closures: RoadEvent[]
}

function notePassage(conflicts: Map<string, PassageConflict>, situationId: string, c: RoadEvent, closure?: RoadEvent): void {
  const key = `${situationId}\u0000${c.id}`
  let entry = conflicts.get(key)
  if (!entry) conflicts.set(key, (entry = { situationId, c, closures: [] }))
  if (closure && !entry.closures.includes(closure)) entry.closures.push(closure)
}

/**
 * A closure that names its vehicles in `forVehiclesWithCharacteristicsOf`: lanes can stay open for other
 * vehicles, so its lane status and its stated passage say nothing about a closure for all traffic.
 */
const closureForNamedVehicles = (e: RoadEvent) => reportsFullClosure(e) && e.type === 'restriction' && !!e.vehicleScope?.sources.includes('forVehiclesWithCharacteristicsOf')

const statedList = (s: PassageStatement[]) => s.map((x) => x.text).join(' and ')

function passageFinding({ situationId, c, closures }: PassageConflict): PassabilityFinding {
  // Records that state a passage: the one with the lane status, and any closure record with one of its own.
  const holders = [c, ...closures.filter((r) => r !== c)].map((h) => ({ h, stated: passageStatements(h) })).filter((x) => x.stated.length)
  const lanes = laneEvidenceOf(c.laneCodes)
  const assumptions = [
    'Lane status is interpreted with the MDM roadworks profile 04-00-00 alphabet.',
    'A residual road width or a maximum vehicle weight above zero is read as a statement that vehicles can pass. The feed does not say whether the closed lanes or the passage are right.',
  ]
  if (closures.some((r) => r !== c)) assumptions.push('The closure record and the record with the lane status are assumed to describe the same road section and direction.')
  if (holders.some((x) => x.stated.some((s) => s.text.includes('weight')))) assumptions.push('Weights are compared as published: the profile unit is tonnes, but some feeds publish kilograms. Only a value above zero counts, so no unit is assumed.')
  const parts = holders.map(({ h, stated }) =>
    h !== c ? `the closure record (${h.id}) states ${statedList(stated)}` : closures.length && !closures.includes(c) ? `the record with the lane status (${c.id}) also states ${statedList(stated)}` : `the record also states ${statedList(stated)}`,
  )
  return {
    ruleId: 'DQ-RW-003',
    situationId,
    recordIds: [...new Set([c.id, ...closures.map((r) => r.id)])],
    classification: 'conflicting',
    reportedClosure: closures.length > 0,
    laneEvidence: 'closure',
    severity: 'warning',
    evidence: [
      {
        recordId: c.id,
        xmlPath: c.laneCodes.find((x) => x.value === lanes.code)?.xmlPath ?? c.xmlPath,
        rawValue: lanes.code,
        interpretation: `Lane status: ${LANE_EVIDENCE_TEXT.closure}${describeCounts(lanes.summary)}.`,
      },
      ...holders.flatMap(({ h, stated }) => stated.map((s) => ({ recordId: h.id, xmlPath: h.xmlPath, rawValue: s.rawValue, interpretation: s.interpretation }))),
      ...closures.map((r) => ({
        recordId: r.id,
        xmlPath: r.xmlPath,
        rawValue: r.managementTypes.filter((t) => FULL_CLOSURE_TYPES.has(t)).join(', '),
        interpretation: r === c ? 'Record claims a full closure (driving prohibition), and its own lane status closes all lanes.' : `Record claims a full closure (driving prohibition). Its lane evidence is the lane status of ${c.id}.`,
      })),
    ],
    routingAction: 'manual_review',
    assumptions,
    message: `${closures.length ? 'The closed lanes confirm the closure' : 'Lane status closes all lanes'}, but ${parts.join(' and ')}, which leaves a passage.`,
  }
}

export function analysePassability(situations: Situation[], events: RoadEvent[]): PassabilityOutput {
  const byId = new Map<string, RoadEvent>()
  for (const e of events) if (!byId.has(e.id)) byId.set(e.id, e)
  const bySituation = new Map<string, RoadEvent[]>()
  for (const e of events) {
    let list = bySituation.get(e.situationId)
    if (!list) bySituation.set(e.situationId, (list = []))
    list.push(e)
  }

  /** `overallSituation` ids of the German roadworks profiles, with the situation that holds each. */
  const overallRecords = new Map<string, string>()
  for (const sit of situations) if (sit.overall && !overallRecords.has(sit.overall.id)) overallRecords.set(sit.overall.id, sit.id)

  const findings: PassabilityFinding[] = []
  const records: Record<string, RecordPassability> = {}
  const referenceFindings: Finding[] = []
  /** DQ-RW-003, one entry per record that shows the closed lanes; reported once every record is classified. */
  const passage = new Map<string, PassageConflict>()

  for (const sit of situations) {
    const recs = bySituation.get(sit.id) ?? []
    const local = new Map(recs.map((r) => [r.id, r]))

    // Reference graph: missing, cross-situation and cyclic cause links.
    for (const r of recs) {
      for (const cid of r.causeRecordIds) {
        if (local.has(cid)) continue
        if (byId.has(cid)) {
          referenceFindings.push({
            ruleId: 'REF-003',
            severity: 'info',
            layer: 'semantic',
            message: `Cause record ${cid} is in another situation (${byId.get(cid)!.situationId}).`,
            situationId: sit.id,
            recordIds: [r.id, cid],
            xmlPath: r.xmlPath,
          })
        } else if (overallRecords.has(cid)) {
          // The link resolves: the overall record is a situation record of its own, outside `situationRecord`. It is
          // not analysed, so nothing of the cause is checked.
          const holder = overallRecords.get(cid)!
          referenceFindings.push({
            ruleId: 'REF-004',
            severity: 'info',
            layer: 'semantic',
            message: `Cause record ${cid} referenced by ${r.id} is the overall record of ${holder === sit.id ? 'its situation' : `situation ${holder}`}, not one of the situation records.`,
            explanation:
              'The link resolves to the overallSituation in situationExtension. The viewer shows that record but does not analyse it, so lane or restriction evidence of the cause is not checked. Records usually name another situation record as their cause.',
            situationId: sit.id,
            recordIds: [r.id],
            xmlPath: r.xmlPath,
            rawValue: cid,
          })
        } else {
          referenceFindings.push({
            ruleId: 'REF-001',
            severity: 'warning',
            layer: 'semantic',
            message: `Cause record ${cid} referenced by ${r.id} is not in the file.`,
            explanation: 'The referenced situation record could not be resolved. Lane or restriction evidence of the cause cannot be checked.',
            situationId: sit.id,
            recordIds: [r.id],
            xmlPath: r.xmlPath,
            rawValue: cid,
          })
        }
      }
    }
    for (const cycle of findCycles(recs, local)) {
      referenceFindings.push({
        ruleId: 'REF-002',
        severity: 'warning',
        layer: 'semantic',
        message: `Cause references form a cycle: ${cycle.join(' → ')}.`,
        situationId: sit.id,
        recordIds: cycle,
      })
    }

    for (const r of recs) records[r.id] = classifyRecord(r, sit, recs, byId, findings, passage)
  }
  for (const conflict of passage.values()) {
    findings.push(passageFinding(conflict))
    // The record with the lane status is half of the contradiction, also when only a closure record states the passage.
    const rec = records[conflict.c.id]
    if (rec && rec.classification !== 'conflicting') {
      rec.classification = 'conflicting'
      rec.routingAction = 'manual_review'
      for (const h of conflict.closures) {
        const stated = passageStatements(h)
        if (stated.length) rec.reasons.push(`The closure record ${h.id} states ${statedList(stated)}, which leaves a passage (DQ-RW-003).`)
      }
    }
  }
  return { findings, records, referenceFindings }
}

function findCycles(recs: RoadEvent[], local: Map<string, RoadEvent>): string[][] {
  const cycles: string[][] = []
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (id: string) => {
    state.set(id, 1)
    stack.push(id)
    for (const c of local.get(id)?.causeRecordIds ?? []) {
      if (!local.has(c)) continue
      if (state.get(c) === 1) cycles.push([...stack.slice(stack.indexOf(c)), c])
      else if (!state.has(c)) visit(c)
    }
    stack.pop()
    state.set(id, 2)
  }
  for (const r of recs) if (!state.has(r.id)) visit(r.id)
  return cycles
}

function classifyRecord(
  r: RoadEvent,
  sit: Situation,
  recs: RoadEvent[],
  byId: Map<string, RoadEvent>,
  out: PassabilityFinding[],
  passage: Map<string, PassageConflict>,
): RecordPassability {
  const reportedClosure = reportsFullClosure(r)
  const own = laneEvidenceOf(r.laneCodes)
  const causes = r.causeRecordIds.map((id) => byId.get(id)).filter((x): x is RoadEvent => !!x)
  const causeLanes = causes
    .map((c) => ({ c, ...laneEvidenceOf(c.laneCodes) }))
    .filter((x) => x.evidence !== 'absent')
  const reasons: string[] = []

  if (reportedClosure) {
    // Lane evidence for the closure claim: own lane status first, else that of the cause records.
    const evidenceSet = own.evidence !== 'absent' ? [{ c: r, ...own }] : causeLanes
    const kinds = new Set(evidenceSet.map((e) => e.evidence))
    reasons.push(`Reports ${r.managementTypes.filter((t) => FULL_CLOSURE_TYPES.has(t)).join(', ')}.`)

    // A restriction: the closure applies only to vehicles with certain characteristics.
    const restriction = r.type === 'restriction'
    // forVehiclesWithCharacteristicsOf names those vehicles. A weight limit alone does not: it is read as
    // the vehicles, but the profile gives it no such meaning, so open lanes still contradict the closure.
    if (restriction) reasons.push(`Restricted for vehicles with characteristics of ${characteristics(r)}.`)
    if (closureForNamedVehicles(r)) {
      // Open lanes do not contradict it: they stay open for the other vehicles.
      const ev: LaneEvidence = kinds.has('closure') ? 'closure' : evidenceSet[0]?.evidence ?? 'absent'
      reasons.push('Lane status is not compared with the restriction: lanes can stay open for other vehicles.')
      const [classification, routingAction] = closureOutcome(r)
      return finish(r, classification, true, ev, routingAction, reasons)
    }
    if (restriction) reasons.push(WEIGHT_ALONE)

    // Open, partly open or stopping-ban lanes of a cause record that does not overlap in time with the
    // closure say nothing about it, for DQ-RW-001 as well as DQ-RW-002. The closure's own lane status
    // always counts, and so does a cause that closes all lanes or whose lane codes cannot be read.
    const timely = evidenceSet.filter((e) => e.c === r || e.evidence === 'closure' || e.evidence === 'unknown' || overlap(r, e.c) !== 'no')
    const timelyKinds = new Set(timely.map((e) => e.evidence))

    // DQ-RW-001: the claim is not corroborated; linked lanes only carry stopping/parking bans.
    if (timelyKinds.has('parking_stopping_only') && !timelyKinds.has('closure') && !timelyKinds.has('partial')) {
      const linked = timely.filter((e) => e.evidence === 'parking_stopping_only')
      const timing = linked.map((e) => (e.c === r ? 'yes' : overlap(r, e.c)))
      const independent = recs.filter(
        (o) =>
          o !== r &&
          !r.causeRecordIds.includes(o.id) &&
          // A restriction does not corroborate a closure for all traffic.
          o.type !== 'restriction' &&
          overlap(r, o) !== 'no' &&
          sameSection(r, o) &&
          (laneEvidenceOf(o.laneCodes).evidence === 'closure' || (reportsFullClosure(o) && o.causeRecordIds.some((id) => laneEvidenceOf(byId.get(id)?.laneCodes ?? []).evidence === 'closure'))),
      )
      const assumptions = [
        'Lane status is interpreted with the MDM roadworks profile 04-00-00 alphabet (P/H = no stopping).',
        'The closure record and its cause are assumed to describe the same road section and direction.',
        'Other records count as independent closure evidence only if their line covers the same section (30 m buffer) at an overlapping time.',
      ]
      if (timing.includes('unknown')) assumptions.push('The validity periods could not be compared (a time is missing, recurring times are used, or exceptions apply); they are assumed to overlap.')
      const f: PassabilityFinding = {
        ruleId: 'DQ-RW-001',
        situationId: sit.id,
        recordIds: [r.id, ...linked.filter((e) => e.c !== r).map((e) => e.c.id)],
        classification: 'conflicting',
        reportedClosure: true,
        laneEvidence: 'parking_stopping_only',
        severity: 'warning',
        evidence: [
          {
            recordId: r.id,
            xmlPath: r.xmlPath,
            rawValue: r.managementTypes.join(', '),
            interpretation: restriction
              ? `Record claims a closure with a weight limit (driving prohibition). ${WEIGHT_ALONE}`
              : 'Record claims a full closure (driving prohibition).',
          },
          ...linked.map((e) => ({
            recordId: e.c.id,
            xmlPath: e.c.laneCodes.find((c) => c.value === e.code)?.xmlPath ?? e.c.xmlPath,
            rawValue: e.code,
            interpretation: `Lane status: ${LANE_EVIDENCE_TEXT[e.evidence]}${describeCounts(e.summary)}.`,
          })),
        ],
        routingAction: 'manual_review',
        assumptions,
        message: `Possible incorrect ${restriction ? 'closure with a weight limit' : 'road closure'}: the linked record indicates only a stopping/parking prohibition.${
          independent.length ? ' Other records in the situation report a closure, so this needs review rather than correction.' : ''
        }`,
      }
      if (restriction) f.assumptions.push(WEIGHT_LIMIT_ASSUMPTION)
      if (independent.length) f.assumptions.push(`Independent closure evidence in: ${independent.map((o) => o.id).join(', ')}.`)
      out.push(f)
      reasons.push('Conflicts with linked lane status (DQ-RW-001).')
      return finish(r, 'conflicting', true, 'parking_stopping_only', 'manual_review', reasons)
    }

    // DQ-RW-002: the lane status leaves lanes open although a full closure is reported.
    if (!timelyKinds.has('closure') && (timelyKinds.has('partial') || timelyKinds.has('open'))) {
      const partial = timelyKinds.has('partial')
      const sides = partial && timely.filter((e) => e.evidence === 'partial').every((e) => e.summary && oneSideFullyClosed(e.summary))
      if (sides) {
        reasons.push('Lane status closes every lane of one direction: read as a one-direction closure.')
        const [classification, routingAction] = closureOutcome(r)
        return finish(r, classification, true, 'partial', routingAction, reasons)
      }
      const laneEvidence: LaneEvidence = partial ? 'partial' : 'open'
      out.push({
        ruleId: 'DQ-RW-002',
        situationId: sit.id,
        recordIds: [r.id, ...timely.filter((e) => e.c !== r).map((e) => e.c.id)],
        classification: 'conflicting',
        reportedClosure: true,
        laneEvidence,
        severity: 'warning',
        evidence: [
          ...timely.map((e) => ({
            recordId: e.c.id,
            xmlPath: e.c.xmlPath,
            rawValue: e.code,
            interpretation: `Lane status: ${LANE_EVIDENCE_TEXT[e.evidence]}${describeCounts(e.summary)}.`,
          })),
          {
            recordId: r.id,
            xmlPath: r.xmlPath,
            rawValue: r.managementTypes.filter((t) => FULL_CLOSURE_TYPES.has(t)).join(', '),
            interpretation: restriction
              ? WEIGHT_ALONE
              : `${NO_VEHICLES_NAMED}: nothing limits the closure to some vehicles.`,
          },
        ],
        routingAction: 'manual_review',
        assumptions: [
          'The closure and the lane status are assumed to describe the same section and time.',
          ...(restriction ? [WEIGHT_LIMIT_ASSUMPTION] : []),
        ],
        message: restriction
          ? `Closure with a weight limit reported, but the linked lane status keeps ${partial ? 'lanes in both directions' : 'all lanes'} open and forVehiclesWithCharacteristicsOf does not name the vehicles.`
          : partial
            ? 'Full closure reported, but the linked lane status keeps lanes in both directions open.'
            : 'Full closure reported, but the linked lane status keeps all lanes open.',
      })
      reasons.push(partial ? 'Lane status leaves lanes open in both directions (DQ-RW-002).' : 'Lane status keeps all lanes open (DQ-RW-002).')
      return finish(r, 'conflicting', true, laneEvidence, 'manual_review', reasons)
    }

    // DQ-RW-003: the closed lanes confirm the closure, but a passage is stated: by the closure record
    // itself, or by each record that shows the closed lanes. If one of those states none, the closure
    // stands on it and the passage is that record's own contradiction at most. The closed lanes of a
    // closure for named vehicles are no evidence here: they can stay open for all other vehicles.
    const closing = timely.filter((e) => e.evidence === 'closure' && !closureForNamedVehicles(e.c))
    const ownPassage = passageStatements(r)
    if (closing.length && (ownPassage.length || closing.every((e) => passageStatements(e.c).length))) {
      reasons.push('Lane status confirms that all lanes are closed.')
      for (const e of closing) notePassage(passage, sit.id, e.c, r)
      const holders = new Set([...(ownPassage.length ? [r] : []), ...closing.map((e) => e.c).filter((c) => passageStatements(c).length)])
      for (const h of holders) reasons.push(`${h === r ? 'The record' : `Cause record ${h.id}`} also states ${statedList(passageStatements(h))}, which leaves a passage (DQ-RW-003).`)
      return finish(r, 'conflicting', true, 'closure', 'manual_review', reasons)
    }

    const ev: LaneEvidence = timelyKinds.has('closure') ? 'closure' : timely[0]?.evidence ?? 'absent'
    if (ev === 'closure') reasons.push('Lane status confirms that all lanes are closed.')
    else if (ev === 'unknown') reasons.push('Lane status could not be interpreted, so it does not corroborate the closure claim.')
    else if (timely.length < evidenceSet.length) reasons.push('Linked lane status does not overlap in time with the closure.')
    else reasons.push('No lane status available to corroborate the closure claim.')
    const [classification, routingAction] = closureOutcome(r)
    return finish(r, classification, true, ev, routingAction, reasons)
  }

  // No explicit closure claim: classify by lane evidence.
  const ev = own.evidence !== 'absent' ? own.evidence : 'absent'
  if (ev === 'closure') {
    reasons.push('All driving lanes are closed according to the lane status (inferred, no explicit closure).')
    const stated = passageStatements(r)
    if (stated.length) {
      // The same record leaves a passage open: lane status and passage cannot both be right.
      notePassage(passage, sit.id, r)
      reasons.push(`The record also states ${stated.map((s) => s.text).join(' and ')}, which leaves a passage (DQ-RW-003).`)
      return finish(r, 'conflicting', false, ev, 'manual_review', reasons)
    }
    return finish(r, scheduled(r) ? 'conditional' : 'closed', false, ev, 'manual_review', reasons)
  }
  if (ev === 'absent' && r.typeBasis === 'laneImpact' && r.type === 'fullClosure') {
    // No lane status (DATEX II v3 has none): the impact says no lane of the record's direction is operational.
    reasons.push(`No lane is operational according to the impact (${describeImpact(r)}): inferred, no explicit closure.`)
    return finish(r, scheduled(r) ? 'conditional' : 'closed', false, ev, 'manual_review', reasons)
  }
  if (r.type === 'restriction') {
    // A weight limit for the whole carriageway without a closure or a closed lane: every lane is open
    // to the vehicles up to the limit, and to no others.
    reasons.push(`Restricted for vehicles with characteristics of ${characteristics(r)}.`)
    if (ev === 'open') reasons.push('All driving lanes open according to the lane status.')
    else if (ev === 'parking_stopping_only') reasons.push('Only stopping/parking restrictions. A stopping ban is not a driving ban.')
    else if (ev === 'unknown') reasons.push('Lane status contains unknown codes.')
    const [classification, routingAction] = closureOutcome(r)
    return finish(r, classification, false, ev, routingAction, reasons)
  }
  if (ev === 'partial' || r.type === 'partialClosure' || r.type === 'laneRestriction') {
    reasons.push(
      ev === 'partial'
        ? 'Some lanes closed.'
        : r.type === 'laneRestriction'
          ? `Lane restrictions: ${laneRestrictionLines(r).join('; ')}.`
          : r.typeBasis === 'laneImpact'
            ? `Fewer lanes are operational than the road has, according to the impact (${describeImpact(r)}).`
            : `Management type ${r.managementTypes.join(', ')}.`,
    )
    // A weight limit for the whole carriageway holds for the lanes that stay open as well: heavier
    // vehicles are kept off the road, as for a record without closed lanes.
    if (r.vehicleScope?.carriagewayMaxWeight !== undefined) {
      reasons.push(`Restricted for vehicles with characteristics of ${characteristics(r)}.`)
      const [classification, routingAction] = limitedOutcome(r)
      return finish(r, classification, false, ev, routingAction, reasons)
    }
    return finish(r, scheduled(r) ? 'conditional' : 'restricted', false, ev, 'do_not_block', reasons)
  }
  if (ev === 'parking_stopping_only') {
    reasons.push('Only stopping/parking restrictions. A stopping ban is not a driving ban.')
    return finish(r, 'passable', false, ev, 'do_not_block', reasons)
  }
  if (ev === 'open') {
    reasons.push('All driving lanes open according to the lane status.')
    return finish(r, 'passable', false, ev, 'do_not_block', reasons)
  }
  if (ev === 'absent' && laneImpactEvidence(r.laneImpact) === 'open') {
    reasons.push(`All lanes operational and none restricted according to the impact (${describeImpact(r)}).`)
    return finish(r, 'passable', false, ev, 'do_not_block', reasons)
  }
  reasons.push(ev === 'unknown' ? 'Lane status contains unknown codes.' : 'No closure claim and no lane status.')
  return finish(r, 'unknown', false, ev, 'do_not_block', reasons)
}

/**
 * What a closure that no lane evidence contradicts comes to: closed, or restricted for some vehicles
 * when the record is a restriction; conditional when it applies only at certain times. A restriction
 * without a closure (a weight limit for the whole carriageway) comes to the same, so the vehicles it
 * names are kept off the road.
 */
function closureOutcome(r: RoadEvent): [Passability, RecordPassability['routingAction']] {
  if (r.type === 'restriction') return limitedOutcome(r)
  return scheduled(r) ? ['conditional', 'manual_review'] : ['closed', 'block']
}

/** Restricted for some vehicles: blocked for them, or to be reviewed when it applies only at certain times. */
function limitedOutcome(r: RoadEvent): [Passability, RecordPassability['routingAction']] {
  return scheduled(r) ? ['conditional', 'manual_review'] : ['restricted', 'block_for_vehicles']
}

/** The weight limit for the whole carriageway as a characteristic line, e.g. `whole carriageway: max weight 7.5`. */
function carriagewayWeight(s: VehicleScope): string {
  return `whole carriageway: max weight ${s.carriagewayMaxWeight}`
}

/**
 * The vehicle characteristics of a restriction as one line: the selector lines and the weight limit for
 * the whole carriageway (the strictest one). Weight and width limits of single lanes, widths, vehicles
 * involved and the residual height are not characteristics of the vehicles the restriction applies to.
 */
function characteristics(r: RoadEvent): string {
  const s = r.vehicleScope
  if (!s) return ''
  return [...s.selectors, ...(s.carriagewayMaxWeight !== undefined ? [carriagewayWeight(s)] : [])].join('; ')
}

/** The weight and width limits of a lane restriction, one entry per lane (or the whole carriageway, for a width). */
function laneRestrictionLines(r: RoadEvent): string[] {
  return (r.vehicleScope?.laneRestrictions ?? []).map((l) =>
    [l.lane === ALL_LANES ? 'whole carriageway' : l.lane, l.maxVehicleWeight !== undefined ? `max weight ${l.maxVehicleWeight}` : '', l.minLaneWidth !== undefined ? `min width ${l.minLaneWidth} m` : '']
      .filter(Boolean)
      .join(' '),
  )
}

/** The lane counts of a record's impact, e.g. `numberOfLanesRestricted 1, numberOfOperationalLanes 1, originalNumberOfLanes 2`. */
function describeImpact(r: RoadEvent): string {
  const li = r.laneImpact
  return (['numberOfLanesRestricted', 'numberOfOperationalLanes', 'originalNumberOfLanes'] as const)
    .filter((k) => li[k] !== undefined)
    .map((k) => `${k} ${li[k]}`)
    .join(', ')
}

function describeCounts(s: LaneCodeSummary | undefined): string {
  if (!s) return ''
  const parts = [`${s.drivingLanes} driving lane(s)`, `${s.closedLanes} closed`]
  if (s.noStoppingStrips) parts.push(`${s.noStoppingStrips} no-stopping strip(s)`)
  return ` (${parts.join(', ')})`
}

function finish(
  r: RoadEvent,
  classification: Passability,
  reportedClosure: boolean,
  laneEvidence: LaneEvidence,
  routingAction: RecordPassability['routingAction'],
  reasons: string[],
): RecordPassability {
  if (classification === 'conditional') reasons.push('Validity uses restricted periods: applies only at certain times.')
  return { recordId: r.id, classification, reportedClosure, laneEvidence, routingAction, ...(r.vehicleScope ? { vehicleScope: r.vehicleScope } : {}), reasons }
}

export function passabilityToFinding(p: PassabilityFinding): Finding {
  return {
    ruleId: p.ruleId,
    severity: p.severity,
    layer: 'passability',
    message: p.message,
    explanation: [...p.evidence.map((e) => `${e.recordId}: ${e.interpretation}${e.rawValue ? ` [${e.rawValue}]` : ''}`), ...p.assumptions.map((a) => `Assumption: ${a}`)].join('\n'),
    situationId: p.situationId,
    recordIds: p.recordIds,
    xmlPath: p.evidence[0]?.xmlPath,
    remedy: 'Review both records and any other applicable traffic regulation. Do not block the road in routing on this record alone.',
  }
}
