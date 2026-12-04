// Left panel, "Records" section: filters and a virtualised list (feeds can have 60 000+ records).

import { isActiveAt, LANE_CATEGORIES, laneCategoriesOf, type AnalysisResult, type LaneCategory, type Passability, type RestrictionType, type RoadEvent, type ValidityInfo } from '../src/index'
import { clear, h } from './dom'
import { laneCategoryIcon } from './lane-icons'
import { TYPE_COLORS } from './map'
import { hasWeightOrWidthLimit, limitTooltip, restrictionFilterKeeps, scopeTooltip, type RestrictionFilter } from './restrictions'

export interface RecordFilter {
  types: Set<RestrictionType>
  passability: Passability | 'any'
  location: 'any' | 'drawn' | 'not-drawn' | 'openlr'
  activeNow: boolean
  /**
   * `yes`: records whose `vehicleScope.limited` is true (a restriction); `no`: every other record
   * (`vehicleScope` missing or `limited` false); `limit`: records with a weight or width limit in a
   * `laneRestriction`, whether or not they are restrictions.
   */
  restriction: RestrictionFilter
  schedule: 'any' | ValidityInfo['schedule']
  text: string
  /** Lane configurations; a record matches when it has any of them. Empty = no lane filter. */
  lanes: Set<LaneCategory>
}

export const TYPE_LABEL: Record<RestrictionType, string> = {
  fullClosure: 'Full closure',
  restriction: 'Restriction',
  partialClosure: 'Partial closure',
  laneRestriction: 'Lane restrictions',
  roadworks: 'Roadworks',
  unknown: 'Other / unknown',
}

export const PASS_LABEL: Record<Passability, string> = {
  passable: 'passable',
  restricted: 'restricted',
  closed: 'closed',
  conditional: 'conditional',
  conflicting: 'conflicting',
  unknown: 'unknown',
}

const ROW = 46

/**
 * A select that starts on `current`, the filter's value. The controls are rebuilt for every file, so a select
 * that ignored the filter would show "any" while the old filter still applied. Every filter select goes
 * through here, and `current` is not optional.
 */
function filterSelect<T extends string>(label: string, options: Array<[value: T, text: string]>, current: T, onChange: (value: T) => void): HTMLSelectElement {
  const el = h('select', { 'aria-label': label })
  for (const [value, text] of options) el.append(h('option', { value, selected: value === current }, text))
  el.addEventListener('change', () => onChange(el.value as T))
  return el
}

/** Per-event flags, computed once per result so filtering and painting allocate nothing per row. */
const RESTRICTION = 1
const SCHEDULED = 2
const LIMIT = 4

export class RecordList {
  readonly filter: RecordFilter = {
    types: new Set(Object.keys(TYPE_LABEL) as RestrictionType[]),
    passability: 'any',
    location: 'any',
    activeNow: false,
    restriction: 'any',
    schedule: 'any',
    text: '',
    lanes: new Set(),
  }
  private result: AnalysisResult | null = null
  /** Lane categories per event index. */
  private laneCats: LaneCategory[][] = []
  /** RESTRICTION | SCHEDULED | LIMIT per event index. */
  private flags = new Uint8Array(0)
  /** Tooltip of the `restriction` tag per event index. */
  private scopeTips: Array<string | undefined> = []
  /** Tooltip of the `limit` tag per event index. */
  private limitTips: Array<string | undefined> = []
  /** The search box's text as typed; `filter.text` is its trimmed, lower-case form. */
  private searchText = ''
  private searchTimer: ReturnType<typeof setTimeout> | undefined
  private visible: number[] = []
  private selected: number | null = null
  private viewport: HTMLElement
  private spacer: HTMLElement
  private rows: HTMLElement
  private summary: HTMLElement
  private controls: HTMLElement

  constructor(
    el: HTMLElement,
    private onSelect: (index: number) => void,
    private onFilterChange: (visible: Set<number>) => void,
  ) {
    this.controls = h('div', { class: 'filters' })
    this.summary = h('p', { class: 'muted summary' })
    this.rows = h('div', { class: 'rows' })
    this.spacer = h('div', { class: 'spacer' }, this.rows)
    this.viewport = h('div', { class: 'viewport', role: 'listbox', 'aria-label': 'Records', tabindex: 0 }, this.spacer)
    this.viewport.addEventListener('scroll', () => this.paint())
    this.viewport.addEventListener('keydown', (e) => this.onKey(e))
    el.append(this.controls, this.summary, this.viewport)
  }

  setResult(r: AnalysisResult | null) {
    this.result = r
    this.selected = null
    this.laneCats = r ? r.events.map((e) => laneCategoriesOf(e.laneCodes)) : []
    const events = r?.events ?? []
    this.flags = new Uint8Array(events.length)
    this.scopeTips = []
    this.limitTips = []
    events.forEach((e, i) => {
      const limit = hasWeightOrWidthLimit(e.vehicleScope)
      this.flags[i] = (e.vehicleScope?.limited ? RESTRICTION : 0) | (e.validity.schedule === 'scheduled' ? SCHEDULED : 0) | (limit ? LIMIT : 0)
      this.scopeTips.push(e.vehicleScope?.limited ? scopeTooltip(e.vehicleScope) : undefined)
      this.limitTips.push(limit ? limitTooltip(e.vehicleScope) : undefined)
    })
    this.filter.lanes.clear()
    this.renderControls()
    this.apply()
  }

