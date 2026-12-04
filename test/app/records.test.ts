// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CARRIAGEWAY_WEIGHT_IMPACT, LINE_A, LINE_C, LINE_E, V2_LORRY_OVER_12, V2_MDM, v2ClosureRec, v2Doc, v2Hours, v2Period, v2Rec, v2Situation } from '../fixtures'
import { analyse, wait } from './support'

// The list only needs the colours of the map module, not the map.
vi.mock('../../app/map', () => ({ TYPE_COLORS: { fullClosure: '#c8102e', partialClosure: '#e8740c', roadworks: '#7b4fc9', unknown: '#6b7280' } }))

import { RecordList } from '../../app/records'

// V2_MDM has neither a restriction nor a schedule. Four records that tell the selects apart: a plain one,
// two closures for some vehicles (one of them with a weight limit) and works that run at night only.
const MIXED = v2Doc(
  v2Situation('M-1', v2Rec('M-1-R', LINE_A)),
  v2Situation('M-2', v2ClosureRec('M-2-R', LINE_C, { vehicles: V2_LORRY_OVER_12 })),
  v2Situation('M-3', v2ClosureRec('M-3-R', LINE_E, { impact: CARRIAGEWAY_WEIGHT_IMPACT })),
  v2Situation('M-4', v2Rec('M-4-R', LINE_A, { periods: v2Period(undefined, undefined, v2Hours('22:00:00+02:00', '06:00:00+02:00')) })),
)

