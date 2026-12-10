// The assistant's lookup tools on a small synthetic network (same as tests/trip.test.mjs):
// stops S0–S3 ~1 km apart on line R1, every 10 min from 07:00, 2 min between stops.
// Fake clock: Thursday 2026-12-03 07:44.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrip } from "../public/trip.js";
import { createAgentTools } from "../public/js/agent-tools.js";
import { encodePlace } from "../public/js/places.js";

globalThis.location = { hash: "#/ask" };
const LAT = 41.15, LON0 = -8.65, STEP = 0.012;
const stops = Array.from({ length: 4 }, (_, i) => ({ id: `S${i}`, name: `Stop ${"ABCD"[i]}`, code: `S${i}`, mode: "bus", lat: LAT, lon: LON0 + i * STEP, routes: ["R1"] }));
stops.push({ id: "M1", name: "Trindade", code: "M1", mode: "metro", lat: LAT + 0.0005, lon: LON0 + 0.0005, routes: ["D"] });
stops.push({ id: "T1", name: "TRINDADE", code: "T1", mode: "bus", lat: LAT + 0.0007, lon: LON0 + 0.0006, routes: ["R1"] });
const H = (h, m = 0) => h * 3600 + m * 60;
const tt = { stops: ["S0", "S1", "S2", "S3"], patterns: [{ r: "R1", h: "to Stop D", d: 0, p: null, mode: "bus", s: [0, 1, 2, 3],
  t: Array.from({ length: 19 }, (_, i) => [H(7) + i * 600, 120, 120, 120]) }] };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const route = { id: "R1", short: "R1", long: "STOP A - STOP D", mode: "bus", color: "#f00" };
const pattern = { id: "R1_0", r: "R1", d: 0, h: "to Stop D", n: 19, mode: "bus", stops: [["S0", 0, 0], ["S1", 1000, 120], ["S2", 2000, 240], ["S3", 3000, 360]] };
const memStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) }; };

function make({ me = null, live = [], meta = null, buses = [], geo = [], routeExtra = {}, more = [] } = {}) {
  const route1 = { ...route, ...routeExtra };
  const clock = new Date(2026, 11, 3, 7, 44, 0);
  globalThis.fetch = async () => ({ ok: true, json: async () => structuredClone(tt) });
  const state = {
    stops, stopById: new Map(stops.map((s) => [s.id, s])), me, meta,
    routes: new Map([["R1", route1], ...more.map((r) => [r.id, r])]), routeByShort: new Map([...more.map((r) => [r.short, r]), ["R1", route1]]),
    routeList: [...more, route1],
    patternsByRoute: new Map([["R1", [pattern]]]), patternById: new Map([["R1_0", pattern]]), buses,
  };
  const routeOf = (id) => state.routes.get(String(id)) || state.routeByShort.get(String(id));
  const ctx = {
    state, store: memStore(), API: "", esc, badge: (id) => esc(id), routeOf, rid: (id) => routeOf(id)?.id ?? String(id), routeColor: () => "#000",
    routeLabel: (id) => routeOf(id)?.short || id, fmtDist: (m) => `${m} m`, LIVE: "", PIN_SVG: "", norm, STALE_SEC: 180,
    geocode: async (q) => geo.filter((g) => norm(g.name).includes(norm(q))), arrivalsFor: (stopId) => live.filter((a) => a.stopId === stopId),
    locate: () => {}, render: () => {}, now: () => new Date(clock),
  };
  const trip = createTrip(ctx);
  const tools = createAgentTools({ ...ctx, trip });
  return { tools, trip, state };
}

test("search_places: finds a stop by name with its id, lines and link", async () => {
  const { tools } = make();
  const r = await tools.search_places({ query: "stop b" });
  const hit = r.results.find((x) => x.id === "S1");
  assert.ok(hit, JSON.stringify(r));
  assert.equal(hit.kind, "stop");
  assert.equal(hit.link, "#/stop/S1");
  assert.deepEqual(hit.lines, ["R1"]);
});