  /** Re-applies the filter (e.g. after passability changed with the profile). */
  refresh() {
    this.apply()
  }

  private renderControls() {
    clear(this.controls)
    if (!this.result) return
    const counts: Record<string, number> = {}
    for (const e of this.result.events) counts[e.type] = (counts[e.type] ?? 0) + 1
    const chips = h('div', { class: 'chips' })
    for (const t of Object.keys(TYPE_LABEL) as RestrictionType[]) {
      const cb = h('input', { type: 'checkbox', checked: this.filter.types.has(t) })
      cb.addEventListener('change', () => {
        if (cb.checked) this.filter.types.add(t)
        else this.filter.types.delete(t)
        this.apply()
      })
      chips.append(h('label', { class: 'chip' }, cb, h('span', { class: 'swatch', style: `background:${TYPE_COLORS[t]}` }), `${TYPE_LABEL[t]} (${(counts[t] ?? 0).toLocaleString('en')})`))
    }
    const pass = filterSelect<RecordFilter['passability']>(
      'Passability',
      [['any', 'any passability'], ...(Object.entries(PASS_LABEL) as Array<[Passability, string]>)],
      this.filter.passability,
      (v) => {
        this.filter.passability = v
        this.apply()
      },
    )
    const loc = filterSelect<RecordFilter['location']>(
      'Location',
      [
        ['any', 'all locations'],
        ['drawn', 'on the map'],
        ['not-drawn', 'not drawable'],
        ['openlr', 'OpenLR present'],
      ],
      this.filter.location,
      (v) => {
        this.filter.location = v
        this.apply()
      },
    )
    let restricted = 0
    let scheduled = 0
    let limited = 0
    for (const f of this.flags) {
      if (f & RESTRICTION) restricted++
      if (f & SCHEDULED) scheduled++
      if (f & LIMIT) limited++
    }
    const total = this.flags.length
    const n = (x: number) => x.toLocaleString('en')
    const restr = filterSelect<RecordFilter['restriction']>(
      'Restriction',
      [
        ['any', 'restriction or not'],
        ['yes', `restriction (${n(restricted)})`],
        ['no', `no restriction (${n(total - restricted)})`],
        ['limit', `weight or width limit (${n(limited)})`],
      ],
      this.filter.restriction,
      (v) => {
        this.filter.restriction = v
        this.apply()
      },
    )
    const sched = filterSelect<RecordFilter['schedule']>(
      'Validity',
      [
        ['any', 'any validity'],
        ['continuous', `continuous (${n(total - scheduled)})`],
        ['scheduled', `scheduled (${n(scheduled)})`],
      ],
      this.filter.schedule,
      (v) => {
        this.filter.schedule = v
        this.apply()
      },
    )
    const active = h('input', { type: 'checkbox', checked: this.filter.activeNow })
    active.addEventListener('change', () => {
      this.filter.activeNow = active.checked
      this.apply()
    })
    // Starts from the text typed so far, so a box rebuilt for a new file keeps showing the search that applies.
    const search = h('input', { type: 'search', placeholder: 'Search id, road, text…', 'aria-label': 'Search records', value: this.searchText })
    search.addEventListener('input', () => {
      this.searchText = search.value
      clearTimeout(this.searchTimer)
      // Reads this.searchText, not search.value: the box may have been rebuilt for another file by then.
      this.searchTimer = setTimeout(() => {
        this.filter.text = this.searchText.trim().toLowerCase()
        this.apply()
      }, 200)
    })
    this.controls.append(chips, h('div', { class: 'row' }, pass, loc, restr, sched, h('label', { class: 'chip', title: 'Hides records that are not in force now. Records whose schedule cannot be evaluated stay visible.' }, active, 'active now')), this.laneControls() ?? '', search)
  }

  /** Lane-configuration chips, only when the feed has lane status codes. */
  private laneControls(): HTMLElement | null {
    const r = this.result!
    if (!r.events.some((e) => e.laneCodes.length)) return null
    const counts = new Map<LaneCategory, number>()
    for (const cats of this.laneCats) for (const c of cats) counts.set(c, (counts.get(c) ?? 0) + 1)
    const chips = h('div', { class: 'chips lane-chips' })
    for (const spec of LANE_CATEGORIES) {
      const n = counts.get(spec.id) ?? 0
      const cb = h('input', { type: 'checkbox', disabled: n === 0, checked: this.filter.lanes.has(spec.id) })
      cb.addEventListener('change', () => {
        if (cb.checked) this.filter.lanes.add(spec.id)
        else this.filter.lanes.delete(spec.id)
        this.apply()
      })
      chips.append(
        h('label', { class: `chip${n ? '' : ' empty'}`, title: `Lane status codes with ${spec.rule}` }, cb, laneCategoryIcon(spec.id, 16), `${spec.label} (${n.toLocaleString('en')})`),
      )
    }
    return h(
      'details',
      { class: 'lane-filter', open: true },
      h('summary', null, 'Lane configuration'),
      h('p', { class: 'muted' }, 'Records whose laneStatusCoded or extendedLaneStatusCoded shows any of the selected configurations.'),
      chips,
    )
  }

