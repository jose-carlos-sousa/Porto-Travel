import { test } from "node:test";
import assert from "node:assert/strict";
import { buildNetwork, plan, planArriveBy, pickSuggestions, departuresAt } from "../public/js/planner.js";

// Stops on an east-west line at lat 41.15, ~1 km apart (0.012° lon ≈ 1006 m) so riding beats walking
const LAT = 41.15, LON0 = -8.65, STEP = 0.012;
const at = (i, dLat = 0) => ({ lat: LAT + dLat, lon: LON0 + i * STEP });
const stop = (id, i, dLat = 0) => ({ id, name: id, mode: "bus", ...at(i, dLat) });
const H = (h, m = 0) => h * 3600 + m * 60;

// S0..S9 on the line; X3 is 250 m north of S3 (0.00225° lat ≈ 250 m); FAR is 5 km away
const stops = [
  ...Array.from({ length: 10 }, (_, i) => stop(`S${i}`, i)),
  stop("X3", 3, 0.00225),
  stop("X9", 9, 0.00225),
  // F0..F4: 1.5 km apart on another line, far from everything else
  ...Array.from({ length: 5 }, (_, i) => ({ id: `F${i}`, name: `F${i}`, mode: "bus", lat: 41.2, lon: -8.65 + i * 0.018 })),
];

// pattern helper: stops (ids), trips as [dep0, Δ…] rows
const pat = (r, ids, t, extra = {}) => ({ r, h: `to ${ids.at(-1)}`, d: 0, p: `${r}_0`, mode: "bus", ids, t, ...extra });
function tt(patterns) {
  const ids = [...new Set(patterns.flatMap((p) => p.ids))];
  return {
    stops: ids,
    patterns: patterns.map(({ ids: s, ...p }) => ({ ...p, s: s.map((x) => ids.indexOf(x)) })),
  };
}
const net = (patterns, offset = 0) => buildNetwork(stops, [{ tt: tt(patterns), offset }]);
const rides = (o) => o.legs.filter((l) => l.type === "ride");

test("direct ride: boards the first trip it can reach", () => {
  const n = net([pat("R1", ["S0", "S1", "S2", "S3"], [[H(7, 50), 120, 120, 120], [H(8), 120, 120, 120]])]);
  // origin 100 m west of S0 → walking 100 m takes ~94 s, so the 07:50 run is missed when leaving at 07:49:30
  const [o] = plan(n, { from: { lat: LAT, lon: LON0 - 0.0012 }, to: at(3), depart: H(7, 49) + 30 });
  assert.equal(rides(o).length, 1);
  assert.equal(rides(o)[0].start, H(8));
  assert.equal(rides(o)[0].board, "S0");
  assert.equal(rides(o)[0].alight, "S3");
  assert.equal(o.arrive, H(8) + 360);
  assert.equal(o.rides, 1);
});

test("one change at the same stop waits at least 60 s", () => {
  const n = net([
    pat("R1", ["S0", "S1", "S2", "S3"], [[H(8), 120, 120, 120]]),            // arrives S3 08:06
    pat("R2", ["S3", "S4", "S5", "S6"], [[H(8, 6) + 30, 120, 120, 120],       // 08:06:30 — too tight
                                          [H(8, 10), 120, 120, 120]]),          // 08:10
  ]);
  const [o] = plan(n, { from: at(0), to: at(6), depart: H(7, 59) });
  assert.deepEqual(rides(o).map((r) => r.route), ["R1", "R2"]);
  assert.equal(rides(o)[1].start, H(8, 10));
  assert.equal(o.arrive, H(8, 16));
});

test("walking change between nearby stops honours 120 s + walk time", () => {
  const n = net([
    pat("R1", ["S0", "S1", "S2", "S3"], [[H(8), 120, 120, 120]]),            // at S3 08:06
    pat("R2", ["X3", "S9"], [[H(8, 8), 600], [H(8, 15), 600]]),                // X3 is 250 m away: 08:06 + 120 + ~234 s > 08:08
  ]);
  const [o] = plan(n, { from: at(0), to: at(9), depart: H(7, 59) });
  assert.deepEqual(o.legs.map((l) => l.type), ["ride", "walk", "ride"]);
  assert.equal(o.legs[1].from.stopId, "S3");
  assert.equal(o.legs[1].to.stopId, "X3");
  assert.equal(rides(o)[1].start, H(8, 15));
});

test("never more than 3 rides", () => {
  const F = (i) => ({ lat: 41.2, lon: -8.65 + i * 0.018 });
  const hops = [["F0", "F1"], ["F1", "F2"], ["F2", "F3"], ["F3", "F4"]];
  const n = net(hops.map((ids, i) => pat(`L${i}`, ids, [[H(8) + i * 600, 300]])));
  assert.deepEqual(plan(n, { from: F(0), to: F(4), depart: H(7, 59) }), [], "F4 needs 4 rides");
  const [o] = plan(n, { from: F(0), to: F(3), depart: H(7, 59) });
  assert.equal(o.rides, 3);
});

