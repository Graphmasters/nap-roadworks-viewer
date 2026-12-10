# Library and development

## Library

The analysis runs without the UI, in the browser or in Node.js ≥ 20, so the same checks can run in a
pipeline. It is published on npm as
[`nap-roadworks-viewer`](https://www.npmjs.com/package/nap-roadworks-viewer):

```sh
npm install nap-roadworks-viewer
```

To build the package from source instead, see [Development](#development). Then:

```ts
import { openAsBlob } from 'node:fs'
import { analyseDatex } from 'nap-roadworks-viewer'

const blob = await openAsBlob('feed.xml.gz')     // plain or gzip
const result = await analyseDatex({ size: blob.size, stream: () => blob.stream() })

result.wellFormed                 // { ok: true } or the first error with line/column
result.meta                       // version, publication type, namespaces, extensions, axis order
result.events                     // normalised records (GeoJSON geometry with geometrySource and
                                  // geometryConfidence, lanes, validity, vehicleScope, …)
result.findings                   // findings with rule id, severity, layer, xmlPath
result.recordPassability          // per record: classification, routing action, vehicleScope, reasons
result.passability                // DQ-RW-001 / 002 / 003 findings with evidence and assumptions
result.rtti                       // RTTI 5-Star ceilings per use case and criterion
```

Other exports include `runChecks` (re-run with another profile), `extractText` (original XML of a
record by character offsets), `summariseLaneCode`, `compareLanes`, `osmLaneAttributes`,
`decodeOpenlr`, `assessRtti`, `matchEvent`, `reportsFullClosure` (the record reports `roadClosed`
or `carriagewayClosures`), and for validity `isActiveAt` (in force at an instant: `'yes'`, `'no'` or `'unknown'`),
`mergedIntervals` and `validityOverlap`. The types `VehicleScope`, `ValidityInfo`, `ValidityPeriod`,
`Recurrence`, `RoutingAction` and `Activity` describe them. See
[`src/index.ts`](https://github.com/Graphmasters/nap-roadworks-viewer/blob/main/src/index.ts) for the
full list.

### Upgrading from 1.x to 2.0

Version 2.0 reads vehicle restrictions and validity periods. It changes the `RoadEvent` model and
some results.

**Record types**: `RestrictionType` gains `'restriction'` and `'laneRestriction'`, and `TypeBasis`
gains `'vehicleScope'`, `'weightLimit'` and `'laneRestriction'`. A `switch` over `event.type` or
`event.typeBasis` that handles every value no longer type-checks until it handles the new ones.

| Record | 1.x `type` | 2.0 `type` |
|---|---|---|
| A closure for vehicles with certain characteristics (`forVehiclesWithCharacteristicsOf`, or a weight limit for the whole carriageway) | `fullClosure` | `restriction` (`typeBasis` `'vehicleScope'`) |
| A weight limit for the whole carriageway, no closure and no closed lane | `roadworks` or `unknown` | `restriction` (`typeBasis` `'weightLimit'`) |
| Only a weight or width limit for a single lane, or a width limit for the whole carriageway, no closure and no closed lane | `roadworks` or `unknown` | `laneRestriction` (`typeBasis` `'laneRestriction'`) |

To ask whether a record is a restriction, use `event.type === 'restriction'`. `reportsFullClosure`
still tells whether a record reports `roadClosed` or `carriagewayClosures`, a restriction with
`typeBasis` `'vehicleScope'` included; a restriction with `typeBasis` `'weightLimit'` reports no
closure. See [Record type](passability.md#record-type) for the order in which the type is derived.

**Validity fields** are replaced by `RoadEvent.validity`:

| 1.x | 2.0 |
|---|---|
| `event.validFrom` | `event.validity.from` |
| `event.validTo` | `event.validity.to` |
| `event.validityStatus` | `event.validity.status` |
| `event.hasPeriods` | `event.validity.declaresPeriods` (any period element present), or `event.validity.schedule === 'scheduled'` (in force only at certain times) |

`event.validity` also holds the parsed `periods` and `exceptions`.

**Vehicle fields**: `event.vehicleCharacteristics` (a list of strings) is replaced by
`event.vehicleScope`:

| 1.x | 2.0 |
|---|---|
| `event.vehicleCharacteristics` | `event.vehicleScope?.summary` (one line per selector or limit) |
| | `event.vehicleScope?.limited`, `uninterpreted`, `selectors` (one line per selector with content), `vehicleTypes`, `loadTypes`, `criteria`, `laneRestrictions`, `carriagewayMaxWeight`, `residualHeight` |

**Results that change:**

- A new routing action, `block_for_vehicles`. A `switch` over `routingAction` that handles every
  value no longer type-checks until it handles the new one. The union of the values is now exported
  as the type `RoutingAction`; in 1.x it was only the inline type of `routingAction` in
  `RecordPassability` and `PassabilityFinding`.
- Records whose `validPeriod` entries only repeat the overall window or follow each other are no
  longer `conditional`: they become `closed` or `restricted` like any continuous record.
- Restrictions with `forVehiclesWithCharacteristicsOf` move from `closed` or `conflicting` to
  `restricted` with `block_for_vehicles` (or stay `conditional` when scheduled). They get no
  `DQ-RW-001` or `DQ-RW-002`.
- Restrictions that report a closure and have only a weight limit for the whole carriageway are
  checked like any closure. When the lane status keeps all lanes open (or lanes open in both
  directions), they get `DQ-RW-002` and are `conflicting`; with a cause that only bans stopping,
  they get `DQ-RW-001`. When nothing contradicts them, they are `restricted` with
  `block_for_vehicles` (`conditional` when scheduled).
- Records with a weight limit for the whole carriageway and no closure or closed lane (`typeBasis`
  `'weightLimit'`) move from `roadworks` or `unknown` types and from `passable` or `unknown`
  classes to `restricted` with `block_for_vehicles` (`conditional` with `manual_review` when
  scheduled). They claim no closure, so they get no `DQ-RW-001` or `DQ-RW-002`.
- A record that closes lanes keeps its partial or full closure type. When it also has a weight limit
  for the whole carriageway, a partial closure moves from `do_not_block` to `block_for_vehicles`
  (`conditional` with `manual_review` when scheduled) and its reasons name the weight limit; a
  full closure by lane status is judged on the lane status, unless the record also states a residual
  road width or a weight limit (`DQ-RW-003`, below).
- No restriction counts as independent closure evidence in another record's `DQ-RW-001`.
- New finding `DQ-RW-003`: a lane status that closes all lanes next to a residual road width
  (`residualRoadWidth`) or a maximum vehicle weight (`maxVehicleWeight`) above zero. The record with
  the lane status, and the closure records it confirms, move from `closed` to `conflicting` with
  `manual_review` (also from `restricted` with `block_for_vehicles` for a weight-only closure with its
  own closed lanes, and from `conditional`). A zero value, a residual height and a minimum lane
  width do not count. A closure with `forVehiclesWithCharacteristicsOf` is not checked.
- Lane restrictions are `restricted` with `do_not_block` (`conditional` when scheduled).
- `VehicleScope.limited` is true for a `forVehiclesWithCharacteristicsOf` selector with content, or
  for a weight limit for the whole carriageway, on any record. Only a closure, or a weight limit on
  a record without a closure or closed lane, makes the record a restriction; any other record keeps
  its type and shows a second badge. A selector whose
  content the viewer does not read (for example DATEX II v3 `emissions`, or only extensions) still
  counts; `VehicleScope.uninterpreted` is then true and the selector's summary line ends with
  "criteria not interpreted".
- `DQ-RW-001` compares the explicit `validPeriod` intervals of both records after the overall
  windows, so records whose periods do not intersect no longer get it. When the periods cannot be
  compared (either record has recurring times or exception periods, or a time is missing), the
  finding is kept and its assumptions say so. A closure whose stopping-ban causes never overlap
  with it is judged on the lane evidence that is left: with none, it is `closed` with `block`
  (`restricted` with `block_for_vehicles` for a restriction), or `conditional` with `manual_review`
  when it is scheduled (in 1.x a record with any period element was `closed` with `manual_review`
  there); open lanes of another cause that overlaps can still
  raise `DQ-RW-002`. The finding lists only the stopping-ban causes that overlap with the closure.
- `DQ-RW-002` also fires when the lane status keeps all lanes open. Its evidence adds the line
  "forVehiclesWithCharacteristicsOf names no vehicles: nothing limits the closure to some vehicles."
  Both findings ignore the open, partly open or stopping-ban lanes of a cause record whose validity
  does not overlap with the closure (overall windows or explicit periods); when the overlap cannot
  be decided, they still count.
- `DQ-RW-001` and `DQ-RW-002` feed the terminology and correctness ceilings of the [RTTI indicators](rtti.md),
  and `DQ-RW-003` the correctness ceiling. The
  new `DQ-RW-002` cases, for example a closure with its own all-open lane status, can lower both
  ceilings, and every `DQ-RW-003` record counts as one with an internal contradiction. Findings that no longer fire (periods that do not intersect, causes that do not overlap,
  restrictions with `forVehiclesWithCharacteristicsOf`) can raise them. The use cases of the RTTI
  indicators do not change: a restriction that is a closure (`typeBasis` `'vehicleScope'`) still
  counts as a closure there, and neither a restriction from a weight limit (`'weightLimit'`) nor a
  lane restriction changes anything.
- The out-of-scope reason of the RTTI indicators for a partial closure without a roadworks cause now
  reads "partial closure without a roadworks cause" (`rtti.outOfScope`, `rtti.notRated`). It said
  "lane restriction" in 1.x, which is now a record type of its own.
- A lane code with a reversible lane (`w`, alternating traffic on one shared lane) no longer counts as
  a closed direction: `w2x` leaves a passage in both directions. `RTTI-TERM-01` no longer fires for
  roadworks with such a code, and a closure whose lane status has one gets `DQ-RW-002` and is
  `conflicting` with `manual_review`; in 1.x it was read as a one-direction closure. `LaneCodeSummary`
  gains `reversibleLanes`. The `terminology` ceiling of the RTTI indicators can rise for feeds that publish
  alternating traffic this way, and the new `DQ-RW-002` cases can lower it.
- DATEX II v3 `managedCause` links resolve: the cause id is read from `managedCause/objectReference/@id`
  as well as from the v2 `managedCause/@id`. v3 records gain their `causeRecordIds`, so `MDM-H02` no
  longer fires on a v3 traffic management record that names its cause, and `REF-001` … `REF-003` now
  check v3 links.
- A record without lane status is typed by the lane counts of its impact (`typeBasis` `'laneImpact'`,
  new): no operational lane makes a `fullClosure` (`closed` with `manual_review`, `conditional` when
  scheduled), fewer operational lanes than `originalNumberOfLanes` a `partialClosure` (`restricted`).
  Every lane operational and none restricted makes the record `passable` instead of `unknown`.
  `numberOfLanesRestricted` alone changes nothing. A lane status always comes first, so this concerns
  DATEX II v3 feeds and v2 records without one. `isRttiClosureViaType` treats `'laneImpact'` like `'laneStatus'`, and
  `RTTI-SPEC-01` names a closure that only the counts imply.
- `RTTI-TERM-01` no longer fires when the impact leaves an operational lane, although every original
  lane is restricted, or when the record or a linked record of its situation reports
  `singleAlternateLineTraffic` or `contraflow`: the direction keeps a lane. The `terminology` ceiling
  of the RTTI indicators can rise for v3 feeds that publish alternating traffic or contraflow.
- `RTTI-SPEC-01` no longer reports a `lane` with `laneUsage` `hardShoulder` and no `laneNumber`. The
  hard shoulder is outside the lane numbering (`laneNumber` 1 is the lane next to it), and the RTTI
  reference profile does not count it as a driving lane; the rule that `laneUsage` and `laneNumber` go
  together applies to numbered lanes with a non-generic usage. `LaneDetail.laneUsageWithoutNumber`
  ignores `hardShoulder`. The `useOfSpecification` ceiling can rise for feeds that publish closed hard
  shoulders this way.
- A DATEX II v3 `gmlMultiPolygon` (`AreaLocation`) is drawn as a `Polygon` or `MultiPolygon` with
  `geometrySource` `'gmlPolygon'` (new) and `geometryConfidence` `'direct'`. Such records no longer
  get `LOC-001`, and `locationMethods` lists `gmlMultiPolygon`. Code that switches over
  `GeometrySource` or over the GeoJSON geometry type needs the new cases.
- New finding `REF-004` (information): a `managedCause` that is the `overallSituation` of a situation
  (`situationExtension/situationExtended`). In 1.x it was `REF-001`, "not in the file". `Situation`
  gains `overall`, that record as a `RoadEvent` with `overall: true` and its location resolved. It is not
  in `Situation.recordIds` or `AnalysisResult.events`, so no check, passability or RTTI indicator sees it.
- `Recurrence.unresolved` lists restricting elements that are read but not evaluated:
  `recurringSpecialDay` and the DATEX II v3 `applicableInstanceOfDayWithinMonth` and
  `applicableCalenderWeekWithinMonth`. They make a record scheduled, and `isActiveAt` answers
  `'unknown'` when only they could decide. `recurringSpecialDay` is read in valid and exception
  periods, in the period itself (DATEX II v3) or in `periodExtension/periodExtended` (v2.3). With
  `intersectWithApplicableDays` true, it narrows every day, week and month recurrence of its period
  (for example "Mondays that are public holidays": `'unknown'` on a Monday, `'no'` on other days);
  with `false`, it is an alternative of its own; when the flag is missing, both readings apply, so
  the answer is `'unknown'` wherever the special day could matter.
- In the app, the **active now** filter honours periods, recurring times, exceptions and the status
  `suspended`.

**Packaging:** `@types/geojson` is now a runtime dependency. The published typings
(`dist/index.d.ts`) import `Geometry` from `geojson`, so in 1.x a TypeScript consumer without
`skipLibCheck` could fail with `Cannot find module 'geojson'`. Nothing to do on your side; the
type package is installed with the library.

See [Passability and contradictions](passability.md) for the details.

## Development

Building and testing need Node.js 22.18 or later in the 22 line, 24.11 or later in the 24 line, or
26 or later, as the build tool tsup does. `devEngines` in `package.json` states this range, so
`npm ci` stops on other versions.

```sh
git clone https://github.com/Graphmasters/nap-roadworks-viewer.git
cd nap-roadworks-viewer
npm ci
npm run dev          # http://localhost:5173/nap-roadworks-viewer/
npm test             # Vitest, synthetic DATEX II fixtures in test/fixtures.ts, DOM tests in test/app/
npm run typecheck
npm run build        # library → dist/
npm run build:app    # GitHub Pages site → _site/
```

Lane interpretation, tile feature ids and the OSM API client come from the
[osm-lanes](https://www.npmjs.com/package/osm-lanes) npm package; the lane diagrams from
[lane-status-viewer](https://www.npmjs.com/package/lane-status-viewer).

The repository contains no real feed data. Tests use small, hand-written XML documents. To run the
checks against your own downloads, point the opt-in test at a folder of feeds:

```sh
DATEX_SAMPLES_DIR="/path/to/feeds" npx vitest run test/samples.test.ts
```

The page in `app/` has DOM tests in `test/app/`. They run in [happy-dom](https://github.com/capricorn86/happy-dom),
which a test file selects with `// @vitest-environment happy-dom` on its first line. The record list
test builds the list in an empty page. The test of `app/main.ts` loads it into the markup of
`app/index.html`, with stubs for the map and the web worker that record what the page asks of them and
answer when the test says so. MapLibre needs WebGL and is not loaded in tests, so the drawing itself
is not tested: a test checks the calls that the page makes to the map.

## This documentation

The documentation is written in Markdown in `docs/` and built with [MkDocs](https://www.mkdocs.org)
and its built-in `readthedocs` theme. Code is highlighted at build time with
[Pygments](https://pygments.org), styled by `docs/css/pygments.css`. The [XML examples](examples.md) in
`docs/examples/` are tested by `test/docs-examples.test.ts`: each must give the main results the pages
describe, and every excerpt a page quotes must match whole lines of its file.

```sh
python3.12 -m venv .venv && . .venv/bin/activate   # Python 3.11.5 or newer
pip install -r requirements-docs.txt
mkdocs serve           # http://127.0.0.1:8000/nap-roadworks-viewer/docs/
mkdocs build --strict  # → _site/docs/
```

The GitHub Pages workflow builds the app into `_site/` and the documentation into `_site/docs/`, and
deploys both together: the app at
[graphmasters.github.io/nap-roadworks-viewer](https://graphmasters.github.io/nap-roadworks-viewer/),
the documentation at
[graphmasters.github.io/nap-roadworks-viewer/docs](https://graphmasters.github.io/nap-roadworks-viewer/docs/).
Run `npm run build:app` before `mkdocs build`: Vite empties `_site/`.

## Contributing

Which checks do you need for your feed? Issues and pull requests are welcome on
[GitHub](https://github.com/Graphmasters/nap-roadworks-viewer).
