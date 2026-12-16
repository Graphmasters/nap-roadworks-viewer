// Right panel: context-sensitive inspector with tabs for the record (with its situation and
// passability), its XML, lanes, the selected OSM way and matching.

import { interpretLanes, renderCompassElement, renderDestinationSignElement, renderLanesElement, wayBearing, wikiUrlForKey, type OsmWay } from 'osm-lanes'
import { getLaneStatusLegend, renderLaneStatusElement } from 'lane-status-viewer'
import {
  compareLanes,
  describeOpenlr,
  FINDINGS_PER_RULE,
  isActiveAt,
  laneCategoriesOf,
  mergedIntervals,
  reportsFullClosure,
  linesOf,
  osmLaneAttributes,
  recordWayOrientation,
  RTTI_SPEC_URL,
  USE_CASES,
  validWgs84,
  WEIGHTS,
  type AnalysisResult,
  type Finding,
  type FindingLayer,
  type OpenlrReference,
  type RefinedMatchResult,
  type RoadEvent,
  type RttiRecordNote,
} from '../src/index'
import { append, badge, clear, dl, formatTime, h, link, spinner, type Child } from './dom'
import { LAYER_LABEL, RULE_TITLE } from './report'
import { stars } from './rtti'
import { PASS_LABEL, TYPE_LABEL } from './records'
import { laneCategoryIcon } from './lane-icons'
import {
  ACTIVITY_KIND,
  ACTIVITY_TEXT,
  characteristicRows,
  exceptionText,
  intervalText,
  involvedVehicles,
  isRestrictionComment,
  laneRows,
  otherRows,
  periodText,
  RESTRICTED_FOR,
  SCHEDULE_TEXT,
  scopeRows,
  tabledRestrictions,
  timelineSegments,
  validityStatusText,
  vehiclesNamed,
  WEIGHT_NOTE,
  type ScopeRow,
} from './restrictions'

export type Tab = 'record' | 'qa' | 'xml' | 'lanes' | 'osm' | 'match'

export type Loadable<T> = { status: 'idle' } | { status: 'loading'; note?: string } | { status: 'done'; value: T } | { status: 'error'; message: string }

export interface InspectorState {
  result: AnalysisResult | null
  index: number | null
  /** The overall record of a situation, open instead of a record (`index` is null then). */
  overall?: RoadEvent
  tab: Tab
  xml: Loadable<{ which: 'record' | 'situation'; text: string }>
  way: Loadable<OsmWay> & { id?: string }
  match: Loadable<RefinedMatchResult & { tiles: number; failedTiles: number; truncated: boolean }>
  /** Candidate key confirmed by the user (manual override). */
  confirmedKey?: string
  /** Set while an Overpass request for matching is pending: what is being looked up. */
  overpass?: string
  /** OSM ways loaded so far (OSM tab, matching), by way id. */
  ways?: ReadonlyMap<string, OsmWay>
  /** Direction of the selected record relative to the loaded way's node order (0: unknown). */
  orientation: 1 | -1 | 0
  /**
   * The loaded way is shown against its node order (map, lane diagram, destination sign, compass):
   * a one-way way is always shown in its travel direction (so `oneway=-1` is reversed), a two-way
   * way in the direction of the record when it runs against the node order.
   */
  wayReversed: boolean
}

/**
 * Whether to show a way against its node order for a record running in `orientation` relative to
 * it. One-way ways follow their travel direction whatever the record does, so a record against
 * the traffic stays visible; two-way ways follow the record.
 */
export function showReversed(way: OsmWay, orientation: 1 | -1 | 0): boolean {
  const oneway = interpretLanes(way.tags).oneway
  return oneway === 'no' ? orientation === -1 : oneway === '-1'
}

/** A note when the record runs against the travel direction of a one-way way. */
function onewayConflict(way: OsmWay, orientation: 1 | -1 | 0): string | undefined {
  const oneway = interpretLanes(way.tags).oneway
  if ((orientation === -1 && oneway === 'yes') || (orientation === 1 && oneway === '-1'))
    return 'The record runs against the travel direction of this one-way way. The way is shown in its travel direction, so its map arrows point against the record\'s.'
  return undefined
}

/** Where the lane diagram's "up" points, for captions. */
function directionText(way: OsmWay, reversed: boolean): string {
  if (!reversed) return 'in way direction'
  return interpretLanes(way.tags).oneway === '-1' ? 'in travel direction (oneway=-1: against the OSM way\'s node order)' : 'in record direction (against the OSM way\'s node order)'
}

/** What OSM data is being fetched right now, if any. */
function osmBusy(s: InspectorState): string | undefined {
  if (s.overpass) return s.overpass
  if (s.way.status === 'loading') return s.way.id ? `Loading way ${s.way.id} from the OSM API…` : 'Looking up the OSM road at this location in the OSM API…'
  return undefined
}

export interface InspectorCallbacks {
  setTab(tab: Tab): void
  loadXml(which: 'record' | 'situation'): void
  runMatch(): void
  chooseCandidate(key: string, wayId?: string): void
  selectRecord(id: string): void
  /** Opens the overall record of the situation; it is highlighted on the map. */
  selectOverall(situationId: string): void
}

const TABS: Array<[Tab, string]> = [
  ['record', 'Record'],
  ['qa', 'QA'],
  ['xml', 'XML'],
  ['lanes', 'Lanes'],
  ['match', 'Matching'],
  ['osm', 'OSM'],
]

const XML_DISPLAY_LIMIT = 400_000

