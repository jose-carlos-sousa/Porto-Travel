// Fetches the DTS (Linhas Douro, Tâmega e Sousa) bus timetables from the API
// behind linhasdourotamegaesousa.pt into scripts/data/dts.json, which
// scripts/build-gtfs.mjs turns into the app's data (see scripts/lib/dts.mjs).
// One timetable per route, direction and day type (a Wednesday, Saturday and
// Sunday of a regular week), plus one request per trip for routes that list
// their trips one at a time. ~4 requests at a time; a few thousand in all.
//
//   npm run dts                    then  npm run gtfs
//   npm run dts -- --date=2027-01-13   (the Wednesday to sample)
import { writeFileSync, mkdirSync } from "node:fs";
import { DTS_ROUTES, DTS_STOPS, DTS_TIMETABLE, DAY_KEYS, cleanStopId, isGrid, tripsFromTimetable } from "./lib/dts.mjs";

const OUT = "scripts/data/dts.json";
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const UA = { "User-Agent": "porto-travel/1.0 (timetable build, a few requests at a time)" };

let requests = 0, failures = 0;
async function get(url) {
  for (let attempt = 0; ; attempt++) {
    requests++;
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (r.status >= 500) throw new Error(`HTTP ${r.status}`);
      return await r.json(); // 4xx "Time table unavailable" = no service that day
    } catch (e) {
      if (attempt === 2) { failures++; return null; }
      await new Promise((ok) => setTimeout(ok, 1500 * (attempt + 1)));
    }
  }
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}
const iso = (d) => d.toISOString().slice(0, 10);

const [routesRaw, stopsRaw, feedInfo] = await Promise.all([get(DTS_ROUTES), get(DTS_STOPS), get(DTS_ROUTES.replace("/routes", "/feed_info"))]);
if (!Array.isArray(routesRaw) || !Array.isArray(stopsRaw)) throw new Error("DTS: routes or stops unavailable");
const fi = (Array.isArray(feedInfo) ? feedInfo : [])[0] || {};
const routes = routesRaw.filter((r) => r.mode === "BUS").map((r) => ({
  code: String(r.id).split(":").pop(), short: String(r.shortName || ""), long: String(r.longName || ""), color: String(r.color || "").replace("#", ""), agency: r.agencyName || "",
}));
const stops = {};
for (const s of stopsRaw) if (s.stop_id && Number.isFinite(s.lat) && Number.isFinite(s.lon)) stops[cleanStopId(s.stop_id)] = [String(s.stop_name || "").trim(), +s.lat.toFixed(6), +s.lon.toFixed(6)];

// a regular week: the first Wednesday at least 3 days ahead outside the Christmas
// school break (Dec 15 – Jan 6: many DTS lines run only in term time), and its Saturday and Sunday
const schoolBreak = (d) => (d.getUTCMonth() === 11 && d.getUTCDate() >= 15) || (d.getUTCMonth() === 0 && d.getUTCDate() <= 6);
let wed = arg("date") ? new Date(`${arg("date")}T00:00:00Z`) : new Date(Date.now() + 3 * 86400000);
while (!arg("date") && (wed.getUTCDay() !== 3 || schoolBreak(wed))) wed = new Date(wed.getTime() + 86400000);
const days = { [DAY_KEYS.weekday]: iso(wed), [DAY_KEYS.saturday]: iso(new Date(wed.getTime() + 3 * 86400000)), [DAY_KEYS.sunday]: iso(new Date(wed.getTime() + 4 * 86400000)) };
console.log(`DTS: ${routes.length} bus routes, ${Object.keys(stops).length} stops, days ${JSON.stringify(days)}`);

const trips = new Map(); // id -> { id, route, dir, days: Set, stops, times }
const add = (t, route, dir, day) => {
  const have = trips.get(t.id);
  if (have) { have.days.add(day); return; }
  trips.set(t.id, { ...t, route, dir, days: new Set([day]) });
};
const jobs = routes.flatMap((r) => [0, 1].flatMap((dir) => Object.entries(days).map(([day, date]) => ({ r, dir, day, date }))));
let done = 0;
await pool(jobs, 4, async ({ r, dir, day, date }) => {
  const q = `${DTS_TIMETABLE}?route_id=${encodeURIComponent(r.code)}&direction=${dir}&date=${date}`;
  const b = await get(q);
  if (isGrid(b)) for (const t of tripsFromTimetable(b)) add(t, r.code, dir, day);
  else if (Array.isArray(b?.available_trips)) {
    for (const { trip_id } of b.available_trips) {
      if (trips.has(trip_id)) { trips.get(trip_id).days.add(day); continue; }
      const one = await get(`${q}&trip_id=${encodeURIComponent(trip_id)}`);
      for (const t of tripsFromTimetable(one)) if (t.id === trip_id) add(t, r.code, dir, day);
    }
  }
  if (++done % 100 === 0) console.log(`  ${done}/${jobs.length} timetables, ${trips.size} trips, ${requests} requests`);
});

if (failures > requests * 0.05) throw new Error(`DTS: ${failures}/${requests} requests failed, keeping the old ${OUT}`);
const order = "WSU";
const norm = {
  meta: { fetched: iso(new Date()), start: String(fi.feed_start_date || "20261201"), end: String(fi.feed_end_date || "20271231"), version: String(fi.feed_version || ""), days },
  routes: routes.filter((r) => [...trips.values()].some((t) => t.route === r.code)),
  stops,
  trips: [...trips.values()].map((t) => ({ id: t.id, route: t.route, dir: t.dir, days: [...order].filter((k) => t.days.has(k)).join(""), stops: t.stops, times: t.times })),
};
// keep only stops some trip uses
const used = new Set(norm.trips.flatMap((t) => t.stops));
norm.stops = Object.fromEntries(Object.entries(stops).filter(([id]) => used.has(id)));
mkdirSync("scripts/data", { recursive: true });
writeFileSync(OUT, JSON.stringify(norm));
console.log(`${OUT}: ${norm.routes.length} routes, ${norm.trips.length} trips, ${Object.keys(norm.stops).length} stops (${requests} requests, ${failures} failed)`);