test("search_places: Metro stations, saved places and addresses", async () => {
  const { tools, trip } = make({ geo: [{ name: "Trindade Shopping", sub: "Porto", lat: 41.152, lon: -8.609 }] });
  trip.places.save({ name: "Home", icon: "home", place: { kind: "stop", stopId: "S2", label: "Stop C", lat: LAT, lon: LON0 + 2 * STEP } });
  const r = await tools.search_places({ query: "trindade" });
  assert.equal(r.results[0].kind, "station");
  assert.equal(r.results[0].id, "M1");
  assert.ok(r.results.some((x) => x.kind === "address" && x.name === "Trindade Shopping" && x.ref.startsWith("ll:")));
  const h = await tools.search_places({ query: "home" });
  assert.equal(h.results[0].kind, "saved");
  assert.equal(h.results[0].name, "Home");
  assert.equal(h.results[0].ref, "Home");
});

test("search_places: nothing found says so", async () => {
  const { tools } = make();
  const r = await tools.search_places({ query: "Hogwarts" });
  assert.deepEqual(r.results, []);
  assert.equal(r.error, "not_found");
});

test("plan_trip: stop to stop gives legs with lines, stops, times and links", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3" });
  assert.equal(r.error, undefined, JSON.stringify(r));
  assert.ok(r.options.length >= 1);
  const o = r.options[0];
  const ride = o.legs.find((l) => l.type === "ride");
  assert.deepEqual({ mode: ride.mode, line: ride.line, board: ride.board, alight: ride.alight, depart: ride.depart, arrive: ride.arrive },
    { mode: "bus", line: "R1", board: "Stop A", alight: "Stop D", depart: "07:50", arrive: "07:56" });
  assert.equal(o.depart, "07:50");
  assert.equal(o.arrive, "07:56");
  assert.equal(o.minutes, 6);
  assert.ok(r.link.startsWith("#/trip?"), r.link);
  assert.ok(o.link.startsWith("#/trip/0?") && o.link.includes("k="), o.link);
  assert.equal(r.from, "Stop A");
  assert.ok(["timetable", "timetable+live"].includes(r.source));
});

test("plan_trip: by names, through search", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "Stop A", to: "stop d" });
  assert.equal(r.options[0].arrive, "07:56");
});

test("plan_trip: 'me' without a known location asks for a place", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "me", to: "S3" });
  assert.equal(r.error, "location_unknown");
  assert.ok(r.hint);
  assert.equal(r.options, undefined);
});

test("plan_trip: 'me' with a rough GPS fix doesn't plan from it", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0, accuracy: 5000, manual: false } });
  const r = await tools.plan_trip({ from: "me", to: "S3" });
  assert.equal(r.error, "location_uncertain");
});

test("plan_trip: 'me' with a good fix plans from there", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0, accuracy: 20, manual: false } });
  const r = await tools.plan_trip({ from: "me", to: "S3" });
  assert.equal(r.from, "My location");
  assert.ok(r.options.length >= 1);
});

test("plan_trip: arrive by 08:30 gives arrivals by 08:30", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3", when: { type: "arrive_by", time: "08:30" } });
  assert.ok(r.options.length >= 1);
  assert.ok(r.options.every((o) => o.arrive <= "08:30"), JSON.stringify(r.options.map((o) => o.arrive)));
  assert.ok(r.link.includes("when=arr%3A2026-12-03T08%3A30"), r.link);
});

test("plan_trip: depart at a time that has passed today means tomorrow", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3", when: { type: "depart_at", time: "06:00" } });
  assert.equal(r.when, "depart 2026-12-04 06:00");
});

test("plan_trip: bad time or unknown place are reported", async () => {
  const { tools } = make();
  assert.equal((await tools.plan_trip({ from: "S0", to: "S3", when: { type: "depart_at", time: "25:99" } })).error, "bad_time");
  const r = await tools.plan_trip({ from: "S0", to: "Hogwarts" });
  assert.equal(r.error, "place_not_found");
  assert.equal(r.place, "Hogwarts");
});

test("plan_trip: same place says you're already there", async () => {
  const { tools } = make();
  assert.equal((await tools.plan_trip({ from: "S1", to: "Stop B" })).error, "same_place");
});

