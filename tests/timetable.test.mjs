import { test } from "node:test";
import assert from "node:assert/strict";
import { serviceDateFor, buildTimetable } from "../scripts/lib/timetable.mjs";

// STCP style: no calendar, everything in calendar_dates
const stcp = {
  prefix: "", mode: "bus",
  calendar: [],
  calendarDates: [
    { service_id: "UTIL", date: "20261120", exception_type: "1" },   // Fri
    { service_id: "SAB", date: "20261114", exception_type: "1" },    // Sat
    { service_id: "SAB2", date: "20261121", exception_type: "1" },   // Sat (latest)
    { service_id: "DOM", date: "20261122", exception_type: "1" },    // Sun
  ],
  trips: [
    { trip_id: "t2", route_id: "205", service_id: "UTIL", trip_headsign: "Castelo", direction_id: "0", shape_id: "205_0|0" },
    { trip_id: "t1", route_id: "205", service_id: "UTIL", trip_headsign: "Castelo", direction_id: "0", shape_id: "205_0|0" },
    { trip_id: "late", route_id: "1M", service_id: "UTIL", trip_headsign: "Aliados", direction_id: "1", shape_id: "1M_1|0" },
    { trip_id: "sat", route_id: "205", service_id: "SAB2", trip_headsign: "Castelo", direction_id: "0", shape_id: "205_0|0" },
  ],
  stopTimes: [
    { trip_id: "t1", stop_id: "A", stop_sequence: "1", arrival_time: "07:00:00", departure_time: "07:00:00" },
    { trip_id: "t1", stop_id: "B", stop_sequence: "2", arrival_time: "07:02:13", departure_time: "07:02:13" },
    { trip_id: "t1", stop_id: "C", stop_sequence: "3", arrival_time: "07:05:00", departure_time: "07:05:00" },
    { trip_id: "t2", stop_id: "C", stop_sequence: "3", arrival_time: "06:05:00", departure_time: "06:05:00" },
    { trip_id: "t2", stop_id: "A", stop_sequence: "1", arrival_time: "06:00:00", departure_time: "06:00:00" },
    { trip_id: "t2", stop_id: "B", stop_sequence: "2", arrival_time: "06:03:00", departure_time: "06:03:00" },
    { trip_id: "late", stop_id: "C", stop_sequence: "1", arrival_time: "25:10:00", departure_time: "25:10:00" },
    { trip_id: "late", stop_id: "A", stop_sequence: "2", arrival_time: "25:20:00", departure_time: "25:20:00" },
    { trip_id: "sat", stop_id: "A", stop_sequence: "1", arrival_time: "09:00:00", departure_time: "09:00:00" },
    { trip_id: "sat", stop_id: "C", stop_sequence: "2", arrival_time: "09:04:00", departure_time: "09:04:00" },
  ],
};

// Metro style: calendar ranges + a removal
const metro = {
  prefix: "M", mode: "metro",
  calendar: [
    { service_id: "DU", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "0", sunday: "0", start_date: "20260907", end_date: "20261025" },
  ],
  calendarDates: [{ service_id: "DU", date: "20261023", exception_type: "2" }], // Fri 23 Oct removed
  trips: [{ trip_id: "DU0", route_id: "D", service_id: "DU", trip_headsign: "Santo Ovídio", direction_id: "0", shape_id: "DG" }],
  stopTimes: [
    { trip_id: "DU0", stop_id: "5697", stop_sequence: "0", arrival_time: "6:01:00", departure_time: "6:01:00" },
    { trip_id: "DU0", stop_id: "5698", stop_sequence: "1", arrival_time: "6:03:00", departure_time: "6:03:00" },
  ],
};

test("serviceDateFor picks the latest date of that day type", () => {
  assert.equal(serviceDateFor(stcp, "saturday").date, "20261121");
  assert.deepEqual([...serviceDateFor(stcp, "saturday").services], ["SAB2"]);
  assert.equal(serviceDateFor(stcp, "weekday").date, "20261120");
  assert.equal(serviceDateFor(stcp, "sunday").date, "20261122");
});

test("serviceDateFor respects calendar ranges and removals", () => {
  const r = serviceDateFor(metro, "weekday");
  assert.equal(r.date, "20261022"); // 23rd removed, 24-25 is a weekend
  assert.deepEqual([...r.services], ["DU"]);
  assert.equal(serviceDateFor(metro, "sunday"), null);
});

test("buildTimetable keeps exact seconds as start + deltas, sorted by departure", () => {
  const tt = buildTimetable([{ feed: stcp, services: new Set(["UTIL"]) }]);
  const p = tt.patterns.find((x) => x.r === "205");
  assert.deepEqual(p.s.map((i) => tt.stops[i]), ["A", "B", "C"]);
  assert.deepEqual(p.t, [[21600, 180, 120], [25200, 133, 167]]);
  assert.equal(p.h, "Castelo");
  assert.equal(p.d, 0);
  assert.equal(p.p, "205_0|0");
  assert.ok(!tt.patterns.some((x) => x.t.some((row) => row[0] === 32400)), "saturday trip excluded");
});

test("buildTimetable handles times past midnight", () => {
  const tt = buildTimetable([{ feed: stcp, services: new Set(["UTIL"]) }]);
  const p = tt.patterns.find((x) => x.r === "1M");
  assert.deepEqual(p.t, [[90600, 600]]);
});

test("buildTimetable prefixes metro stops and routes", () => {
  const tt = buildTimetable([
    { feed: stcp, services: new Set(["UTIL"]) },
    { feed: metro, services: new Set(["DU"]) },
  ]);
  const p = tt.patterns.find((x) => x.r === "MD");
  assert.deepEqual(p.s.map((i) => tt.stops[i]), ["M5697", "M5698"]);
  assert.equal(p.p, "MDG");
  assert.deepEqual(p.t, [[21660, 120]]);
});