export function renderInspector(el: HTMLElement, s: InspectorState, cb: InspectorCallbacks) {
  clear(el)
  const tabs = h('nav', { class: 'tabs', role: 'tablist' })
  for (const [id, label] of TABS)
    tabs.append(h('button', { type: 'button', role: 'tab', 'aria-selected': s.tab === id ? 'true' : 'false', class: s.tab === id ? 'active' : '', onclick: () => cb.setTab(id) }, label))
  append(el, tabs)
  const body = h('div', { class: 'tab-body' })
  append(el, body)

  const e = s.overall ?? (s.result && s.index !== null ? s.result.events[s.index] : undefined)
  if (s.tab === 'osm') return renderOsm(body, s, e)
  if (!s.result) {
    append(body, h('p', { class: 'muted' }, 'Load a DATEX II file to inspect its records.'))
    return
  }
  if (!e) {
    append(body, h('p', { class: 'muted' }, 'Select a record in the list or on the map.'))
    return
  }
  if (e.overall && (s.tab === 'qa' || s.tab === 'lanes' || s.tab === 'match')) {
    append(body, h('p', { class: 'muted' }, 'Not available for the overall record of a situation: it is not one of the records that are checked, matched or compared with lanes.'))
    return
  }
  if (s.tab === 'record') {
    renderRecord(body, s.result, e, cb)
    renderSituation(body, s.result, e, cb)
  }
  else if (s.tab === 'qa') renderQa(body, s.result, e)
  else if (s.tab === 'xml') renderXml(body, s, cb)
  else if (s.tab === 'lanes') renderLanes(body, s, e)
  else if (s.tab === 'match') renderMatch(body, s, e, cb)
}

function prov(text: string) {
  return h('span', { class: 'prov' }, text)
}

/** The causes of a record: a link to the overall record of the situation where a cause is that one. */
function causeText(r: AnalysisResult, e: RoadEvent, cb: InspectorCallbacks): Child | undefined {
  if (!e.causeType && !e.causeRecordIds.length) return undefined
  const overallId = r.situations.find((x) => x.id === e.situationId)?.overall?.id
  const parts: Child[] = [e.causeType ?? '']
  e.causeRecordIds.forEach((id, i) => {
    parts.push(i ? ', ' : ' → ')
    if (id === overallId) parts.push(h('button', { type: 'button', class: 'linkish', onclick: () => cb.selectOverall(e.situationId) }, id), ' (overall record)')
    else parts.push(id)
  })
  return parts
}

function renderRecord(el: HTMLElement, r: AnalysisResult, e: RoadEvent, cb: InspectorCallbacks) {
  const p = r.recordPassability[e.id]
  append(el, 
    h('h2', null, e.description ?? e.recordType ?? e.id),
    e.overall ? h('p', { class: 'muted' }, 'The overall record of the situation (situationExtension/overallSituation). It is not one of the situation’s records, so it has no passability and no checks. It is highlighted on the map.') : null,
    h(
      'p',
      null,
      e.overall ? [badge('overall record', 'muted'), ' '] : null,
      badge(TYPE_LABEL[e.type], `type-${e.type}`),
      e.vehicleScope?.limited && e.type !== 'restriction' ? [' ', badge('restriction', 'warning')] : null,
      ' ',
      p ? badge(PASS_LABEL[p.classification], `pass-${p.classification}`) : null,
    ),
    dl([
      ['Record id', [h('code', null, e.id), e.version ? ` v${e.version}` : '']],
      ['Situation', h('code', null, e.situationId)],
      ['Record type', [e.recordType, prov('DATEX II')]],
      ['Type', [TYPE_LABEL[e.type], prov(`derived from ${{ managementType: 'management type', vehicleScope: 'management type and vehicle scope', weightLimit: 'weight limit for the whole carriageway', laneStatus: 'lane status', laneImpact: 'lane counts of the impact', laneRestriction: 'lane restriction', recordType: 'record type', none: 'nothing' }[e.typeBasis]}`)]],
      ['Management', e.managementTypes.length ? [e.managementTypes.join(', '), prov('DATEX II')] : undefined],
      ['Compliance', e.complianceOption],
      ['Cause', causeText(r, e, cb)],
      ['Created', e.createdAt ? formatTime(e.createdAt) : undefined],
      ['Version time', e.versionTime ? formatTime(e.versionTime) : undefined],
      ['Road', [e.roadNumber, e.roadName].filter(Boolean).join(' · ') || undefined],
      ['Carriageway', e.carriageway],
      ['Length affected', e.lengthAffected !== undefined ? `${e.lengthAffected.toLocaleString('en')} m` : undefined],
      ['Direction', e.direction],
      ['Work type', e.workTypes.join(', ') || undefined],
      ['RSA plan', e.roadworksLayout ? [e.roadworksLayout, prov('roadworksLayout')] : undefined],
      ['Lane detail', laneDetailText(e) || undefined],
      ['Speed', [e.speedManagementTypes.join(', '), e.temporarySpeedLimit !== undefined ? `${e.temporarySpeedLimit} km/h` : ''].filter(Boolean).join(' · ') || undefined],
      ['Lanes', e.laneCodes.length ? e.laneCodes.map((c) => `${c.field}=${c.value}`).join(', ') : undefined],
      ['Lane impact', laneImpactText(e) || undefined],
      ['Location methods', e.locationMethods.join(', ') || 'none'],
      ['Geometry', [badge(e.geometryConfidence, `geo-${e.geometryConfidence}`), ' ', e.geometryNote ?? '']],
      ['XML path', h('code', { class: 'wrap' }, e.xmlPath)],
      ['Line', String(e.span.line)],
    ]),
  )
  const restrictionComments = e.comments.filter(isRestrictionComment)
  renderRestrictions(el, e, restrictionComments)
  renderValidity(el, e)
  append(el, h('h3', null, 'OpenLR'), e.openlr.length ? e.openlr.map(openlrBlock) : h('p', { class: 'muted' }, 'none'))
  // Restriction comments are already shown in the Restrictions block.
  const comments = e.comments.filter((c) => !restrictionComments.includes(c))
  if (comments.length) {
    const list = h('ul', { class: 'compact' })
    for (const c of comments) list.append(h('li', null, c.type ? h('span', { class: 'muted' }, `${c.type}: `) : null, c.text, c.lang ? h('span', { class: 'muted' }, ` [${c.lang}]`) : null))
    append(el, h('h3', null, 'Comments'), list)
  }
  if (p) append(el, h('h3', null, 'Passability'), h('ul', { class: 'compact' }, ...p.reasons.map((x) => h('li', null, x))), h('p', { class: 'muted' }, `Routing action: ${p.routingAction.replace(/_/g, ' ')}. An analysis hypothesis, not a legal statement.`))
  if (e.warnings.length) append(el, h('h3', null, 'Warnings'), h('ul', { class: 'compact' }, ...e.warnings.map((w) => h('li', null, w))))
}