  private matches(e: RoadEvent, i: number, now: number): boolean {
    const f = this.filter
    if (!f.types.has(e.type)) return false
    if (f.lanes.size && !this.laneCats[i]!.some((c) => f.lanes.has(c))) return false
    if (f.passability !== 'any' && this.result!.recordPassability[e.id]?.classification !== f.passability) return false
    if (f.location === 'drawn' && !e.geometry) return false
    if (f.location === 'not-drawn' && e.geometry) return false
    if (f.location === 'openlr' && !e.openlr.length) return false
    const flags = this.flags[i]!
    if (!restrictionFilterKeeps(f.restriction, !!(flags & RESTRICTION), !!(flags & LIMIT))) return false
    if (f.schedule !== 'any' && !!(flags & SCHEDULED) !== (f.schedule === 'scheduled')) return false
    // 'unknown' stays visible: a schedule the viewer cannot evaluate is not evidence of inactivity.
    if (f.activeNow && isActiveAt(e.validity, now) === 'no') return false
    if (f.text) {
      const hay = `${e.id} ${e.situationId} ${e.roadNumber ?? ''} ${e.roadName ?? ''} ${e.description ?? ''} ${e.recordType ?? ''} ${e.managementTypes.join(' ')}`.toLowerCase()
      if (!hay.includes(f.text)) return false
    }
    return true
  }

  private apply() {
    const r = this.result
    this.visible = []
    if (r) {
      const now = Date.now()
      r.events.forEach((e, i) => {
        if (this.matches(e, i, now)) this.visible.push(i)
      })
    }
    const drawn = r ? this.visible.filter((i) => r.events[i]!.geometry).length : 0
    this.summary.textContent = r ? `${this.visible.length.toLocaleString('en')} of ${r.events.length.toLocaleString('en')} records · ${drawn.toLocaleString('en')} on the map` : ''
    this.spacer.style.height = `${this.visible.length * ROW}px`
    this.paint()
    this.onFilterChange(new Set(this.visible))
  }

  select(index: number | null, scroll = true) {
    this.selected = index
    if (index !== null && scroll) {
      const pos = this.visible.indexOf(index)
      if (pos >= 0) {
        const top = pos * ROW
        if (top < this.viewport.scrollTop || top > this.viewport.scrollTop + this.viewport.clientHeight - ROW) this.viewport.scrollTop = top - this.viewport.clientHeight / 2
      }
    }
    this.paint()
  }

  private onKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const pos = this.selected === null ? -1 : this.visible.indexOf(this.selected)
    const next = this.visible[Math.max(0, Math.min(this.visible.length - 1, pos + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next !== undefined) this.onSelect(next)
  }

  private paint() {
    clear(this.rows)
    const r = this.result
    if (!r) return
    const first = Math.max(0, Math.floor(this.viewport.scrollTop / ROW) - 5)
    const last = Math.min(this.visible.length, first + Math.ceil((this.viewport.clientHeight || 600) / ROW) + 10)
    this.rows.style.transform = `translateY(${first * ROW}px)`
    for (let k = first; k < last; k++) {
      const i = this.visible[k]!
      const e = r.events[i]!
      const p = r.recordPassability[e.id]
      const title = [e.roadNumber, e.description ?? e.recordType].filter(Boolean).join(' · ') || e.id
      const flags = this.flags[i]!
      const row = h(
        'div',
        { class: `rec${i === this.selected ? ' selected' : ''}`, role: 'option', 'aria-selected': i === this.selected ? 'true' : 'false', title: e.id },
        h('span', { class: 'swatch', style: `background:${TYPE_COLORS[e.type]}` }),
        h('span', { class: 'rec-main' }, h('span', { class: 'rec-title' }, title), h(
            'span',
            { class: 'rec-sub' },
            flags & RESTRICTION ? h('span', { class: 'tag', title: this.scopeTips[i] }, 'restriction') : null,
            flags & LIMIT ? h('span', { class: 'tag', title: this.limitTips[i] }, 'limit') : null,
            flags & SCHEDULED ? h('span', { class: 'tag', title: 'In force only at certain times' }, 'schedule') : null,
            `${e.id}${e.geometry ? '' : ' · not drawable'}`,
          )),
        p ? h('span', { class: `pass ${p.classification}` }, PASS_LABEL[p.classification]) : null,
      )
      row.addEventListener('click', () => this.onSelect(i))
      this.rows.append(row)
    }
  }
}