test("next_departures: timetable departures in order", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "S1" });
  assert.equal(r.source, "timetable");
  assert.equal(r.stop, "Stop B");
  assert.equal(r.link, "#/stop/S1");
  const times = r.scheduled.map((d) => d.time);
  assert.equal(times[0], "07:52");
  assert.deepEqual(times, [...times].sort());
  assert.equal(r.scheduled[0].line, "R1");
  assert.equal(r.scheduled[0].headsign, "to Stop D");
  assert.deepEqual(r.live, []);
});

test("next_departures: live buses are listed and flagged", async () => {
  const bus = { id: "3001", route: "R1" };
  const { tools } = make({ live: [{ stopId: "S1", bus, eta: 300, age: 20, pattern: { h: "to Stop D", d: 0 }, stopsAway: 2 }] });
  const r = await tools.next_departures({ stop: "S1" });
  assert.equal(r.source, "timetable+live");
  assert.deepEqual(r.live[0], { line: "R1", headsign: "to Stop D", inMinutes: 5, time: "07:49", stopsAway: 2, live: true });
});

test("next_departures: a line filter and a later time", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "S1", line: "R1", time: "09:00" });
  assert.equal(r.scheduled[0].time, "09:02");
  const none = await tools.next_departures({ stop: "S1", line: "999" });
  assert.equal(none.scheduled.length, 0);
});

test("next_departures: unknown stop", async () => {
  const { tools } = make();
  assert.equal((await tools.next_departures({ stop: "Hogwarts" })).error, "stop_not_found");
});

test("line_info: directions with ordered stop names and live buses", async () => {
  const { tools } = make({ buses: [{ id: "1", route: "R1", ts: new Date(2026, 11, 3, 7, 43, 50).toISOString() }] });
  const r = await tools.line_info({ line: "r1" });
  assert.equal(r.line, "R1");
  assert.equal(r.name, "STOP A - STOP D");
  assert.equal(r.mode, "bus");
  assert.deepEqual(r.directions[0].stops, ["Stop A", "Stop B", "Stop C", "Stop D"]);
  assert.equal(r.directions[0].headsign, "to Stop D");
  assert.equal(r.liveBuses, 1);
  assert.equal(r.link, "#/line/R1");
  assert.equal((await tools.line_info({ line: "999" })).error, "line_not_found");
});

test("nearby_stops: nearest first with meters, or location_unknown", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0 + 0.0001, accuracy: 10, manual: false } });
  const r = await tools.nearby_stops({});
  assert.equal(r.stops[0].id, "S0");
  assert.ok(r.stops[0].meters < 20);
  assert.ok(r.stops.every((s, i, a) => !i || a[i - 1].meters <= s.meters));
  const metro = await tools.nearby_stops({ mode: "metro" });
  assert.deepEqual(metro.stops.map((s) => s.id), ["M1"]);
  const { tools: t2 } = make();
  assert.equal((await t2.nearby_stops({})).error, "location_unknown");
  assert.equal((await t2.nearby_stops({ place: "Stop C" })).stops[0].id, "S2");
});

test("user_context: time, day type, location and saved places; no coordinates", async () => {
  const { tools, trip } = make({ me: { lat: LAT, lon: LON0, accuracy: 30, manual: false } });
  trip.places.save({ name: "Work", icon: "work", place: { kind: "stop", stopId: "S3", label: "Stop D", lat: LAT, lon: LON0 + 3 * STEP } });
  const r = await tools.user_context({});
  assert.equal(r.time, "07:44");
  assert.equal(r.date, "2026-12-03");
  assert.equal(r.dayType, "weekday");
  assert.equal(r.location.known, true);
  assert.equal(r.location.nearestStop, "Stop A");
  assert.ok(!JSON.stringify(r).includes(String(LON0)), "coordinates shared");
  assert.deepEqual(r.savedPlaces, ["Work"]);
  assert.equal(r.timetableNote, undefined);
  const { tools: t2 } = make();
  assert.deepEqual((await t2.user_context({})).location, { known: false });
});

test("timetableNote appears when the feeds have ended", async () => {
  const meta = { feeds: { stcp: { end: "2026-11-26" }, metro: { end: "2026-12-31" } } };
  const { tools } = make({ meta });
  const r = await tools.user_context({});
  assert.match(r.timetableNote, /2026-11-26/);
  assert.match((await tools.next_departures({ stop: "S1" })).timetableNote, /2026-11-26/);
  assert.match((await tools.plan_trip({ from: "S0", to: "S3" })).timetableNote, /2026-11-26/);
});

