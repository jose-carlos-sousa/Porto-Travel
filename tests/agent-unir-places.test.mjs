// Unir stops and place search in the assistant's tools, on the small synthetic
// network of tests/agent-tools.test.mjs plus two Unir stops.
// Fake clock: Thursday 2026-12-03 07:44.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrip } from "../public/trip.js";
import { createAgentTools } from "../public/js/agent-tools.js";
import { addUnirToState, buildUnirStops, upcoming, createUnirClient, isUnirId } from "../public/js/unir.js";
import { cardsFrom, departureSummary } from "../public/js/cards.js";

globalThis.location = { hash: "#/ask" };
const LAT = 41.15, LON0 = -8.65, STEP = 0.012;
const stops = Array.from({ length: 4 }, (_, i) => ({ id: `S${i}`, name: `Stop ${"ABCD"[i]}`, code: `S${i}`, mode: "bus", lat: LAT, lon: LON0 + i * STEP, routes: ["R1"] }));
const H = (h, m = 0) => h * 3600 + m * 60;
const tt = { stops: ["S0", "S1", "S2", "S3"], patterns: [{ r: "R1", h: "to Stop D", d: 0, p: null, mode: "bus", s: [0, 1, 2, 3],
  t: Array.from({ length: 19 }, (_, i) => [H(7) + i * 600, 120, 120, 120]) }] };
const unirData = { stops: [
  ["mai:6", "Macau", LAT + 0.001, LON0 + 0.001, "MAI1", "6001 6016"],
  ["mai:7", "Stop A", LAT + 0.0004, LON0, "MAI1", "6001"],
] };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const route = { id: "R1", short: "R1", long: "STOP A - STOP D", mode: "bus", color: "#f00" };
const pattern = { id: "R1_0", r: "R1", d: 0, h: "to Stop D", n: 19, mode: "bus", stops: [["S0", 0, 0], ["S1", 1000, 120], ["S2", 2000, 240], ["S3", 3000, 360]] };
const memStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) }; };

function make({ me = null, unirDeps = {}, unirFails = false, places = null } = {}) {
  const clock = new Date(2026, 11, 3, 7, 44, 0);
  globalThis.fetch = async () => ({ ok: true, json: async () => structuredClone(tt) });
  const state = {
    stops, stopById: new Map(stops.map((s) => [s.id, s])), me, meta: null, unirStops: [],
    routes: new Map([["R1", route]]), routeByShort: new Map([["R1", route]]), routeList: [route],
    patternsByRoute: new Map([["R1", [pattern]]]), patternById: new Map([["R1_0", pattern]]), buses: [],
  };
  addUnirToState(state, unirData);
  const routeOf = (id) => state.routes.get(String(id)) || state.routeByShort.get(String(id));
  const asked = [];
  const unir = { departures: async (code, date) => { asked.push([code, date]); if (unirFails) throw new Error("down"); return { date, deps: unirDeps[code] || [] }; } };
  const ctx = {
    state, store: memStore(), API: "", esc, badge: (id) => esc(id), routeOf, rid: (id) => routeOf(id)?.id ?? String(id), routeColor: () => "#000",
    routeLabel: (id) => routeOf(id)?.short || id, fmtDist: (m) => `${m} m`, LIVE: "", PIN_SVG: "", norm, STALE_SEC: 180,
    geocode: async () => [], arrivalsFor: () => [], locate: () => {}, render: () => {}, now: () => new Date(clock),
  };
  const trip = createTrip(ctx);
  const tools = createAgentTools({ ...ctx, trip, unir, ...(places ? { places } : {}) });
  return { tools, trip, state, asked };
}

// ---------- public/js/unir.js ----------
test("buildUnirStops / addUnirToState: ids, lines as routes, kept out of routeList", () => {
  const { stops: list, lines } = buildUnirStops(unirData);
  assert.equal(list[0].id, "U:mai:6");
  assert.deepEqual(list[0].routes, ["U6001", "U6016"]);
  assert.deepEqual(lines, ["6001", "6016"]);
  const { state } = make();
  assert.equal(state.unirStops.length, 2);
  assert.equal(state.stopById.get("U:mai:6").mode, "unir");
  assert.equal(state.routes.get("U6001").mode, "unir");
  assert.equal(state.routeByShort.get("6001").id, "U6001");
  assert.equal(state.routeList.length, 1, "Unir lines aren't listed with STCP/Metro");
  assert.equal(state.stops.length, 4, "Unir stops aren't in the planner's stops");
  assert.ok(isUnirId("U:mai:6") && !isUnirId("S1"));
});