// The controls are built again for every file. They have to show the filter that still applies to
// the next file; otherwise a select reads "any" while the records are filtered.
describe('record list filters across files', () => {
  let root: HTMLElement
  let list: RecordList

  beforeEach(() => {
    document.body.innerHTML = '<div id="records"></div>'
    root = document.getElementById('records')!
    list = new RecordList(root, () => {}, () => {})
  })

  const select = (label: string) => root.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
  const search = () => root.querySelector<HTMLInputElement>('input[type="search"]')!
  const activeNow = () => [...root.querySelectorAll<HTMLInputElement>('.row input[type="checkbox"]')][0]!
  const summary = () => root.querySelector('.summary')!.textContent ?? ''
  const shown = () => Number(/^([\d,]+) of /.exec(summary())?.[1]?.replace(/,/g, ''))
  const fire = (el: Element, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }))
  function choose(label: string, value: string) {
    select(label).value = value
    fire(select(label), 'change')
  }
  function typeText(text: string) {
    search().value = text
    fire(search(), 'input')
  }
  const loadFeed = async (name: string, xml = V2_MDM) => list.setResult(await analyse(xml, name))
  const optionTexts = (label: string) => [...select(label).options].map((o) => o.textContent)

  it('lists every record of the feed before anything is filtered', async () => {
    await loadFeed('a.xml')
    expect(summary()).toMatch(/^5 of 5 records/)
    expect(select('Passability').value).toBe('any')
    expect(select('Location').value).toBe('any')
    expect(search().value).toBe('')
    expect(activeNow().checked).toBe(false)
  })

  it('keeps the Passability select on the filter that applies to the next file', async () => {
    await loadFeed('a.xml')
    choose('Passability', 'conflicting')
    expect(shown()).toBeGreaterThan(0)
    expect(shown()).toBeLessThan(5)
    const filtered = summary()

    await loadFeed('b.xml')
    expect(select('Passability').value).toBe('conflicting')
    expect(summary()).toBe(filtered)
  })

  it('keeps the Location select on the filter that applies to the next file', async () => {
    await loadFeed('a.xml')
    choose('Location', 'openlr')
    expect(summary()).toMatch(/^0 of 5 records/)

    await loadFeed('b.xml')
    expect(select('Location').value).toBe('openlr')
    expect(summary()).toMatch(/^0 of 5 records/)
  })

  it('keeps the active now box on the filter that applies to the next file', async () => {
    await loadFeed('a.xml')
    activeNow().checked = true
    fire(activeNow(), 'change')
    const filtered = summary()

    await loadFeed('b.xml')
    expect(activeNow().checked).toBe(true)
    expect(summary()).toBe(filtered)
  })

  it('keeps the text in the search box that the filter uses for the next file', async () => {
    await loadFeed('a.xml')
    typeText('  S-2 ')
    await wait(250)
    expect(shown()).toBeGreaterThan(0)
    expect(shown()).toBeLessThan(5)
    const filtered = summary()

    await loadFeed('b.xml')
    expect(search().value).toBe('  S-2 ')
    expect(summary()).toBe(filtered)
  })

  it('applies a search that is typed while the next file loads, and shows it', async () => {
    await loadFeed('a.xml')
    typeText('S-2') // the 200 ms before the filter takes it are still running
    await loadFeed('b.xml')
    await wait(250)
    expect(search().value).toBe('S-2')
    expect(shown()).toBeLessThan(5)
    expect(shown()).toBeGreaterThan(0)
  })

  it('keeps the record type chips', async () => {
    await loadFeed('a.xml')
    const chip = () => [...root.querySelectorAll<HTMLInputElement>('.chips:not(.lane-chips) input')][2]!
    chip().checked = false
    fire(chip(), 'change')
    const filtered = summary()

    await loadFeed('b.xml')
    expect(chip().checked).toBe(false)
    expect(summary()).toBe(filtered)
  })

  it('lists the mixed feed with its restrictions and schedules', async () => {
    await loadFeed('a.xml', MIXED)
    expect(summary()).toMatch(/^4 of 4 records/)
    expect(select('Restriction').value).toBe('any')
    expect(select('Validity').value).toBe('any')
    expect(optionTexts('Restriction')).toContain('restriction (2)')
    expect(optionTexts('Restriction')).toContain('weight or width limit (1)')
    expect(optionTexts('Validity')).toContain('scheduled (1)')
  })

  it('keeps the Restriction select on the filter that applies to the next file', async () => {
    await loadFeed('a.xml', MIXED)
    choose('Restriction', 'yes')
    expect(summary()).toMatch(/^2 of 4 records/)

    await loadFeed('b.xml', MIXED)
    expect(select('Restriction').value).toBe('yes')
    expect(summary()).toMatch(/^2 of 4 records/)
  })

  it('keeps the Restriction select on the weight and width limits for the next file', async () => {
    await loadFeed('a.xml', MIXED)
    choose('Restriction', 'limit')
    expect(summary()).toMatch(/^1 of 4 records/)

    await loadFeed('b.xml', MIXED)
    expect(select('Restriction').value).toBe('limit')
    expect(summary()).toMatch(/^1 of 4 records/)
  })

  it('keeps the Validity select on the filter that applies to the next file', async () => {
    await loadFeed('a.xml', MIXED)
    choose('Validity', 'scheduled')
    expect(summary()).toMatch(/^1 of 4 records/)

    await loadFeed('b.xml', MIXED)
    expect(select('Validity').value).toBe('scheduled')
    expect(summary()).toMatch(/^1 of 4 records/)
  })

  it('counts the options of the Restriction and Validity selects for the next file', async () => {
    await loadFeed('a.xml', MIXED)
    choose('Restriction', 'yes')
    choose('Validity', 'scheduled')

    // V2_MDM has no restriction and no schedule: both filters stay, and nothing passes them.
    await loadFeed('b.xml')
    expect(select('Restriction').value).toBe('yes')
    expect(select('Validity').value).toBe('scheduled')
    expect(summary()).toMatch(/^0 of 5 records/)
    expect(optionTexts('Restriction')).toContain('restriction (0)')
    expect(optionTexts('Restriction')).toContain('no restriction (5)')
    expect(optionTexts('Validity')).toContain('continuous (5)')
    expect(optionTexts('Validity')).toContain('scheduled (0)')
  })

  it('clears the lane configuration chips, which belong to one feed', async () => {
    await loadFeed('a.xml')
    const chip = () => [...root.querySelectorAll<HTMLInputElement>('.lane-chips input')].find((c) => !c.disabled)!
    chip().checked = true
    fire(chip(), 'change')
    expect(list.filter.lanes.size).toBe(1)

    await loadFeed('b.xml')
    expect(list.filter.lanes.size).toBe(0)
    expect([...root.querySelectorAll<HTMLInputElement>('.lane-chips input')].some((c) => c.checked)).toBe(false)
    expect(summary()).toMatch(/^5 of 5 records/)
  })
})
