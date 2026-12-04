// The Trip screen's planning session, without a browser: fake ctx, fake fetch, fake clock.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTrip } from "../public/trip.js";

globalThis.location = { hash: "#/trip" };
const LAT = 41.15, LON0 = -8.65, STEP = 0.012; // stops ~1 km apart
const stops = Array.from({ length: 4 }, (_, i) => ({ id: `S${i}`, name: `S${i}`, code: `S${i}`, mode: "bus", lat: LAT, lon: LON0 + i * STEP, routes: ["R1"] }));
const H = (h, m = 0) => h * 3600 + m * 60;
const tt = { stops: ["S0", "S1", "S2", "S3"], patterns: [{ r: "R1", h: "to S3", d: 0, p: null, mode: "bus", s: [0, 1, 2, 3],
  t: Array.from({ length: 19 }, (_, i) => [H(7) + i * 600, 120, 120, 120]) }] };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let clock, fetchCalls, renders, planCalls, ctx;
const memStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) }; };
function make({ me = null, fetchFails = false } = {}) {
  clock = new Date(2026, 11, 3, 7, 44, 0); // Thursday 07:44
  fetchCalls = 0; renders = 0; planCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    if (fetchFails) throw new Error("offline");
    return { ok: true, json: async () => structuredClone(tt) };
  };
  ctx = {
    state: { stops, stopById: new Map(stops.map((s) => [s.id, s])), me, meta: null, routeList: [], patternById: new Map() },
    store: memStore(), API: "", esc, badge: (id) => esc(id), routeOf: () => null, rid: (x) => x, routeColor: () => "#000",
    routeLabel: (x) => x, fmtDist: (m) => `${m} m`, LIVE: "", PIN_SVG: "", norm: (s) => String(s).toLowerCase(), STALE_SEC: 180,
    geocode: async () => [], arrivalsFor: () => [], locate: () => {}, render: () => { renders++; },
    now: () => new Date(clock),
  };
  return createTrip(ctx, { onPlan: () => { planCalls++; } });
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const params = (q) => new URLSearchParams(q);
const Q = { from: `ll:${LAT},${LON0},Start`, to: `ll:${LAT},${LON0 + 3 * STEP},End`, when: "now" };

test("leave now: plans once, later renders keep the same options", async () => {
  const trip = make();
  assert.equal(trip.resultFor(Q).status, "loading");
  await settle();
  const r1 = trip.resultFor(Q);
  assert.equal(r1.status, "done");
  const keys1 = r1.suggestions.map((s) => `${s.option.key}@${s.option.depart}`);
  clock = new Date(clock.getTime() + 15000);
  const r2 = trip.resultFor(Q);
  clock = new Date(clock.getTime() + 15000);
  const r3 = trip.resultFor(Q);
  assert.equal(planCalls, 1, "re-planned on refresh");
  assert.deepEqual(r3.suggestions.map((s) => `${s.option.key}@${s.option.depart}`), keys1);
  assert.equal(r2.status, "done");
});

test("leave now: re-plans once the first option has left", async () => {
  const trip = make();
  trip.resultFor(Q); await settle();
  const first = trip.resultFor(Q).suggestions[0].option;
  clock = new Date(new Date(2026, 11, 3).getTime() + (first.depart + 120) * 1000);
  const r = trip.resultFor(Q);
  assert.equal(planCalls, 2);
  assert.ok(r.suggestions[0].option.depart > first.depart);
});

test("trip details stay on the opened option, and say so when it has left", async () => {
  const trip = make();
  trip.resultFor(Q); await settle();
  const opened = trip.resultFor(Q).suggestions[0].option;
  const p = params({ ...Q, k: `${opened.key}@${opened.depart}` });
  assert.ok(trip.views.tripDetail("0", p).includes("timeline"));
  clock = new Date(new Date(2026, 11, 3).getTime() + (opened.depart + 120) * 1000);
  const html = trip.views.tripDetail("0", p);
  assert.ok(html.includes("has already left"), html.slice(0, 200));
});

test("timetable load failure: shows an error and does not loop", async () => {
  const trip = make({ fetchFails: true });
  assert.equal(trip.resultFor(Q).status, "loading");
  await settle();
  assert.equal(renders, 1);
  const r = trip.resultFor(Q);
  assert.equal(r.status, "error");
  await settle();
  trip.resultFor(Q); await settle();
  assert.equal(fetchCalls, 1, "fetched again right away");
});

test("rough GPS fix inside Porto: asks before planning from it", async () => {
  const trip = make({ me: { lat: LAT, lon: LON0, accuracy: 3000, manual: false } });
  const r = trip.resultFor({ ...Q, from: "me" });
  assert.equal(r.status, "rough-location");
  await settle();
  assert.equal(planCalls, 0);
});

test("picker escapes the kind of picker taken from the URL", () => {
  const trip = make();
  const html = trip.views.tripPick('x"><b>bad</b>', params({}));
  assert.ok(!html.includes("<b>bad"), "unescaped");
  assert.ok(html.includes("Where to?"), "falls back to the destination picker");
});

test("map tooltips escape place labels from the URL", async () => {
  const trip = make();
  const evil = { ...Q, to: `ll:${LAT},${LON0 + 3 * STEP},<img src=x onerror=alert(1)>` };
  trip.resultFor(evil); await settle();
  const tips = [];
  const layerObj = () => ({ bindTooltip(t) { tips.push(String(t)); return this; } });
  const L = { svg: () => ({}), polyline: layerObj, circleMarker: layerObj };
  trip.drawOnMap(L, { addLayer() {} }, "0", params(evil));
  assert.ok(tips.length && tips.every((t) => !t.includes("<img")), tips.join(" | "));
});