test("upcoming: from a time, optional line", () => {
  const deps = [{ t: 100, line: "1" }, { t: 200, line: "2" }, { t: 300, line: "1" }];
  assert.deepEqual(upcoming(deps, 150).map((d) => d.t), [200, 300]);
  assert.deepEqual(upcoming(deps, 0, 12, "1").map((d) => d.t), [100, 300]);
});

test("createUnirClient: one request per stop and day within the cache time; errors aren't cached", async () => {
  let calls = 0, fail = true, t = 0;
  const fetchFn = async (u) => {
    calls++;
    assert.equal(u, "/api/unir?stop=mai%3A6&date=2026-12-03");
    if (fail) return { ok: false, status: 502, json: async () => ({ error: "Upstream 500" }) };
    return { ok: true, json: async () => ({ deps: [] }) };
  };
  const c = createUnirClient({ fetchFn, now: () => t });
  await assert.rejects(c.departures("mai:6", "2026-12-03"), /Upstream 500/);
  await new Promise((r) => setTimeout(r, 0));
  fail = false;
  await c.departures("mai:6", "2026-12-03");
  await c.departures("mai:6", "2026-12-03");
  assert.equal(calls, 2);
  t = 700000;
  await c.departures("mai:6", "2026-12-03");
  assert.equal(calls, 3);
});

// ---------- tools ----------
test("search_places and nearby_stops include Unir stops", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0, accuracy: 10, manual: false } });
  const r = await tools.search_places({ query: "macau" });
  assert.equal(r.results[0].kind, "unir_stop");
  assert.equal(r.results[0].id, "U:mai:6");
  assert.deepEqual(r.results[0].lines, ["6001", "6016"]);
  const n = await tools.nearby_stops({ mode: "unir" });
  assert.deepEqual(n.stops.map((s) => s.id), ["U:mai:7", "U:mai:6"]);
  const any = await tools.nearby_stops({});
  assert.ok(any.stops.some((s) => s.kind === "unir_stop") && any.stops.some((s) => s.kind === "stop"));
});