/** Which vehicles the record applies to, with the source element of each value. */
function renderRestrictions(el: HTMLElement, e: RoadEvent, comments: RoadEvent['comments']) {
  const s = e.vehicleScope
  if (!s && !comments.length) return
  append(el, h('h3', null, 'Restrictions'))
  if (s) {
    const row = (r: ScopeRow): [string, Child] => [r.label, [r.value, prov(r.source)]]
    if (s.limited) {
      // Only a closure needs a selector to say which vehicles it applies to; a weight limit alone is the profile's own way to restrict a road.
      if (e.type === 'restriction' && e.typeBasis === 'vehicleScope' && !vehiclesNamed(s))
        append(el, h('p', { class: 'warning scope-warning' }, 'forVehiclesWithCharacteristicsOf names no vehicles: they are read from the weight limit'))
      // The lead-in heads only the vehicle characteristics; the other rows follow in their own list.
      append(el, h('p', { class: 'restricted-for' }, RESTRICTED_FOR), dl(characteristicRows(s).map(row), 'kv restricted-list'))
    } else if (reportsFullClosure(e)) append(el, h('p', null, badge('All traffic', 'muted')))
    const rows: Array<[string, Child]> = (s.limited ? otherRows(s) : scopeRows(s)).map(row)
    for (const v of involvedVehicles(s)) rows.push(['Vehicles involved', [v, prov('vehicleCharacteristics')]])
    if (s.xmlPath) rows.push(['XML path', h('code', { class: 'wrap' }, s.xmlPath)])
    append(el, dl(rows))
    // The weight limit for the whole carriageway is already a row above; the table lists what else is there.
    const tabled = tabledRestrictions(s)
    if (tabled.length) {
      const head = h('tr', null, h('th', null, 'Lane'), h('th', { title: WEIGHT_NOTE }, 'Max weight'), h('th', null, 'Min width'))
      const body = laneRows(tabled).map((r) => h('tr', null, h('td', null, r.lane), h('td', null, r.maxWeight), h('td', null, r.minWidth)))
      append(
        el,
        h('h4', { class: 'limits-title' }, 'Weight and width limits'),
        h('table', { class: 'tags lane-restrictions' }, h('thead', null, head), h('tbody', null, ...body)),
        h('p', { class: 'muted small' }, 'Weights ', WEIGHT_NOTE, '.', prov('impactExtended/laneRestriction')),
      )
    }
  }
  if (comments.length)
    append(el, h('ul', { class: 'compact' }, ...comments.map((c) => h('li', null, h('span', { class: 'muted' }, `${c.type}: `), c.text, c.lang ? h('span', { class: 'muted' }, ` [${c.lang}]`) : null))))
}

/** Explicit periods listed before the rest is summarised as "n more". */
const MAX_PERIOD_ROWS = 10

/** When the record is in force: status, overall window, periods, recurring times, exceptions. */
function renderValidity(el: HTMLElement, e: RoadEvent) {
  const v = e.validity
  const activity = isActiveAt(v, Date.now())
  const win = intervalText(v.from, v.to)
  const merged = mergedIntervals(v)
  const recurring = v.periods.filter((p) => p.timesOfDay.length || p.recurrences.length)
  const rows: Array<[string, Child]> = [
    ['Status', [validityStatusText(v.status), prov('validityStatus')]],
    ['Schedule', [badge(SCHEDULE_TEXT[v.schedule], v.schedule === 'scheduled' ? 'warning' : 'muted'), ' ', badge(ACTIVITY_TEXT[activity], ACTIVITY_KIND[activity])]],
    ['Overall window', v.from || v.to ? h('span', { title: win.title }, win.text) : undefined],
  ]
  if (merged.length) {
    const items = merged.slice(0, MAX_PERIOD_ROWS).map((m) => {
      const t = intervalText(m.from, m.to)
      return h('li', { title: t.title }, t.text, m.count > 1 ? h('span', { class: 'muted' }, ` · ${m.count} periods merged`) : null)
    })
    if (merged.length > MAX_PERIOD_ROWS) items.push(h('li', { class: 'muted' }, `${merged.length - MAX_PERIOD_ROWS} more`))
    rows.push(['Periods', h('ul', { class: 'compact' }, ...items)])
  }
  if (recurring.length) rows.push(['Recurring', h('ul', { class: 'compact' }, ...recurring.map((p) => h('li', null, periodText(p))))])
  if (v.exceptions.length) rows.push(['Exceptions', h('ul', { class: 'compact' }, ...v.exceptions.map((p) => h('li', null, exceptionText(p))))])
  append(el, h('h3', null, 'Validity'), dl(rows))
  const segments = merged.length ? timelineSegments(v, merged) : undefined
  if (segments?.length) {
    const bar = h('div', { class: 'timeline', role: 'img', 'aria-label': `${merged.length} explicit period(s) within the overall window` })
    for (const seg of segments) bar.append(h('span', { style: `left:${(seg.left * 100).toFixed(3)}%;width:${Math.max(seg.width * 100, 0.3).toFixed(3)}%` }))
    append(el, bar)
  }
}

const SEVERITY_ORDER: Finding['severity'][] = ['error', 'warning', 'info']