test("results stay under the size limit", async () => {
  const many = Array.from({ length: 400 }, (_, i) => ({ id: `X${i}`, name: `Stop A street ${i}`, code: `X${i}`, mode: "bus", lat: LAT, lon: LON0, routes: ["R1"] }));
  const { tools, state } = make();
  state.stops = [...state.stops, ...many];
  for (const s of many) state.stopById.set(s.id, s);
  const r = await tools.search_places({ query: "stop a" });
  assert.ok(JSON.stringify(r).length <= 8000);
  assert.ok(r.results.length <= 10);
});

test("next_departures: a bus stop and a Metro station with the same name are looked up together; a line picks its stop", async () => {
  const { tools } = make();
  const all = await tools.next_departures({ stop: "Trindade" });
  assert.deepEqual([...all.stopIds].sort(), ["M1", "T1"]);
  const bus = await tools.next_departures({ stop: "Trindade", line: "R1" });
  assert.deepEqual(bus.stopIds, ["T1"]);
  assert.equal(bus.kind, "stop");
});

test("plan_trip: the last walk says it goes to the destination", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: `ll:${LAT},${LON0 + 3 * STEP + 0.004},Beach` });
  const last = r.options[0].legs.at(-1);
  assert.equal(last.type, "walk");
  assert.equal(last.to, "Beach");
});

test("next_departures: a stop where lines only end says so", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "S3" });
  assert.deepEqual(r.scheduled, []);
  assert.equal(r.terminus, true);
  assert.match(r.note, /last stop/i);
});

test("next_departures: an id also brings in same-name stops nearby, the asked one first", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "T1" });
  assert.deepEqual(r.stopIds, ["T1", "M1"]);
});

// ---------- final review fixes ----------
test("plan_trip: a departure time that passed less than an hour ago plans from now, and says so", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3", when: { type: "depart_at", time: "07:00" } });
  assert.equal(r.when, "leave now");
  assert.match(r.note, /07:00.*passed/);
  assert.ok(r.options.every((o) => o.depart >= "07:44"), JSON.stringify(r.options.map((o) => o.depart)));
});

test("plan_trip: an arrive-by time that has passed means tomorrow", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3", when: { type: "arrive_by", time: "07:30" } });
  assert.equal(r.when, "arrive by 2026-12-04 07:30");
});

test("plan_trip: an explicit date in the past is refused", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3", when: { type: "depart_at", time: "09:00", date: "2026-12-01" } });
  assert.equal(r.error, "time_passed");
});

test("next_departures: a time long passed today means tomorrow; date and day type are given", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "S1", time: "06:00" });
  assert.equal(r.date, "2026-12-04");
  assert.equal(r.dayType, "weekday");
  assert.equal(r.scheduled[0].time, "07:02");
  const sat = await tools.next_departures({ stop: "S1", time: "09:00", date: "2026-12-05" });
  assert.equal(sat.dayType, "saturday");
  assert.equal((await tools.next_departures({ stop: "S1", date: "tomorrow" })).error, "bad_time");
  const nowR = await tools.next_departures({ stop: "S1" });
  assert.equal(nowR.date, "2026-12-03");
});

test("user_context: a rough location gives no nearest stop, and asks for a place", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0, accuracy: 4000, manual: false } });
  const r = await tools.user_context({});
  assert.equal(r.location.approximate, true);
  assert.equal(r.location.nearestStop, undefined);
  assert.match(r.location.hint, /ask/i);
});

test("'me' in other words is never looked up as an address", async () => {
  let geocoded = 0;
  const { tools } = make({ geo: [{ name: "my current location bar", lat: 41.2, lon: -8.6 }, { name: "user's location", lat: 41.2, lon: -8.6 }, { name: "perto de mim", lat: 41.2, lon: -8.6 }] });
  for (const phrase of ["my current location", "near me", "user's location", "the user's current location", "perto de mim", "a minha localização", "Current position"]) {
    const r = await tools.plan_trip({ from: phrase, to: "S3" });
    assert.equal(r.error, "location_unknown", `${phrase}: ${JSON.stringify(r).slice(0, 120)}`);
  }
  assert.equal(geocoded, 0);
});