test("crosses midnight: yesterday's 24:20 run is found at 00:10", () => {
  const n = buildNetwork(stops, [{ tt: tt([pat("1M", ["S0", "S1", "S2", "S3"], [[H(24, 20), 120, 120, 120]])]), offset: -86400 }]);
  const [o] = plan(n, { from: at(0), to: at(3), depart: H(0, 10) });
  assert.equal(rides(o)[0].start, H(0, 20));
  assert.equal(o.arrive, H(0, 26));
});

test("pure walk when there is no service and it's close", () => {
  const n = net([]);
  const res = plan(n, { from: at(0), to: { lat: LAT, lon: LON0 + 0.0096 }, depart: H(8) }); // ~805 m
  assert.equal(res.length, 1);
  assert.equal(res[0].rides, 0);
  assert.equal(res[0].legs.length, 1);
  assert.ok(Math.abs(res[0].walkMeters - 805) < 10);
});

test("no access stops and too far to walk → no options", () => {
  const n = net([pat("R1", ["S0", "S1"], [[H(8), 120]])]);
  assert.deepEqual(plan(n, { from: { lat: 41.2, lon: -8.65 }, to: at(1), depart: H(7) }), []);
});

test("excludeTrips skips that trip", () => {
  const n = net([pat("R1", ["S0", "S1", "S2", "S3"], [[H(8), 120, 120, 120], [H(8, 15), 120, 120, 120]])]);
  const [first] = plan(n, { from: at(0), to: at(3), depart: H(7, 59) });
  const [o] = plan(n, { from: at(0), to: at(3), depart: H(7, 59), excludeTrips: new Set([rides(first)[0].tripId]) });
  assert.equal(rides(o)[0].start, H(8, 15));
});

test("arrive by: latest departure that still arrives on time", () => {
  const n = net([pat("R1", ["S0", "S1", "S2", "S3"], [[H(8), 120, 120, 120], [H(8, 20), 120, 120, 120], [H(8, 40), 120, 120, 120]])]);
  const res = planArriveBy(n, { from: at(0), to: at(3), arriveBy: H(8, 30) });
  assert.ok(res.length >= 1);
  assert.equal(rides(res[0])[0].start, H(8, 20));
  assert.ok(res.every((o) => o.arrive <= H(8, 30)));
});

test("pickSuggestions: fastest, fewest changes, least walking; dedupes and drops slow ones", () => {
  const o = (key, arrive, rides, walkMeters) => ({ key, arrive, rides, walkMeters, depart: H(8), legs: [] });
  const fast = o("a", H(8, 30), 2, 600);
  const direct = o("b", H(8, 40), 1, 500);
  const lessWalk = o("c", H(8, 45), 2, 100);
  const slow = o("d", H(9, 30), 0, 50);
  const dup = o("a", H(8, 35), 2, 600);
  const s = pickSuggestions([slow, lessWalk, fast, dup, direct]);
  assert.deepEqual(s.map((x) => [x.label, x.option.key]), [["Fastest", "a"], ["Fewest changes", "b"], ["Least walking", "c"]]);
});

test("pickSuggestions: one option that is best at everything gets one card", () => {
  const only = { key: "a", arrive: H(8, 30), rides: 1, walkMeters: 100, depart: H(8), legs: [] };
  assert.deepEqual(pickSuggestions([only]).map((x) => x.label), ["Fastest"]);
});

test("departuresAt: next departures at a stop, soonest first, not where the trip ends", () => {
  const n = net([
    pat("R1", ["S0", "S1", "S2"], [[H(8), 120, 120], [H(8, 30), 120, 120]]),
    pat("R2", ["S2", "S1"], [[H(8, 5), 120]]),            // ends at S1: not a departure there
    pat("R3", ["S1", "S5"], [[H(7, 50), 300], [H(8, 10), 300]]),
  ]);
  const d = departuresAt(n, "S1", H(8), 3);
  assert.deepEqual(d.map((x) => [x.route, x.time]), [["R1", H(8, 2)], ["R3", H(8, 10)], ["R1", H(8, 32)]]);
  assert.equal(d[0].head, "to S2");
  assert.deepEqual(departuresAt(n, "NOPE", H(8)), []);
});

test("pickSuggestions: walking that is nearly as fast is offered too", () => {
  const ride = { key: "R1@S0>S1", arrive: H(8, 10), rides: 1, walkMeters: 200, depart: H(8), legs: [] };
  const walk = { key: "walk", arrive: H(8, 15), rides: 0, walkMeters: 1100, depart: H(8), legs: [] };
  assert.deepEqual(pickSuggestions([ride, walk]).map((x) => x.label), ["Fastest", "Walk"]);
  const slowWalk = { ...walk, arrive: H(8, 30) };
  assert.deepEqual(pickSuggestions([ride, slowWalk]).map((x) => x.label), ["Fastest"]);
  const fastWalk = { ...walk, arrive: H(8, 5) };
  assert.equal(pickSuggestions([ride, fastWalk])[0].option.key, "walk");
});