/** QA tab: why this record holds down RTTI criteria, and every finding about it. */
function renderQa(el: HTMLElement, r: AnalysisResult, e: RoadEvent) {
  append(el, h('h2', null, e.description ?? e.recordType ?? e.id), h('p', { class: 'muted' }, h('code', null, e.id)))

  // RTTI 5-Star: the criteria this record holds down, in the order of the use-case table.
  const a = r.rtti
  if (a) {
    append(el, h('h3', null, 'RTTI 5-Star'))
    const uc = a.recordUseCase[e.id]
    if (!uc) append(el, h('p', { class: 'muted' }, `Not rated${a.notRated[e.id] ? `: ${a.notRated[e.id]}` : ''}.`))
    else {
      const order = a.useCases.find((u) => u.useCase === uc)?.criteria.map((c) => c.id) ?? []
      const byCriterion = new Map<string, RttiRecordNote[]>()
      for (const n of a.recordNotes[e.id] ?? []) {
        let list = byCriterion.get(n.criterion)
        if (!list) byCriterion.set(n.criterion, (list = []))
        if (!list.some((x) => x.text === n.text)) list.push(n)
      }
      append(
        el,
        h('p', { class: 'muted' }, `${USE_CASES[uc].label} (${USE_CASES[uc].table}). Levels are what this record alone allows under the `, link(RTTI_SPEC_URL, 'TISA RTTI 5-Star Rating Specification'), '.'),
      )
      if (!byCriterion.size) append(el, h('p', null, badge('nothing to report', 'ok'), ' This record does not hold down any criterion that a file can show.'))
      const list = h('div', { class: 'qa-crit' })
      for (const [, notes] of [...byCriterion.entries()].sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0]))) {
        const levels = notes.map((n) => n.level).filter((l): l is number => l !== undefined)
        const first = notes[0]!
        const rules = [...new Set(notes.flatMap((n) => n.ruleIds ?? []))].filter((x) => (r.findingCounts[x] ?? 0) > 0)
        list.append(
          h(
            'div',
            { class: 'qa-row' },
            h(
              'span',
              { class: 'crit-level', title: levels.length ? '' : 'No per-record level: this record lowers the feed-wide share for this criterion.' },
              levels.length ? stars(Math.min(...levels)) : badge('share', 'muted'),
            ),
            h(
              'div',
              null,
              h('div', { class: 'crit-name' }, first.name, first.weight ? [' ', h('span', { class: `weight w-${first.weight}` }, first.weight)] : null),
              notes.length > 1 ? h('ul', { class: 'compact' }, ...notes.map((n) => h('li', null, n.text))) : h('div', { class: 'crit-evidence' }, first.text),
              rules.length ? h('div', { class: 'muted small' }, `Findings: ${rules.join(', ')}`) : null,
            ),
          ),
        )
      }
      if (byCriterion.size) el.append(list)
    }
  }

  // Every finding naming this record, or its situation without naming records.
  const own = r.findings.filter((f) => f.recordIds?.includes(e.id) || (!f.recordIds?.length && f.situationId === e.situationId))
  append(el, h('h3', null, `Findings (${own.length})`))
  if (!own.length) append(el, h('p', { class: 'muted' }, 'No finding names this record.'))
  const byLayer = new Map<FindingLayer, Finding[]>()
  for (const f of own) {
    let list = byLayer.get(f.layer)
    if (!list) byLayer.set(f.layer, (list = []))
    list.push(f)
  }
  for (const [layer, fs] of byLayer) {
    fs.sort((x, y) => SEVERITY_ORDER.indexOf(x.severity) - SEVERITY_ORDER.indexOf(y.severity) || x.ruleId.localeCompare(y.ruleId))
    const list = h('div', { class: 'findings' })
    for (const f of fs)
      list.append(
        h(
          'details',
          { class: `finding ${f.severity}`, open: fs.length <= 3 || f.severity === 'error' ? true : undefined },
          h('summary', null, badge(f.severity, f.severity), ' ', h('code', null, f.ruleId), ' ', RULE_TITLE[f.ruleId] ?? ''),
          h('p', null, f.message),
          f.explanation ? h('p', { class: 'muted pre' }, f.explanation) : null,
          dl([
            ['Value', f.rawValue ? h('code', { class: 'wrap' }, f.rawValue) : undefined],
            ['Records', f.recordIds && f.recordIds.length > 1 ? f.recordIds.join(', ') : undefined],
            ['XML path', f.xmlPath && f.xmlPath !== e.xmlPath ? h('code', { class: 'wrap' }, f.xmlPath) : undefined],
            ['Remedy', f.remedy],
          ]),
        ),
      )
    append(el, h('h4', null, LAYER_LABEL[layer]), list)
  }
  const capped = Object.entries(r.findingCounts).filter(([, n]) => n > FINDINGS_PER_RULE).map(([rule]) => rule)
  if (capped.length)
    append(el, h('p', { class: 'muted' }, `Findings are stored up to ${FINDINGS_PER_RULE.toLocaleString('en')} per rule. For ${capped.join(', ')} this list may miss some; the RTTI reasons above are complete.`))
}

