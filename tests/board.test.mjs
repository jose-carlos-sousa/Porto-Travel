import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeDepartures, nearBoard, groupByName } from "../public/js/board.js";

const H = (h, m = 0) => h * 3600 + m * 60;

test("mergeDepartures: a live bus replaces its own timetable time, others stay", () => {
  const live = [{ route: "204", head: "Foz", t: H(10, 3), busId: "b1" }];
  const sched = [{ route: "204", head: "Foz", t: H(10, 0) }, { route: "204", head: "Foz", t: H(10, 15) }, { route: "300", head: "Aliados", t: H(10, 2) }];
  const r = mergeDepartures(live, sched);
  assert.deepEqual(r.map((d) => `${d.route} ${d.t / 60 - 600}${d.live ? " live" : ""}`), ["300 2", "204 3 live", "204 15"]);
});

test("nearBoard: one row per line and direction at the closest stop; walkable times only", () => {
  const A = { id: "A", name: "A" }, B = { id: "B", name: "B" };
  const now = H(10);
  const rows = nearBoard([
    { stop: A, meters: 100, walkSec: 120, sched: [{ route: "204", head: "Foz", t: H(10, 1) }, { route: "204", head: "Foz", t: H(10, 12) }] },
    { stop: B, meters: 400, walkSec: 360, sched: [{ route: "204", head: "Foz", t: H(10, 5) }, { route: "500", head: "Matosinhos", t: H(10, 20) }],
      live: [{ route: "300", head: "Aliados", t: H(10, 8), busId: "x" }] },
  ], now);
  assert.deepEqual(rows.map((r) => [r.route, r.stop.id, r.next.map((d) => (d.t - now) / 60)]), [
    ["300", "B", [8]],
    ["204", "A", [12]],
    ["500", "B", [20]],
  ]);
  assert.equal(rows[0].next[0].live, true);
});

test("nearBoard: a line whose only bus leaves before you can walk there is marked missed and goes last", () => {
  const A = { id: "A", name: "A" };
  const rows = nearBoard([{ stop: A, meters: 500, walkSec: 420, sched: [{ route: "1", head: "X", t: H(10, 2) }, { route: "2", head: "Y", t: H(10, 30) }] }], H(10));
  assert.deepEqual(rows.map((r) => [r.route, r.missed]), [["2", false], ["1", true]]);
});

test("groupByName: both sides of a street become one row", () => {
  const s = (id, name, lat, mode = "bus") => ({ id, name, lat, lon: 0, mode });
  const dist = (a, b) => Math.abs(a.lat - b.lat) * 111000;
  const g = groupByName([
    { stop: s("F1", "FEUP", 41.0), meters: 100 }, { stop: s("F2", "FEUP", 41.0005), meters: 120 },
    { stop: s("M", "FEUP", 41.0001, "metro"), meters: 130 }, { stop: s("F3", "FEUP", 41.01), meters: 900 },
  ], undefined, dist);
  assert.deepEqual(g.map((x) => x.stops.map((st) => st.id)), [["F1", "F2"], ["M"], ["F3"]]);
});
