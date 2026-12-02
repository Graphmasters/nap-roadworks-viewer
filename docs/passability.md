# Passability and contradictions

From the checks, the lane status and the links between records, the viewer derives one
classification and one routing action per record. The reasons are listed, so the classification can
be checked rather than believed.

## Classes and routing actions

| Class | Meaning | Routing action |
|---|---|---|
| **passable** | All driving lanes open, or only stopping/parking restrictions (a stopping ban is not a driving ban) | do not block |
| **restricted** | Some lanes closed, or a partial closure | do not block |
| **restricted** | A full closure that the record limits to some vehicles ([details](#closures-for-some-vehicles)) | block for vehicles |
| **closed** | A full closure, confirmed or not contradicted by the lane status, or every lane of one direction closed | block (manual review if the closure is only inferred from the lane status) |
| **conditional** | Closed or restricted, but only at certain times ([details](#continuous-or-scheduled)) | manual review / do not block |
| **conflicting** | The closure contradicts its own or its cause's lane status (see below) | manual review |
| **unknown** | No closure claim and no lane status, or unknown lane codes | do not block |

*Block for vehicles* means: block the road for the vehicles the record names, keep it open for all
others. The record's vehicle scope comes with it (`vehicleScope` in the [library](development.md#library)).

The Passability filter in the record list selects records by class. The **Record** tab lists the
reasons for the selected record.

## Continuous or scheduled

A closure or restriction that is in force only at certain times is **conditional**: the viewer
cannot tell from the file alone whether it applies at a given moment. The routing action is then
**manual review** for a closure and **do not block** for a restriction of some lanes. A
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

## Closures for some vehicles

A record can close a road for some vehicles only, for example for lorries over 12 t on a weak
bridge. The viewer treats a closure (`roadClosed`, `carriagewayClosures`) as limited to vehicles
when the record has:

- a non-empty `forVehiclesWithCharacteristicsOf`: vehicle type, load type, or weight, height,
  length, width or axle characteristics; or
- a weight limit for the whole carriageway, in the German roadworks profiles: a `laneRestriction`
  with the lane `allLanesCompleteCarriageway` and a `maxVehicleWeight`. With several such entries,
  the smallest weight counts.

A selector with content that the viewer does not read, for example DATEX II v3 `emissions`, still
limits the closure. A selector whose only content is in extensions counts as wholly unread. In both
cases `vehicleScope.uninterpreted` is true, the selector's summary line ends with "criteria not
interpreted" (for example "lorry; criteria not interpreted", or only "criteria not interpreted"),
and the inspector shows the row "Vehicle criteria: not interpreted".

The weight limit for the whole carriageway limits only a closure. On a record without a closure,
the inspector shows the weight, but the record is not limited to vehicles. A selector limits any
record. In the library, `vehicleScope.limited` follows these rules; `limitedToVehicles(event)` tells
whether a closure is limited to vehicles.

Such a closure is **restricted** with the routing action **block for vehicles**. If it is also
[scheduled](#continuous-or-scheduled), it is **conditional** with **manual review**. In both cases
the vehicle scope is attached to the result. The record type stays *full closure*, because that is
what the publisher reports.

The vehicle scope itself changes none of the [RTTI checks](rtti.md). But such a closure gets no
`DQ-RW-001` or `DQ-RW-002` (see below), and both findings feed the terminology and correctness
ceilings of the RTTI indicators. Without them, those ceilings can be higher.

These do not limit a closure, but the inspector shows them:

- a weight limit for a single lane (`laneRestriction` with `lane1`, `lane2`, …);
- `residualHeight`, the largest height that can pass;
- `vehicleCharacteristics`: the vehicles involved in an incident, not the vehicles a measure applies to.

A `laneRestriction` with neither a weight nor a width carries no vehicle information and is ignored.

The lane status is not compared with a closure for some vehicles: the lanes can stay open for all
other vehicles. Such a closure gets no `DQ-RW-001` or `DQ-RW-002`.

### Example: closed for vehicles over 12 t

From [vehicle-restricted-closure-v2.xml](examples/vehicle-restricted-closure-v2.xml): a record reports
`roadClosed`.

<!-- example: vehicle-restricted-closure-v2.xml -->
```xml
<complianceOption>mandatory</complianceOption>
<roadOrCarriagewayOrLaneManagementType>roadClosed</roadOrCarriagewayOrLaneManagementType>
```

Its lane status keeps all lanes open in both directions, and a weight limit applies to the whole
carriageway:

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

The viewer reads this as "closed for vehicles over the weight limit": **restricted**, **block for
vehicles**, and no contradiction. The profile schema documents no such combination. The reading
comes from published feeds that pair the two with a text such as "closed for vehicles over 12 t",
as the comment in this example does. The weight is shown as published: the profile's unit is tonnes,
but some feeds publish kilograms, as here (`12000.0` for 12 t). See [Limitations](limitations.md#vehicles-and-validity).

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

## Contradictions

Some records contradict themselves or each other. The viewer flags two patterns.

### DQ-RW-001: closure that contradicts its cause

A record claims a full closure (`roadClosed`, `carriagewayClosures`), but the record it names as its
cause (`managedCause`) only describes a stopping or parking prohibition: extended lane codes such as
`H` or `P` (see [Lanes](matching-lanes.md#lanes)), no closed lane. The steps:

1. Resolve the `managedCause` links inside the situation. Missing (`REF-001`) and cyclic (`REF-002`)
   references are reported separately.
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
   is then judged on the lane evidence that is left: with none, it is **closed** with **block**, or
   **conditional** with **manual review** when it is [scheduled](#continuous-or-scheduled); open
   lanes of another cause that overlaps can still raise `DQ-RW-002`. The finding lists only the
   stopping-ban causes that overlap with the closure.
4. If other records in the situation report a closure for the *same section* (their drawn lines
   overlap within 30 m) at an overlapping time, say so: the case needs review rather than correction.
   A straight line through OpenLR points cuts corners, so this test is less reliable for it. A
   [closure for some vehicles](#closures-for-some-vehicles) does not count as such a record.

A closure that is limited to some vehicles gets no `DQ-RW-001`.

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

A record reports a full closure, but its own or its cause's lane status keeps lanes open: either all
lanes, or some lanes in both directions. The finding's message says which:

- "Full closure reported, but the linked lane status keeps all lanes open."
- "Full closure reported, but the linked lane status keeps lanes in both directions open."

A lane status that closes every lane of one direction is read as a one-direction closure instead,
and not flagged. A [closure for some vehicles](#closures-for-some-vehicles) is not flagged either.
Before version 2.0, a closure whose lane status kept all lanes open got no finding.

Open lanes of a cause record count only if its validity can overlap with the closure. The viewer
compares the overall windows and the explicit `validPeriod` entries, as in step 3 of `DQ-RW-001`.
Open, partly open and stopping-ban lanes of a cause whose times do not overlap are ignored, for
`DQ-RW-002` as for `DQ-RW-001`; if the overlap cannot be decided (recurring times, special days,
exception periods, a missing time), they still count. The closure's own lane status always counts.
A closure left without lane evidence this way is **closed** with **block**, or **conditional** with
**manual review** when it is scheduled.

When the lane status of a closure cannot be interpreted (unknown codes), the reasons say so. They no
longer say that no lane status is available.

### What a finding means

A finding never claims the road is passable. It recommends a manual review and not blocking the road in
routing on this record alone. Each finding lists its evidence (the XML path and raw value of each
record involved) and its assumptions, for example that the lane status follows the alphabet of the
German roadworks profile. A flagged contradiction calls for review; it proves no error.