test("next_departures at a Unir stop: timetable from the AMP, from now, with the network named", async () => {
  const { tools, asked } = make({ unirDeps: { "mai:6": [{ t: H(7, 30), line: "6001", head: "Maia" }, { t: H(7, 50), line: "6001", head: "Maia" }, { t: H(8, 5), line: "6016", head: "Porto" }] } });
  const r = await tools.next_departures({ stop: "U:mai:6" });
  assert.deepEqual(asked, [["mai:6", "2026-12-03"]]);
  assert.equal(r.kind, "unir_stop");
  assert.deepEqual(r.scheduled.map((d) => [d.line, d.network, d.headsign, d.time]), [["6001", "Unir", "Maia", "07:50"], ["6016", "Unir", "Porto", "08:05"]]);
  assert.match(r.note, /Unir buses have no live positions/);
  assert.match(r.unirNote, /aren't in the trip planner/);
  const only = await tools.next_departures({ stop: "U:mai:6", line: "6016" });
  assert.deepEqual(only.scheduled.map((d) => d.time), ["08:05"]);
});

test("next_departures: a stop name shared by STCP and Unir lists both; Unir down is said", async () => {
  const { tools } = make({ unirDeps: { "mai:7": [{ t: H(7, 52), line: "6001", head: "Maia" }] } });
  const r = await tools.next_departures({ stop: "Stop A" });
  assert.deepEqual(r.stopIds.sort(), ["S0", "U:mai:7"]);
  assert.deepEqual(r.scheduled.slice(0, 3).map((d) => `${d.line} ${d.time}`), ["R1 07:50", "6001 07:52", "R1 08:00"]);
  const down = await make({ unirFails: true }).tools.next_departures({ stop: "U:mai:6" });
  assert.match(down.note, /didn't answer/);
  assert.deepEqual(down.scheduled, []);
});

test("line_info for a Unir line: its stops, and what isn't known", async () => {
  const { tools } = make();
  const r = await tools.line_info({ line: "6001" });
  assert.equal(r.mode, "unir");
  assert.equal(r.stopCount, 2);
  assert.deepEqual(r.stopsNotInOrder, ["Macau", "Stop A"]);
  assert.match(r.note, /trip planner doesn't include Unir/);
  assert.match(r.link, /^#\/stop\/U%3Amai%3A/);
});

test("plan_trip to a Unir stop plans to its position (it isn't in the planner's network)", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S3", to: "U:mai:7" });
  assert.match(r.link, /to=ll%3A41\.1504%2C-8\.65%2CStop\+A/);
});

test("find_places: around the user, closest first, with trip links and refs", async () => {
  const seen = [];
  const places = async (what, lat, lon) => {
    seen.push([what, lat, lon]);
    return { type: "category", results: [
      { name: "Far", kind: "pharmacy", lat: LAT + 0.01, lon: LON0, address: "Rua B" },
      { name: "Near", kind: "pharmacy", lat: LAT + 0.002, lon: LON0, address: "Rua A 1" },
    ] };
  };
  const { tools } = make({ me: { lat: LAT, lon: LON0, accuracy: 10, manual: false }, places });
  const r = await tools.find_places({ what: "farmácia" });
  assert.deepEqual(seen, [["farmácia", LAT, LON0]]);
  assert.equal(r.near, "My location");
  assert.equal(r.searchedAs, "type of place");
  assert.deepEqual(r.results.map((p) => p.name), ["Near", "Far"]);
  assert.equal(r.results[0].meters, 222);
  assert.equal(r.results[0].walkMinutes, 3);
  assert.ok(r.results[0].ref.startsWith("ll:"));
  assert.match(r.results[0].link, /^#\/trip\?from=me&to=ll%3A/);
  assert.match(r.note, /OpenStreetMap/);
});

test("find_places: no location, nothing found, service down", async () => {
  const none = make({ places: async () => ({ results: [] }) });
  assert.equal((await none.tools.find_places({ what: "pharmacy" })).error, "location_unknown");
  const empty = await make({ me: { lat: LAT, lon: LON0, accuracy: 10 }, places: async () => ({ results: [] }) }).tools.find_places({ what: "zzz" });
  assert.equal(empty.error, "not_found");
  const down = await make({ me: { lat: LAT, lon: LON0, accuracy: 10 }, places: async () => { throw new Error("x"); } }).tools.find_places({ what: "cafe" });
  assert.equal(down.error, "unavailable");
  assert.equal((await make().tools.find_places({ what: "cafe", near: "Stop B" })).error, "unavailable", "no place search wired");
});

// ---------- cards ----------
test("departureSummary: each time says which way (the OUTEIRINHO 804 mix-up)", () => {
  const r = { live: [], scheduled: [
    { line: "804", headsign: "Hosp. S. João", time: "16:08" }, { line: "804", headsign: "S. Pedro da Cova", time: "16:11" },
    { line: "804", headsign: "S. Pedro da Cova", time: "16:22" }, { line: "804", headsign: "Hosp. S. João", time: "16:25" },
    { line: "804", headsign: "Hosp. S. João", time: "16:40" },
  ] };
  assert.equal(departureSummary(r), "804 → Hosp. S. João 16:08, 16:25 · 804 → S. Pedro da Cova 16:11, 16:22");
  const live = { live: [{ line: "204", headsign: "Foz", inMinutes: 3 }], scheduled: [{ line: "204", headsign: "Foz", time: "08:00" }] };
  assert.equal(departureSummary(live), "204 → Foz 3 min (live), 08:00");
});

test("cardsFrom: place and Unir cards", () => {
  const cards = cardsFrom([
    { name: "find_places", result: { results: [{ name: "Farmácia A", address: "Rua X", meters: 1200, walkMinutes: 16, link: "#/trip?from=me&to=ll%3A1" }] } },
    { name: "line_info", result: { mode: "unir", name: "Unir 6001", line: "6001", stopCount: 2, link: "#/stop/U%3Amai%3A6" } },
  ]);
  assert.deepEqual(cards.map((c) => c.sub), ["Rua X · 1.2 km · 16 min walk", "Unir · 2 stops · timetable only"]);
});

test("trip cards say 'My location' in the app's language", async () => {
  const { setLang } = await import("../public/js/i18n.js");
  const res = [{ name: "plan_trip", result: { from: "My location", to: "Aeroporto", options: [{ link: "#/trip/0", depart: "14:38", arrive: "15:28", minutes: 50, legs: [] }] } }];
  setLang("pt", { save: false });
  assert.equal(cardsFrom(res)[0].title, "A minha localização → Aeroporto");
  setLang("en", { save: false });
  assert.equal(cardsFrom(res)[0].title, "My location → Aeroporto");
});

test("addUnirToState: each line's stops in travel order per direction", () => {
  const state = { stopById: new Map(), routes: new Map(), routeByShort: new Map() };
  addUnirToState(state, { ...unirData, lines: { "6001": [
    { dir: "1", head: "Maia", stops: ["mai:7", "mai:6", "gone:1"] },
    { dir: "2", head: "Porto", stops: ["mai:6"] }, // one stop: not a usable order
  ] } });
  const l = state.unirLines.find((x) => x.short === "6001");
  assert.deepEqual(l.dirs.map((d) => [d.dir, d.head, d.stops.map((s) => s.code)]), [["1", "Maia", ["mai:7", "mai:6"]]]);
  assert.deepEqual(state.unirLines.find((x) => x.short === "6016").dirs, []);
});
