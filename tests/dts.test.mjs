import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rows } from "../scripts/lib/gtfs.mjs";
import { tripsFromTimetable, isGrid, cleanStopId, buildDtsFiles, DAY_KEYS } from "../scripts/lib/dts.mjs";

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/dts/${n}`, import.meta.url), "utf8"));
const grid = fx("grid-M9300.json"), one = fx("trip-IR1001.json");

test("cleanStopId: drops stray characters", () => {
  assert.equal(cleanStopId("flg_6969#"), "flg_6969");
  assert.equal(cleanStopId("viz_133"), "viz_133");
});

test("isGrid: times aligned with trip_ids", () => {
  assert.equal(isGrid(grid), true);
  assert.equal(isGrid({ ...grid, times: { ...grid.times, flg_039: ["07:10"] } }), false);
  assert.equal(isGrid({ available_trips: [] }), false);
});

test("tripsFromTimetable: a whole-route grid -> one trip per trip_id, in stop order", () => {
  const trips = tripsFromTimetable(grid);
  assert.equal(trips.length, 9);
  assert.equal(trips[0].id, "M9300-1-001-A-U-07h10-FelgueirasTermi");
  assert.equal(trips[0].stops[0], "flg_6969");
  assert.equal(trips[0].times[0], "07:10");
  assert.equal(trips[0].stops.length, 35);
  assert.equal(trips[8].times[0], "18:45");
});

test("tripsFromTimetable: a single trip answer", () => {
  const [t] = tripsFromTimetable(one);
  assert.equal(t.id, "IR1001-1-001-AX1-U-07h15-FelgueirasTermi");
  assert.equal(t.times[0], "07:15");
  assert.equal(t.stops.length, t.times.length);
  assert.equal(tripsFromTimetable({ detail: { error: "x" } }).length, 0);
});

const norm = {
  meta: { start: "20261201", end: "20271231" },
  routes: [{ code: "M9300", short: "402", long: "Linha Vermelha", color: "ed2028", agency: "Rota da Razão" }],
  stops: { a: ["Felgueiras", 41.36, -8.19], b: ["Escola", 41.361, -8.191], c: ["Largo", 41.362, -8.192] },
  trips: [
    { id: "t1", route: "M9300", dir: 0, days: "W", head: "Largo", stops: ["a", "b", "c"], times: ["07:10", "07:12", "07:15"] },
    { id: "t2", route: "M9300", dir: 0, days: "WSU", head: "Largo", stops: ["a", "b", "c"], times: ["08:10", "08:12", "08:15"] },
    { id: "t3", route: "M9300", dir: 1, days: "S", head: "Felgueiras", stops: ["c", "x", "a"], times: ["09:00", "09:05", "09:10"] },
  ],
};

test("buildDtsFiles: GTFS text files with services per set of days", () => {
  const f = buildDtsFiles(norm);
  const tab = (n) => [...rows(f[n])];
  const [r] = tab("routes.txt");
  assert.deepEqual([r.route_id, r.route_short_name, r.route_long_name, r.route_color, r.route_type], ["M9300", "402", "Linha Vermelha", "ed2028", "3"]);
  const cal = Object.fromEntries(tab("calendar.txt").map((c) => [c.service_id, c]));
  assert.equal(cal.W.monday + cal.W.saturday + cal.W.sunday, "100");
  assert.equal(cal.WSU.monday + cal.WSU.saturday + cal.WSU.sunday, "111");
  assert.equal(cal.S.monday + cal.S.saturday + cal.S.sunday, "010");
  assert.equal(cal.W.start_date, "20261201");
  const st = tab("stop_times.txt").filter((x) => x.trip_id === "t3");
  assert.deepEqual(st.map((x) => x.stop_id), ["c", "a"], "unknown stops dropped");
  assert.equal(st[0].arrival_time, "09:00:00");
  assert.deepEqual(st.map((x) => x.stop_sequence), ["1", "2"]);
  assert.equal(tab("stops.txt").length, 3);
  assert.ok(tab("shapes.txt").length >= 4);
  assert.deepEqual(DAY_KEYS, { weekday: "W", saturday: "S", sunday: "U" });
});