function laneDetailText(e: RoadEvent): string {
  const d = e.laneDetail
  return [
    d.laneNumbers.length ? `lane ${d.laneNumbers.join(', ')}` : '',
    d.laneUsages.length ? `usage ${d.laneUsages.join(', ')}` : '',
    d.residualRoadWidth !== undefined ? `residual width ${d.residualRoadWidth} m` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Decoded OpenLR reference: summary line and a table of its location reference points. */
function openlrBlock(r: OpenlrReference): HTMLElement {
  const wrap = h('div', { class: 'openlr' })
  append(
    wrap,
    h('p', null, describeOpenlr(r)),
    dl([
      ['Point type', r.pointType],
      ['Road class', roadClassText(r)],
      ['Offsets', r.positiveOffset !== undefined || r.negativeOffset !== undefined ? `+${r.positiveOffset ?? 0} m / −${r.negativeOffset ?? 0} m` : undefined],
      ['Orientation', r.orientation],
      ['Side of road', r.sideOfRoad],
      ['Binary', r.binaryLength !== undefined ? `${r.binaryLength} characters, not decoded` : undefined],
      ['XML path', h('code', { class: 'wrap' }, r.xmlPath)],
    ]),
  )
  if (r.lrps.length) {
    const head = h('tr', null, ...['#', 'lat', 'lon', 'FRC', 'FOW', 'bearing', 'LFRCNP', 'DNP'].map((t) => h('th', null, t)))
    const body = h('tbody')
    r.lrps.forEach((p, i) => {
      const ok = validWgs84(p)
      body.append(
        h(
          'tr',
          { class: ok ? '' : 'invalid', title: ok ? '' : 'Not a valid WGS 84 position in decimal degrees' },
          h('td', null, `${i + 1}${p.last ? ' (last)' : ''}`),
          h('td', null, p.rawLat ?? '–'),
          h('td', null, p.rawLon ?? '–'),
          h('td', null, p.frc ?? ''),
          h('td', null, p.fow ?? ''),
          h('td', null, p.bearing !== undefined ? `${p.bearing}°` : ''),
          h('td', null, p.lfrcnp ?? ''),
          h('td', null, p.dnp !== undefined ? `${p.dnp} m` : ''),
        ),
      )
    })
    wrap.append(h('div', { class: 'table-scroll' }, h('table', { class: 'lrp' }, h('thead', null, head), body)))
    wrap.append(h('p', { class: 'muted' }, 'On the map: first LRP green, last red, dashed line in LRP order; chevrons along the record polyline show its vertex order.'))
    if (r.lrps.some((p) => p.frc || p.lfrcnp)) wrap.append(osmRoadClassReference())
  }
  return wrap
}

/** FRC values of the LRPs as published (FRC, then LFRCNP towards the next LRP), without interpretation. */
function roadClassText(r: OpenlrReference): string | undefined {
  const frc = [...new Set(r.lrps.map((p) => p.frc).filter(Boolean))]
  const lfrcnp = [...new Set(r.lrps.map((p) => p.lfrcnp).filter(Boolean))]
  if (!frc.length && !lfrcnp.length) return undefined
  return [
    frc.length ? frc.join(', ') : '',
    lfrcnp.length ? `lowest FRC to next point ${lfrcnp.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ') + ' (as published; what each FRC covers depends on the publisher\'s map data)'
}

/** OSM road class hierarchy for comparison. Deliberately not mapped to FRC: publishers define FRCs differently. */
const OSM_ROAD_CLASSES: Array<[string, string]> = [
  ['1', 'motorway'],
  ['2', 'trunk, primary'],
  ['3', 'secondary'],
  ['4', 'tertiary'],
  ['5', 'public roads: residential, unclassified'],
  ['6', 'living_street'],
  ['7', 'everything else'],
]

function osmRoadClassReference(): HTMLElement {
  return h(
    'details',
    null,
    h('summary', null, 'OSM road class hierarchy (for comparison)'),
    h('p', { class: 'muted' }, 'OpenLR FRC0–FRC7 follow the road classes of the map the publisher encoded against, and those definitions differ between map vendors and tools. The FRCs above are reported as published and not mapped to these OSM classes.'),
    h('ol', { class: 'compact' }, ...OSM_ROAD_CLASSES.map(([, label]) => h('li', null, h('code', null, label)))),
  )
}

function laneImpactText(e: RoadEvent): string {
  const li = e.laneImpact
  return [
    li.originalNumberOfLanes !== undefined ? `${li.originalNumberOfLanes} original` : '',
    li.numberOfLanesRestricted !== undefined ? `${li.numberOfLanesRestricted} restricted` : '',
    li.numberOfOperationalLanes !== undefined ? `${li.numberOfOperationalLanes} operational` : '',
    li.capacityRemaining !== undefined ? `capacity remaining ${li.capacityRemaining}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function renderXml(el: HTMLElement, s: InspectorState, cb: InspectorCallbacks) {
  const which = s.xml.status === 'done' ? s.xml.value.which : 'record'
  append(el, 
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: which === 'record' ? 'active' : '', onclick: () => cb.loadXml('record') }, 'Record'),
      h('button', { type: 'button', class: which === 'situation' ? 'active' : '', onclick: () => cb.loadXml('situation') }, 'Whole situation'),
    ),
  )
  if (s.xml.status === 'loading') append(el, h('p', { class: 'muted' }, 'Reading the original XML from the file…'))
  else if (s.xml.status === 'error') append(el, h('p', { class: 'error' }, s.xml.message))
  else if (s.xml.status === 'done') {
    const t = s.xml.value.text
    append(el, 
      h('p', { class: 'muted' }, 'Original text from the file, unchanged.'),
      h('pre', { class: 'xml' }, t.length > XML_DISPLAY_LIMIT ? `${t.slice(0, XML_DISPLAY_LIMIT)}\n… (${(t.length - XML_DISPLAY_LIMIT).toLocaleString('en')} more characters)` : t),
    )
  }
}

function renderLanes(el: HTMLElement, s: InspectorState, e: RoadEvent) {
  append(el, h('h3', null, 'DATEX II'))
  if (!e.laneCodes.length) append(el, h('p', { class: 'muted' }, 'This record has no laneStatusCoded or extendedLaneStatusCoded.'))
  for (const c of e.laneCodes) {
    const svg = renderLaneStatusElement(c.value, { legend: false })
    const legend = getLaneStatusLegend(c.value)
    append(el, 
      h(
        'figure',
        { class: 'lane-fig' },
        svg ?? h('span', { class: 'muted' }, '(no lanes)'),
        h('figcaption', null, h('code', null, c.field), ' = ', h('code', null, c.value)),
        legend.length ? h('ul', { class: 'legend' }, ...legend.map((l) => h('li', null, h('code', null, l.char), ` ${l.label}`))) : null,
      ),
    )
  }
  const li = laneImpactText(e)
  if (li) append(el, h('p', null, 'Impact: ', li))

  append(el, h('h3', null, 'OpenStreetMap'))
  const busy = osmBusy(s)
  if (busy) {
    append(el, spinner(busy))
    return
  }
  if (s.way.status !== 'done') {
    append(el, 
      h('p', { class: s.way.status === 'error' ? 'error' : 'muted' }, s.way.status === 'error' ? `Could not load the OSM way: ${s.way.message}` : 'No OSM way selected. Matching runs when a record with a line is selected; or switch to "Select OSM road" and click a road.'),
    )
    return
  }
  const way = s.way.value
  append(el, 
    h('p', null, link(`https://www.openstreetmap.org/way/${way.id}`, `way/${way.id}`), way.tags['ref'] ? ` · ${way.tags['ref']}` : '', way.tags['name'] ? ` · ${way.tags['name']}` : ''),
    directionNote(way, s),
    osmLaneFigure(way, { showSigns: false, reverse: s.wayReversed, caption: `Usual layout according to OSM (osm-lanes), ${directionText(way, s.wayReversed)}` }) ?? h('p', { class: 'muted' }, 'No lane diagram for this way.'),
  )
  const matched = s.match.status === 'done' ? s.match.value.ranked.find((r) => r.candidate.osmWayId === way.id || r.candidate.key === s.confirmedKey) : undefined
  const cmp = compareLanes(e, osmLaneAttributes('way', way.id, way.tags, { reverse: s.wayReversed }), matched?.quality)
  append(el, 
    h('h3', null, 'Comparison'),
    dl([
      ['DATEX II', cmp.datex ? `${cmp.datex.drivingLanes} driving lane(s): ${cmp.datex.openLanes} open, ${cmp.datex.restrictedLanes} narrowed, ${cmp.datex.closedLanes} closed (${cmp.datex.field})` : 'no lane status'],
      ['OSM', `lanes=${cmp.osm.lanesTotal ?? '–'}, forward ${cmp.osm.interpretedForward}, backward ${cmp.osm.interpretedBackward}${cmp.osm.oneWay ? ', one-way' : ''}${s.wayReversed ? ' (forward = direction shown, against the way\'s node order)' : ''}`],
      ['Assessment', h('strong', null, cmp.assessment)],
    ]),
    h('ul', { class: 'compact' }, ...cmp.indicators.map((i) => h('li', null, badge(i.severity, i.severity), ' ', i.message))),
    h('p', { class: 'muted' }, 'DATEX II describes the temporary situation, OSM the usual layout. A difference is a hint, not an error.'),
  )
}

/** Situation section at the bottom of the Record tab: linked records and passability conflicts. */
function renderSituation(parent: HTMLElement, r: AnalysisResult, e: RoadEvent, cb: InspectorCallbacks) {
  const el = h('section', { class: 'situation-section' })
  append(parent, el)
  const sit = r.situations.find((x) => x.id === e.situationId)
  const recs = r.events.filter((x) => x.situationId === e.situationId)
  const all = r.passability.filter((p) => p.situationId === e.situationId)
  // Findings about the selected record first.
  const dq = [...all.filter((p) => p.recordIds.includes(e.id)), ...all.filter((p) => !p.recordIds.includes(e.id))]
  append(
    el,
    h('h3', null, 'Situation ', h('code', null, e.situationId)),
    h('p', null, sit?.severity ? `Severity ${sit.severity} · ` : '', `${recs.length} record(s)`, all.length ? [' · ', badge(`${all.length} conflict(s)`, 'pass-conflicting')] : ''),
  )
  // The overall record is no record of the file: it is opened from here (or from a cause link) and drawn on the map.
  if (sit?.overall) {
    const o = sit.overall
    append(
      el,
      h(
        'p',
        { class: o.id === e.id ? 'current' : '' },
        h('span', { class: 'muted' }, 'Overall record: '),
        h('button', { type: 'button', class: 'linkish', onclick: () => cb.selectOverall(sit.id) }, o.id),
        o.id === e.id ? ' (open)' : '',
        e.causeRecordIds.includes(o.id) ? h('span', { class: 'muted' }, ' · the selected record names it as its cause') : '',
      ),
    )
  }
  // Records linked to the selected one: its causes and the records that name it as cause.
  const linked = new Set([e.id, ...e.causeRecordIds, ...recs.filter((x) => x.causeRecordIds.includes(e.id)).map((x) => x.id)])
  const row = (x: RoadEvent) => {
    const p = r.recordPassability[x.id]
    const lane = x.laneCodes.find((c) => c.field === 'extendedLaneStatusCoded') ?? x.laneCodes[0]
    const cats = laneCategoriesOf(x.laneCodes)
    return h(
      'li',
      { class: x.id === e.id ? 'current' : '' },
      h('button', { type: 'button', class: 'linkish', onclick: () => cb.selectRecord(x.id) }, x.id),
      ' ',
      h('span', { class: 'muted' }, x.recordType ?? ''),
      x.managementTypes.length ? ` · ${x.managementTypes.join(', ')}` : '',
      lane ? [' · ', h('code', null, lane.value)] : '',
      cats.length ? [' ', h('span', { class: 'lane-icons' }, ...cats.map((c) => laneCategoryIcon(c, 14, { title: true })))] : '',
      ' ',
      p ? badge(PASS_LABEL[p.classification], `pass-${p.classification}`) : null,
      x.causeRecordIds.length ? h('div', { class: 'muted' }, `└ cause record → ${x.causeRecordIds.map((id) => (id === sit?.overall?.id ? `${id} (overall record)` : id)).join(', ')}`) : null,
    )
  }
  append(el, h('h4', null, 'Selected record and linked records'), h('ul', { class: 'records-tree' }, ...recs.filter((x) => linked.has(x.id)).map(row)))
  const dqBlock = (f: (typeof all)[number]) =>
    h(
      'div',
      { class: 'dq' },
      h('p', null, badge(f.severity, f.severity), ' ', h('strong', null, f.ruleId), ' ', f.message),
      h('ul', { class: 'compact' }, ...f.evidence.map((ev) => h('li', null, h('button', { type: 'button', class: 'linkish', onclick: () => cb.selectRecord(ev.recordId) }, ev.recordId), ': ', ev.interpretation, ev.rawValue ? [' ', h('code', null, ev.rawValue)] : '', ev.xmlPath ? h('div', { class: 'muted wrap' }, ev.xmlPath) : null))),
      h('p', null, h('strong', null, 'Routing: '), f.routingAction === 'manual_review' ? 'do not block the road automatically on this record; review manually.' : f.routingAction),
      h('details', null, h('summary', null, 'Assumptions'), h('ul', { class: 'compact' }, ...f.assumptions.map((a) => h('li', null, a)))),
    )
  const own = dq.filter((p) => p.recordIds.includes(e.id))
  const other = dq.filter((p) => !p.recordIds.includes(e.id))
  for (const f of own) append(el, dqBlock(f))
  if (other.length) append(el, h('details', null, h('summary', null, `Other conflicts in this situation (${other.length})`), ...other.slice(0, 50).map(dqBlock)))
  const rest = recs.filter((x) => !linked.has(x.id))
  if (rest.length) append(el, h('details', null, h('summary', null, `All other records in the situation (${rest.length})`), h('ul', { class: 'records-tree' }, ...rest.slice(0, 300).map(row))))
  if (!all.length) append(el, h('p', { class: 'muted' }, 'No passability conflicts in this situation.'))
  append(el, h('p', { class: 'muted' }, 'Passability is inferred from the published records. It is not a legal statement on whether the road may be used.'))
}

function renderMatch(el: HTMLElement, s: InspectorState, e: RoadEvent, cb: InspectorCallbacks) {
  const hasLine = e.geometry?.type === 'LineString' || e.geometry?.type === 'MultiLineString'
  append(el, 
    h('p', { class: 'muted' }, 'Matches the record line against OSM roads from the vector tiles. Score = coverage (share of the record within 25 m) × quality (distance, direction, road number, class), so roads that explain more of the record win. Single OSM ways are preferred over merged tile features; a merged feature that still wins is split into its OSM ways. The score ranks candidates; it is not a probability.'),
    h('button', { type: 'button', disabled: !hasLine || s.match.status === 'loading', onclick: () => cb.runMatch() }, s.match.status === 'done' ? 'Match again' : 'Match to OSM'),
  )
  if (!hasLine) {
    append(el, h('p', null, 'Matching needs a line geometry. This record has ', e.geometryConfidence === 'none' ? 'none' : 'only points', '.'))
    return
  }
  if (s.match.status === 'loading') append(el, spinner(s.overpass ?? s.match.note ?? 'Matching…'))
  if (s.match.status === 'error') append(el, h('p', { class: 'error' }, s.match.message))
  if (s.match.status !== 'done') return
  const m = s.match.value
  const statusText = { matched: 'matched', ambiguous: 'ambiguous: no unambiguous match', none: 'no match' }[m.status]
  append(el, 
    h('p', null, badge(statusText, m.status === 'matched' ? 'ok' : m.status === 'ambiguous' ? 'warning' : 'error'), ` · confidence score ${m.confidence.toFixed(2)} · ${Math.round(m.coverage * 100)}% of the record explained · ${m.samples} samples · ${m.tiles} z14 tile(s)`),
    m.truncated ? h('p', { class: 'warning' }, 'The record is long; only part of it was searched.') : null,
    m.failedTiles ? h('p', { class: 'warning' }, `${m.failedTiles} tile(s) could not be loaded; roads there are missing.`) : null,
    h('ul', { class: 'compact' }, ...m.reasons.map((x) => h('li', null, x))),
  )
  const table = h('table', { class: 'cands' })
  table.append(
    h(
      'tr',
      null,
      h('th', null, ''),
      h('th', null, 'Candidate'),
      h('th', { title: 'coverage × quality' }, 'Score'),
      h('th', { title: 'Share of the record within 25 m; multiplies the quality' }, 'Cov.'),
      h('th', { title: 'Quality of the covered part: weighted mean of distance, direction, road number and class' }, 'Qual.'),
      h('th', { title: `weight ${WEIGHTS.distance} in the quality` }, 'Dist.'),
      h('th', { title: `weight ${WEIGHTS.bearing} in the quality` }, 'Dir.'),
      h('th', { title: `weight ${WEIGHTS.ref} in the quality` }, 'Ref'),
      h('th', { title: 'OSM lanes (osm-lanes), once the way has been loaded' }, 'Lanes'),
    ),
  )
  // Candidate keys break after each "/" so the table fits the side panel.
  const keyText = (key: string): Child[] => key.split('/').flatMap((p, i, a) => (i < a.length - 1 ? [`${p}/`, h('wbr')] : [p]))
  const seq = new Set(m.sequence.map((x) => x.candidate.key))
  const loaded = (id: string | undefined) => (id ? s.ways?.get(id) : undefined)
  const lines = linesOf(e.geometry)
  // Tiny lane graphics are turned like the Lanes tab: one-way ways by their tags, two-way ways
  // once their geometry is known.
  const candidateReversed = (tags: Record<string, string> | undefined, way: OsmWay | undefined) =>
    !!tags && showReversed({ type: 'way', id: '', tags }, way?.geometry ? recordWayOrientation(lines, way.geometry.map((p) => [p.lon, p.lat])) : 0)
  for (const r of m.ranked.slice(0, 15)) {
    const c = r.candidate
    const pct = (v: number) => `${Math.round(v * 100)}`
    table.append(
      h(
        'tr',
        { class: seq.has(c.key) ? 'chosen' : '', title: r.reasons.join('\n') },
        h('td', null, h('button', { type: 'button', class: s.confirmedKey === c.key ? 'active' : '', title: c.merged ? 'Merged tile feature: the way is looked up by location in the OSM API' : '', onclick: () => cb.chooseCandidate(c.key, c.osmWayId) }, s.confirmedKey === c.key ? 'selected' : 'use')),
        h('td', { class: 'cand-key' }, c.osmWayId ? link(`https://www.openstreetmap.org/way/${c.osmWayId}`, keyText(c.key)) : h('span', { class: 'muted' }, keyText(c.key)), h('div', { class: 'muted' }, [c.roadClass, c.ref].filter(Boolean).join(' · '))),
        h('td', null, r.score.toFixed(2)),
        h('td', null, pct(r.components.coverage)),
        h('td', null, pct(r.quality)),
        h('td', null, pct(r.components.distance)),
        h('td', null, pct(r.components.bearing)),
        h('td', null, r.components.ref === 0.5 ? '–' : pct(r.components.ref)),
        h('td', { class: 'cand-lanes' }, candidateLanes(c.tags ?? loaded(c.osmWayId)?.tags, candidateReversed(c.tags ?? loaded(c.osmWayId)?.tags, loaded(c.osmWayId)))),
      ),
    )
  }
  append(el, h('div', { class: 'table-scroll' }, table), h('p', { class: 'muted' }, 'Green on the map: ways chosen to explain the record. "use" picks a way manually and loads its OSM tags for the lane comparison; the Lanes column shows the OSM lanes of every way loaded so far (· not loaded, – no lane tags). merged/… candidates are tile features merged from several ways.'))
}

/** Tiny OSM lane graphic for the candidate table, or a dash when the way's tags are not loaded. */
function candidateLanes(tags: Record<string, string> | undefined, reverse: boolean): Node | string {
  if (!tags) return h('span', { class: 'muted', title: 'OSM data not loaded yet' }, '·')
  const svg = renderLanesElement(tags, { showSigns: false, reverse })
  if (!svg) return h('span', { class: 'muted', title: 'No lane tags in OSM' }, '–')
  const [, , w, hgt] = (svg.getAttribute('viewBox') ?? '0 0 1 1').split(/\s+/).map(Number)
  const height = 22
  svg.setAttribute('height', String(height))
  svg.setAttribute('width', String(Math.max(8, Math.round((height * (w || 1)) / (hgt || 1)))))
  svg.classList.add('lanes-tiny')
  const title = document.createElementNS('http://www.w3.org/2000/svg', 'title')
  title.textContent = ([tags['lanes'] ? `lanes=${tags['lanes']}` : '', tags['turn:lanes'] ? `turn:lanes=${tags['turn:lanes']}` : ''].filter(Boolean).join(', ') || 'OSM lanes') + (reverse ? ' (drawn in record direction)' : '')
  svg.prepend(title)
  return svg
}

/**
 * The OSM lane graphic with a compass rose beside it. osm-lanes draws lanes in the way's drawing
 * direction ("up"); the compass shows where that points, and the map highlight carries matching
 * arrows. Without lanes to draw, the compass is shown alone; without geometry, nothing.
 */
function osmLaneFigure(way: OsmWay, opts: { showSigns?: boolean; reverse?: boolean; caption: string }): HTMLElement | null {
  const lanes = renderLanesElement(way, { showSigns: opts.showSigns, reverse: opts.reverse })
  const bearing = wayBearing(way.geometry)
  const compass = renderCompassElement(bearing !== null && opts.reverse ? (bearing + 180) % 360 : bearing)
  if (!lanes && !compass) return null
  return h(
    'figure',
    { class: 'lane-fig' },
    h('div', { class: 'lanes-row' }, lanes, compass),
    h('figcaption', null, lanes ? `${opts.caption}${compass ? '; compass and map arrows show that direction' : ''}` : `Shown ${directionText(way, !!opts.reverse)} (no lanes to draw; map arrows show the same direction)`),
  )
}

/** How the selected record runs relative to the way, when that is known. */
function directionNote(way: OsmWay, s: InspectorState): HTMLElement | null {
  if (s.index === null || !s.orientation) return null
  const conflict = onewayConflict(way, s.orientation)
  if (conflict) return h('p', { class: 'warning' }, conflict)
  if (s.wayReversed && interpretLanes(way.tags).oneway === 'no') return h('p', { class: 'muted' }, 'The record runs against the node order of this two-way way, so the way is shown reversed: map arrows, lane diagram, destination sign and compass follow the record.')
  return null
}

function renderOsm(el: HTMLElement, s: InspectorState, e: RoadEvent | undefined) {
  const busy = osmBusy(s)
  if (busy || s.way.status === 'loading') {
    append(el, spinner(busy ?? 'Loading the OSM way…'))
    return
  }
  if (s.way.status === 'idle') {
    append(el, h('p', { class: 'muted' }, 'Switch the map to "Select OSM road", zoom in to level 14 or more and click a road. Only the way id is sent to the OSM API.'))
    return
  }
  if (s.way.status === 'error') {
    append(el, h('p', { class: 'error' }, `Could not load way ${s.way.id ?? ''}: ${s.way.message}`), h('p', { class: 'muted' }, 'The rest of the viewer keeps working without the OSM API.'))
    return
  }
  const way = s.way.value
  const t = way.tags
  const dest = renderDestinationSignElement(way, { reverse: s.wayReversed })
  append(el, 
    h('h2', null, t['name'] || t['ref'] || `Way ${way.id}`),
    h('p', null, link(`https://www.openstreetmap.org/way/${way.id}`, `way/${way.id}`), way.version ? ` · version ${way.version}` : '', way.timestamp ? ` · edited ${formatTime(way.timestamp)}` : '', prov('OSM API')),
    h('p', { class: 'muted' }, 'Tags come from the live OSM API; the map tiles may be older.'),
    e ? directionNote(way, s) : null,
    dest ? h('figure', { class: 'lane-fig' }, dest, h('figcaption', null, `Destination sign (destination:lanes), ${directionText(way, s.wayReversed)}`)) : null,
    osmLaneFigure(way, { reverse: s.wayReversed, caption: `Lanes ${directionText(way, s.wayReversed)} (osm-lanes)` }),
  )
  const rows = Object.keys(t)
    .sort()
    .map((k) => {
      const url = wikiUrlForKey(k)
      return h('tr', null, h('th', null, url ? link(url, k) : k), h('td', null, t[k]!))
    })
  append(el, h('table', { class: 'tags' }, ...rows))
  if (e) append(el, h('p', { class: 'muted' }, 'See the Lanes tab for the comparison with the selected record.'))
}
