# Passability and contradictions

From the checks, the lane status and the links between records, the viewer derives one
classification and one routing action per record. The reasons are listed, so the classification can
be checked rather than believed.

## Classes and routing actions

| Class | Meaning | Routing action |
|---|---|---|
| **passable** | All driving lanes open, or only stopping/parking restrictions (a stopping ban is not a driving ban), or, without lane status, every lane operational and none restricted by the [lane counts](#lane-counts-datex-ii-v3) | do not block |
| **restricted** | Some lanes closed or a partial closure (without a weight limit for the whole carriageway, see the next row), or a [lane restriction](#lane-restrictions) | do not block |
| **restricted** | A [restriction](#restrictions): a closure for vehicles with certain characteristics, or a weight limit for the whole carriageway, also on a partial closure | block for vehicles |
| **closed** | A full closure, confirmed or not contradicted by the lane status, or every lane of one direction closed | block (manual review if the closure is only inferred from the lane status or the lane counts) |
| **conditional** | Closed or restricted, but only at certain times ([details](#continuous-or-scheduled)) | manual review / do not block |
| **conflicting** | The closure contradicts its own or its cause's lane status, or closed lanes are contradicted by a residual road width or a weight limit stated with them (see [Contradictions](#contradictions)) | manual review |
| **unknown** | No closure claim, no lane restriction or weight limit, and no lane status or unknown lane codes, and no lane counts that say more | do not block |

*Block for vehicles* means: block the road for the vehicles the record names, keep it open for all
others. The record's vehicle scope comes with it (`vehicleScope` in the [library](development.md#library)).

The Passability filter in the record list selects records by class. The **Record** tab lists the
reasons for the selected record.

## Continuous or scheduled

A closure or restriction that is in force only at certain times is **conditional**: the viewer
cannot tell from the file alone whether it applies at a given moment. The routing action is then
**manual review** for a closure, a [restriction](#restrictions) or a partial closure with a weight
limit for the whole carriageway, and **do not block** for some closed lanes or a partial closure
without such a limit, and for a [lane restriction](#lane-restrictions). A
[contradiction](#contradictions) stays **conflicting**, and passable or unknown records keep their
class. The viewer reads the `validity` of each record and calls it:

- **Continuous** when nothing interrupts it between `overallStartTime` and `overallEndTime`. That
  includes `validPeriod` entries that repeat the overall window or follow each other (gaps up to one
  second are ignored, as in `23:59:59` followed by `00:00:00`), and empty recurring elements such as
  `<recurringDayWeekMonthPeriod/>`.
- **Scheduled** when it has recurring times of day, recurring days, weeks, months or special days, exception
  periods, or explicit periods that leave gaps inside the overall window.

Only scheduled records become conditional. Before version 2.0, any period element made a record
conditional, even one that only repeated the overall window.

Passability does not look at the current time: the analysis has no clock. The same file gives the
same result, except where date-times have no UTC offset: those are read in the local time zone of
the machine that runs the analysis, so comparisons of such times can differ between machines
([Limitations](limitations.md#vehicles-and-validity)). Only the
[active now](usage.md#record-list-and-filters) filter and the Validity block of the inspector use the
current time.

## Restrictions

A record can keep some vehicles off a road and leave it open for all others, for example lorries
over 12 t on a weak bridge. Such a record is a **restriction**: a closure for vehicles with certain
characteristics, or a weight limit for the whole carriageway. A restriction is not a full closure.

### Record type

Each record gets one type (`RoadEvent.type` in the [library](development.md#library)). The viewer
takes the first step that applies:

| Step | The record has | Type |
|---|---|---|
| 1 | a closure (`roadClosed`, `carriagewayClosures`) for vehicles with certain characteristics | `restriction` |
| 2 | any other closure (`roadClosed`, `carriagewayClosures`) | `fullClosure` |
| 3 | a partial closure management type, for example `laneClosures` | `partialClosure` |
| 4 | a lane status that closes all lanes, or without lane status no operational lane by the [lane counts](#lane-counts-datex-ii-v3) | `fullClosure` |
| 5 | a lane status that closes some lanes, or without lane status fewer operational lanes than the road has | `partialClosure` |
| 6 | a weight limit for the whole carriageway | `restriction` |
| 7 | any other weight or width limit: for a single lane, or a width for the whole carriageway | `laneRestriction` |
| 8 | a works record type, for example `MaintenanceWorks` | `roadworks` |
| | none of these | `unknown` |

A record is for vehicles with certain characteristics when it has:

- a non-empty `forVehiclesWithCharacteristicsOf`: vehicle type, load type, or weight, height,
  length, width or axle characteristics; or
- a weight limit for the whole carriageway, in the German roadworks profiles: a `laneRestriction`
  with the lane `allLanesCompleteCarriageway` and a `maxVehicleWeight`. With several such entries,
  the smallest weight counts. The limit applies to every lane, so no heavier vehicle can use the
  road.

Only `forVehiclesWithCharacteristicsOf` names the vehicles. With a closure (step 1), the weight limit
for the whole carriageway is read as a closure for the heavier vehicles. That is an inference: the
profile schema documents no such combination. The reading comes from published feeds that pair the
two with a text such as "closed for vehicles over 12 t". The weight does not replace
`forVehiclesWithCharacteristicsOf`, so open lanes still contradict such a closure (see
[below](#outcomes)). Without a closure (step 6), the weight limit is the profile's own general
restriction for the carriageway: the maximum weight of the vehicles allowed on it.

A selector with content that the viewer does not read, for example DATEX II v3 `emissions`, still
makes a restriction. A selector whose only content is in extensions counts as wholly unread. In both
cases `vehicleScope.uninterpreted` is true, the selector's summary line ends with "criteria not
interpreted" (for example "lorry; criteria not interpreted", or only "criteria not interpreted"),
and the inspector shows the row "Vehicle criteria: not interpreted".

A selector or a weight limit for the whole carriageway sets `vehicleScope.limited` on any record. A
record becomes a restriction by it in two cases: it has a closure (step 1), or it has a weight limit
for the whole carriageway and no closure and no closed lane (step 6, `typeBasis` `weightLimit`). A
selector alone, on a record without a closure, does not make a restriction. A record that already
has a partial-closure management type or a lane status that closes some or all lanes (steps 3 to 5)
keeps that type whatever a selector or a weight limit says: for all lanes closed, the outcome is
judged on the lane status (a residual road width or a weight limit stated next to it contradicts it,
[`DQ-RW-003`](#dq-rw-003-closed-lanes-with-a-stated-passage)), and for some lanes closed a weight
limit for the whole carriageway still keeps heavier vehicles off the road ([Outcomes](#outcomes)). The inspector shows the vehicles and a second badge,
**restriction**, and the Restriction filter keeps the record. In the library,
`event.type === 'restriction'` tells whether a record is a restriction; `event.vehicleScope?.limited`
tells whether it is limited to some vehicles.

### Lane counts (DATEX II v3)

DATEX II v3 has no lane status. A v3 record states its lanes in the impact instead, for the direction
of its location: `numberOfOperationalLanes`, `numberOfLanesRestricted` and `originalNumberOfLanes`
(in the impact or in the carriageway of the location). A record without lane status is typed by these
counts (`typeBasis` `laneImpact`, steps 4 and 5):

- no operational lane: `fullClosure`, `closed` with manual review (`conditional` when scheduled),
  because the closure is only inferred;
- fewer operational lanes than the road has: `partialClosure`, `restricted`;
- every lane operational and none restricted: the type stays, and the record is `passable`.

`numberOfLanesRestricted` alone closes nothing: a restricted lane may only be narrowed or limited in
weight. A lane status, where a record has one, always comes first. The counts are not used as lane
evidence for a closure claim, so they raise no `DQ-RW-001`, `DQ-RW-002` or `DQ-RW-003`.

### Outcomes

A restriction **with** `forVehiclesWithCharacteristicsOf` is **restricted** with the routing action
**block for vehicles**. If it is also [scheduled](#continuous-or-scheduled), it is **conditional**
with **manual review**. The lane status is not compared with it: the lanes can stay open for the
other vehicles. It gets no `DQ-RW-001` or `DQ-RW-002`.

A restriction that **reports a closure** (step 1) and has no `forVehiclesWithCharacteristicsOf`, so
its type comes only from a weight limit for the whole carriageway, is checked like any other closure:

- If its lane status keeps all lanes open, or keeps lanes in both directions open, it gets
  [`DQ-RW-002`](#dq-rw-002-closure-with-open-lanes): **conflicting** with **manual review**.
- If its causes only ban stopping or parking, it gets
  [`DQ-RW-001`](#dq-rw-001-closure-that-contradicts-its-cause) in the same way.
- If its lane status closes all lanes, its weight limit lets vehicles up to it pass, which the closed
  lanes contradict: it gets
  [`DQ-RW-003`](#dq-rw-003-closed-lanes-with-a-stated-passage), **conflicting** with **manual
  review**. The same holds when the closed lanes are those of its cause and the weight limit is the
  closure's own.
- Otherwise (no lane status, every lane of one direction closed, lane codes that
  cannot be read, causes outside its validity), it is **restricted** with **block for vehicles**,
  or **conditional** with **manual review** when it is scheduled. The reasons add
  "forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which
  vehicles the closure applies to." (the element is missing or has no content).

A restriction **without a closure** (step 6) claims nothing that a lane status could contradict, so
it gets no `DQ-RW-001` or `DQ-RW-002`. It is **restricted** with **block for vehicles**: every lane
is open to the vehicles up to the weight limit, and to no others. If it is
[scheduled](#continuous-or-scheduled), it is **conditional** with **manual review**. The reasons
give the vehicle characteristics (the selector, if there is one, and the weight limit), and what
the lane status says when it says anything: all lanes open, only
stopping or parking restrictions, or codes that cannot be read ("Restricted for vehicles with
characteristics of whole carriageway: max weight 7.5. All driving lanes open according to the lane
status.").

A record that closes lanes keeps its partial or full closure type (steps 3 to 5), and the weight
limit is shown next to it. For all lanes closed, the outcome is judged on the lane status; a weight
limit or a residual road width in the same record contradicts it
([`DQ-RW-003`](#dq-rw-003-closed-lanes-with-a-stated-passage)), so the record is **conflicting** with
**manual review**. A
partial closure with a weight limit for the whole carriageway is **restricted** with **block for
vehicles** (**conditional** with **manual review** when scheduled): the limit holds on the lanes
that stay open as well. Its reasons add the vehicle characteristics (the selector, if there is one,
and the weight limit) to "Some lanes closed." or "Management type laneClosures."

In all cases the vehicle scope is attached to the result. A restriction does not count as closure
evidence for another record's `DQ-RW-001`.

For the [RTTI indicators](rtti.md), a restriction that is a closure (step 1) still counts as a
closure: it is a closure record. A restriction without a closure (step 6) is no closure there: the
situation is rated as before, for example as roadworks. The vehicle classification criterion counts
only records that name vehicles in `forVehiclesWithCharacteristicsOf` or `vehicleCharacteristics`,
whatever their type; a weight limit does not count. Apart from that criterion, the vehicle scope
changes no RTTI check directly. But `DQ-RW-001` and `DQ-RW-002` feed the terminology and correctness
ceilings of the RTTI indicators, and `DQ-RW-003` the correctness ceiling. A closure that names its vehicles in `forVehiclesWithCharacteristicsOf`
gets neither finding, so for it those ceilings can be higher. A weight-only restriction with a closure
is checked like any closure (`DQ-RW-001` or `DQ-RW-002`, and `DQ-RW-003` when closed lanes contradict its
weight limit), so it can lower them.

### Lane restrictions

A weight or width limit for a single lane (`laneRestriction` with `lane1`, `lane2`, …, and a
`maxVehicleWeight` or `minLaneWidth`) is a **lane restriction**. So is a width limit for the whole
carriageway, which narrows the lanes but names no weight. It is its own type (`laneRestriction`,
step 7 above), not a restriction: the other lanes stay open to every vehicle. A record that has no
closure and no closed lanes, but such a limit, is **restricted** with **do not block**, or
**conditional** with **do not block** when it is scheduled. The reasons list the limits, for example
"Lane restrictions: lane2 max weight 3.5."

From [lane-restriction-v2.xml](examples/lane-restriction-v2.xml): roadworks keep all lanes open, but
one lane is for vehicles up to 3.5 t:

<!-- example: lane-restriction-v2.xml -->
```xml
<impactExtended>
  <laneStatusCoded>uu2oo</laneStatusCoded>
  <laneRestriction>
    <lane>lane2</lane>
    <maxVehicleWeight>3.5</maxVehicleWeight>
  </laneRestriction>
</impactExtended>
```

The same roadworks can carry the weight limit for the whole carriageway instead. Then no lane is
left for the heavier vehicles, and the record is a [restriction](#restrictions) (step 6), not a lane
restriction. In the same file, record `EX-8-W`:

<!-- example: lane-restriction-v2.xml -->
```xml
<impactExtended>
  <laneStatusCoded>uu2oo</laneStatusCoded>
  <laneRestriction>
    <lane>allLanesCompleteCarriageway</lane>
    <maxVehicleWeight>7.5</maxVehicleWeight>
  </laneRestriction>
</impactExtended>
```

It is **restricted** with **block for vehicles**: the lanes are open, but not for vehicles over 7.5 t.

A lane restriction does not change a closure. A closure with a weight limit for one lane stays a
full closure, and a partial closure stays a partial closure. These do not make a closure a
restriction either, but the inspector shows them:

- `residualHeight`, the largest height that can pass;
- `vehicleCharacteristics`: the vehicles involved in an incident, not the vehicles a measure applies to.

A `laneRestriction` with neither a weight nor a width carries no vehicle information and is ignored.

### Example: closed for vehicles over 12 t

[vehicle-restricted-closure-v2.xml](examples/vehicle-restricted-closure-v2.xml) holds two bridge
closures for heavy vehicles. Both records report `roadClosed`:

<!-- example: vehicle-restricted-closure-v2.xml -->
```xml
<complianceOption>mandatory</complianceOption>
<roadOrCarriagewayOrLaneManagementType>roadClosed</roadOrCarriagewayOrLaneManagementType>
```

In the first, `EX-5-C`, the lane status keeps all lanes open in both directions, and a weight limit
applies to the whole carriageway:

<!-- example: vehicle-restricted-closure-v2.xml -->
```xml
<impactExtended>
  <laneStatusCoded>uu2oo</laneStatusCoded>
  <laneRestriction>
    <lane>allLanesCompleteCarriageway</lane>
    <maxVehicleWeight>12000.0</maxVehicleWeight>
  </laneRestriction>
</impactExtended>
```

The viewer reads this as a restriction for vehicles over the weight limit, as the record's comment
"closed for vehicles over 12 t" says. But nothing names the vehicles, and the lanes are open. The
record gets `DQ-RW-002` and is **conflicting** with **manual review**. The weight is shown as
published: the profile's unit is tonnes, but some feeds publish kilograms, as here (`12000.0` for
12 t). See [Limitations](limitations.md#vehicles-and-validity).

Its two validity periods follow each other, so the record is **continuous**, not conditional:

<!-- example: vehicle-restricted-closure-v2.xml -->
```xml
<validPeriod>
  <startOfPeriod>2026-06-08T07:00:00+02:00</startOfPeriod>
  <endOfPeriod>2026-06-14T23:59:59+02:00</endOfPeriod>
</validPeriod>
<validPeriod>
  <startOfPeriod>2026-06-15T00:00:00+02:00</startOfPeriod>
  <endOfPeriod>2026-06-26T17:00:00+02:00</endOfPeriod>
</validPeriod>
```

The second, `EX-6-C`, has the same open lanes and the same weight limit, but names the vehicles in
`forVehiclesWithCharacteristicsOf`: lorries.

<!-- example: vehicle-restricted-closure-v2.xml -->
```xml
<complianceOption>mandatory</complianceOption>
<forVehiclesWithCharacteristicsOf>
  <vehicleType>lorry</vehicleType>
</forVehiclesWithCharacteristicsOf>
<roadOrCarriagewayOrLaneManagementType>roadClosed</roadOrCarriagewayOrLaneManagementType>
```

This is the clear way to publish such a closure. The record is **restricted** with **block for
vehicles**, and gets no `DQ-RW-001` or `DQ-RW-002`: the open lanes are for the other vehicles.

The two MDM roadworks profiles differ here. Profile 04-00-00 has no
`forVehiclesWithCharacteristicsOf` on the record, so a feed in that profile cannot name the vehicles,
and a closure whose lane status keeps all lanes open (or lanes open in both directions) is flagged
there whatever its weight limit says. Profile 04-03-00 has the element, with `vehicleType` and
`loadType` only: it names lorries, not a weight, so the limit stays in `laneRestriction`. Weight
criteria such as `grossWeightCharacteristic` exist only in full DATEX II feeds.

## Contradictions

Some records contradict themselves or each other. The viewer flags three patterns.

### DQ-RW-001: closure that contradicts its cause

A record claims a closure (`roadClosed`, `carriagewayClosures`), but the record it names as its
cause (`managedCause`) only describes a stopping or parking prohibition: extended lane codes such as
`H` or `P` (see [Lanes](matching-lanes.md#lanes)), no closed lane. The steps:

1. Resolve the `managedCause` links inside the situation. Missing (`REF-001`), cyclic (`REF-002`),
   cross-situation (`REF-003`) and overall-record (`REF-004`) references are reported separately.
2. Read the lane evidence of the closure, or of its cause when the closure has none. When
   `laneStatusCoded` and `extendedLaneStatusCoded` disagree, the more restrictive reading wins.
   Unknown codes never count as open lanes. The open, partly open or stopping-ban lanes of a cause
   whose validity does not overlap with the closure are set aside (compared as in step 3), so they
   do not hide a finding raised by another cause that does overlap. The closure's own lane status
   always counts, and so does a cause that closes all lanes or whose lane codes cannot be read.
3. Skip the finding when the validity of the closure overlaps with none of its stopping-ban causes.
   The viewer compares the overall windows, then the explicit `validPeriod` entries of both records.
   If either record has recurring times of day, recurring days, weeks or months, special days or
   exception periods, the times are not compared: they are assumed to overlap, and the finding's
   assumptions say so. The same holds when a time is missing. A closure skipped this way
   is then judged on the lane evidence that is left: with none, it is **closed** with **block**
   (a [restriction](#restrictions): **restricted** with **block for vehicles**), or **conditional**
   with **manual review** when it is [scheduled](#continuous-or-scheduled); open lanes of another
   cause that overlaps can still raise `DQ-RW-002`. The finding lists only the stopping-ban causes
   that overlap with the closure.
4. If other records in the situation report a closure for the *same section* (their drawn lines
   overlap within 30 m) at an overlapping time, say so: the case needs review rather than correction.
   A straight line through OpenLR points cuts corners, so this test is less reliable for it. A
   [restriction](#restrictions) does not count as such a record.

A restriction with `forVehiclesWithCharacteristicsOf` gets no `DQ-RW-001`. A restriction that
reports a closure and has only a weight limit for the whole carriageway is checked like any other
closure; its finding says "closure with a weight limit" instead of "road closure", its evidence
adds that `forVehiclesWithCharacteristicsOf` names no vehicles, and its assumptions add that the
weight limit is read as the vehicles the closure applies to. A restriction without a closure claims
nothing, so it is not checked.

#### Example: closed or not?

From [extended-lane-status-v2.xml](examples/extended-lane-status-v2.xml): a closure record reports
`roadClosed` and names a works record as its cause.

<!-- example: extended-lane-status-v2.xml -->
```xml
<cause xsi:type="ManagedCause">
  <managedCause targetClass="SituationRecord" id="EX-3-W" version="1"/>
</cause>
```

<!-- example: extended-lane-status-v2.xml -->
```xml
<complianceOption>mandatory</complianceOption>
<roadOrCarriagewayOrLaneManagementType>roadClosed</roadOrCarriagewayOrLaneManagementType>
```

The cause's lane status keeps both lanes open; the extended code adds a no-stopping zone (`H`) on
each side:

<!-- example: extended-lane-status-v2.xml -->
```xml
<laneStatusCoded>u1o</laneStatusCoded>
<extendedLaneStatusCoded>Hu1oH</extendedLaneStatusCoded>
```

Both cannot be true at the same time. The viewer flags a possible incorrect road closure
(`DQ-RW-001`), classifies the closure as **conflicting** and recommends **manual review**; only the
publisher can tell what is really happening on site. The works record itself is *passable*: a
stopping ban is not a driving ban.

### DQ-RW-002: closure with open lanes

A record reports a closure, but its own or its cause's lane status keeps lanes open: either all
lanes, or some lanes in both directions (a lane status without a direction separator that closes
only some lanes counts as both). No `forVehiclesWithCharacteristicsOf` says that the open lanes are
for other vehicles, so the closure and the lanes contradict each other. The finding's message says
which:

- "Full closure reported, but the linked lane status keeps all lanes open."
- "Full closure reported, but the linked lane status keeps lanes in both directions open."
- For a [restriction](#restrictions) that reports a closure and has only a weight limit for the
  whole carriageway: "Closure with a weight limit reported, but the linked lane status keeps all lanes open and
  forVehiclesWithCharacteristicsOf does not name the vehicles." (or "keeps lanes in both directions
  open").

The evidence adds the line "forVehiclesWithCharacteristicsOf names no vehicles: nothing limits the
closure to some vehicles." (the element is missing or has no content). For the weight-only case it
reads "forVehiclesWithCharacteristicsOf names no vehicles: the weight limit alone does not say which
vehicles the closure applies to.", and the assumptions add that the weight limit is read as the
vehicles the closure applies to and does not replace `forVehiclesWithCharacteristicsOf`.

A lane status that closes every lane of one direction is read as a one-direction closure instead,
and not flagged. A reversible lane (`w`, alternating traffic) belongs to neither direction and is open to
both in turn, so a lane status with one never closes a direction: a closure with `w2x` is flagged. A restriction with `forVehiclesWithCharacteristicsOf` is not flagged either: its
open lanes are for the other vehicles. Before version 2.0, a closure whose lane status kept all
lanes open got no finding.

Open lanes of a cause record count only if its validity can overlap with the closure. The viewer
compares the overall windows and the explicit `validPeriod` entries, as in step 3 of `DQ-RW-001`.
Open, partly open and stopping-ban lanes of a cause whose times do not overlap are ignored, for
`DQ-RW-002` as for `DQ-RW-001`; if the overlap cannot be decided (recurring times, special days,
exception periods, a missing time), they still count. The closure's own lane status always counts.
A closure left without lane evidence this way is **closed** with **block** (a restriction:
**restricted** with **block for vehicles**), or **conditional** with **manual review** when it is
scheduled.

When the lane status of a closure cannot be interpreted (unknown codes), the reasons say so. They no
longer say that no lane status is available.

### DQ-RW-003: closed lanes with a stated passage

A lane status closes all lanes (`x2x`, for example), but the same record also says that vehicles can
pass: a residual road width above zero (`residualRoadWidth`), or a maximum vehicle weight above zero
in a `laneRestriction` (`maxVehicleWeight`, for the whole carriageway or for one lane), which is
the weight of the vehicles *allowed* on the lane. Both cannot be true. A value of zero is no passage
and agrees with the closed lanes. The residual height and the minimum lane width are no passage
either: one is a clearance, the other a width of the lane itself.

The viewer cannot tell which statement is right, so it marks the records instead of choosing:

- The record with the lane status is **conflicting** with **manual review**. It is conflicting
  whether it claims a closure or not, whether it is scheduled or not, and whether it states the
  passage itself or only a closure record does: its lane status is one half of the contradiction.
- A closure record (`roadClosed`, `carriagewayClosures`) that this lane status confirms is
  **conflicting** with **manual review** too. Its reasons say "Reports roadClosed.", "Lane status
  confirms that all lanes are closed." and name the record that states the passage.
- A closure record is also conflicting when it states the width or the weight itself and the closed
  lanes are those of its cause.

One finding covers the lane status record and the closures it confirms. When a closure takes its
cause from another situation, the finding is filed under the situation of the closure, as for the
other two rules. Its message reads, for
example, "The closed lanes confirm the closure, but the record with the lane status (…) also states
a residual road width of 3.5 m and a maximum vehicle weight of 3.5 for the whole carriageway, which
leaves a passage." The evidence lists the lane status, each statement and each closure; the
assumptions say that a value above zero is read as a passage and that weights are compared as
published, without a unit.

A closure that several records confirm with closed lanes stands when one of them states no passage
and the closure record states none itself: the closure is **closed** with **block**, and only the
record that contradicts itself is conflicting.
A closure that names its vehicles in `forVehiclesWithCharacteristicsOf` is not checked: lanes that
stay open for other vehicles are expected there. Its closed lanes do not count as evidence for
another closure that names it as its cause either. A lane status that closes only some lanes, or
none, leaves a passage anyway, so a width or a weight agrees with it. The finding changes no record
type: a record with closed lanes stays a full closure.

#### Example: closed, but 3.5 m stay open

From [closure-with-passage-v2.xml](examples/closure-with-passage-v2.xml): a closure record names a
construction works record as its cause.

<!-- example: closure-with-passage-v2.xml -->
```xml
<cause xsi:type="ManagedCause">
  <managedCause targetClass="SituationRecord" id="EX-9-W" version="1"/>
</cause>
```

The cause closes all lanes, has no capacity left, and still gives a residual width and a weight
limit for the whole carriageway:

<!-- example: closure-with-passage-v2.xml -->
```xml
<capacityRemaining>0.0</capacityRemaining>
<numberOfLanesRestricted>1</numberOfLanesRestricted>
<originalNumberOfLanes>1</originalNumberOfLanes>
<residualRoadWidth>3.5</residualRoadWidth>
```

<!-- example: closure-with-passage-v2.xml -->
```xml
<laneStatusCoded>x2x</laneStatusCoded>
<laneRestriction>
  <lane>allLanesCompleteCarriageway</lane>
  <maxVehicleWeight>3.5</maxVehicleWeight>
</laneRestriction>
```

Vehicles up to 3.5 t and 3.5 m wide would fit through a road that is closed. The viewer flags
`DQ-RW-003`, classifies both records as **conflicting** and recommends **manual review**, instead of
the plain **closed** with **block** that the closed lanes alone would give. The second situation in
the file, `EX-10`, closes the same lanes without the width and the weight: it is **closed**.

### What a finding means

A finding never claims the road is passable. It recommends a manual review and not blocking the road in
routing on this record alone. Each finding lists its evidence (the XML path and raw value of each
record involved) and its assumptions, for example that the lane status follows the alphabet of the
German roadworks profile. A flagged contradiction calls for review; it proves no error.