test("plan_trip: compares with walking and says when riding is clearly faster", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3" });
  assert.ok(r.walking.minutes >= 40, JSON.stringify(r.walking));
  const best = r.options[0];
  assert.equal(best.waitMinutes, 6); // next run at 07:50, clock 07:44
  assert.equal(best.arriveInMinutes, 12);
  assert.match(r.advice, /clearly faster/);
});

test("plan_trip: a short hop recommends walking, not the bus", async () => {
  const { tools } = make();
  const near = encodePlace({ kind: "ll", lat: LAT, lon: LON0 + 0.006, label: "Café" }); // ~500 m east of Stop A
  const r = await tools.plan_trip({ from: "S0", to: near });
  assert.ok(r.walking.minutes <= 10, JSON.stringify(r.walking));
  assert.match(r.advice, /recommend walking/i);
  assert.ok(r.options.some((o) => o.walkOnly), "walking is one of the options");
});

test("next_departures: says how far the stop is from the user", async () => {
  const { tools } = make({ me: { lat: LAT, lon: LON0 + 0.003, accuracy: 10, manual: false } });
  const r = await tools.next_departures({ stop: "S0" });
  assert.equal(r.walkMinutesFromUser, 4);
});

test("plan_trip: each ride lists the runs before and after it, with exact times", async () => {
  const { tools } = make();
  const r = await tools.plan_trip({ from: "S0", to: "S3" });
  const ride = r.options[0].legs.find((l) => l.type === "ride");
  assert.equal(ride.depart, "07:50");
  assert.deepEqual(ride.otherRunsOfThisRide, [
    { earlier: true, depart: "07:40", arrive: "07:46" },
    { depart: "08:00", arrive: "08:06" },
    { depart: "08:10", arrive: "08:16" },
  ]);
});

test("next_departures: last: true gives the last departure tonight per line", async () => {
  const { tools } = make();
  const r = await tools.next_departures({ stop: "S0", last: true });
  assert.deepEqual(r.lastDepartures, [{ line: "R1", headsign: "to Stop D", time: "10:00", fromStop: "Stop A" }]);
  assert.equal((await tools.next_departures({ stop: "S0" })).lastDepartures, undefined);
});

test("next_departures: to keeps only lines that go there", async () => {
  const { tools } = make();
  const there = await tools.next_departures({ stop: "S0", to: "S3" });
  assert.ok(there.scheduled.length > 0);
  assert.equal(there.to, "Stop D");
  const back = await tools.next_departures({ stop: "S2", to: "S0" }); // R1 only runs S0 → S3
  assert.equal(back.scheduled.length, 0);
  assert.match(back.toNote, /plan_trip/);
});

test("DTS and Metrobus rides say so: network, approximate times, no live count", async () => {
  const dts = make({ routeExtra: { op: "DTS" } });
  const d = await dts.tools.next_departures({ stop: "S1" });
  assert.equal(d.scheduled[0].network, "DTS");
  const plan = await dts.tools.plan_trip({ from: "stop:S0", to: "stop:S3" });
  const ride = plan.options[0].legs.find((l) => l.type === "ride");
  assert.equal(ride.network, "DTS");
  const li = await dts.tools.line_info({ line: "R1" });
  assert.equal(li.network, "DTS");
  assert.equal(li.liveBuses, null);
  assert.match(li.note, /timetable only/i);

  const mb = make({ routeExtra: { approx: true } });
  const m = await mb.tools.next_departures({ stop: "S1" });
  assert.equal(m.scheduled[0].approximate, true);
  assert.match((await mb.tools.line_info({ line: "R1" })).note, /approximate/i);
});

test("line_info: mentions another network's line with the same number", async () => {
  const other = { id: "DX1", short: "R1", long: "Felgueiras - Vizela", mode: "bus", op: "DTS", color: "#a00" };
  const { tools } = make({ more: [other] });
  const li = await tools.line_info({ line: "R1" });
  assert.equal(li.name, "STOP A - STOP D");
  assert.deepEqual(li.sameNumberElsewhere, [{ network: "DTS", name: "Felgueiras - Vizela", link: "#/line/DX1" }]);
});
