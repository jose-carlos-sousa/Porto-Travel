// Builds compact static data for the app from the official STCP and Metro do Porto
// GTFS feeds published on Porto's open data portal (dadosabertos.cm-porto.pt), and
// CP's national train GTFS (publico.cp.pt), cut down to the Porto area (scripts/lib/cp.mjs).
//
//   npm run gtfs                                -> download the newest feeds and build
//   npm run gtfs -- stcp.zip metro.zip cp.zip   -> build from local zips
//
// Output (public/data/):
//   routes.json   — lines with colors (bus + metro), feed validity in meta
//   stops.json    — every stop/station served, with the lines that serve it
//   patterns.json — one entry per GTFS shape: encoded polyline, cumulative
//                   distances, ordered stops with distance and mean
//                   scheduled offset (seconds from first stop)
//   tt-weekday.json, tt-saturday.json, tt-sunday.json — exact timetables per
//                   day type (see scripts/lib/timetable.mjs), for the trip planner
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { basename } from "node:path";
import { gzipSync } from "node:zlib";
import { unzipSync, strFromU8 } from "fflate";
import { loadZip, rows, encodePolyline, simplify } from "./lib/gtfs.mjs";
import { serviceDateFor, buildTimetable, toSec } from "./lib/timetable.mjs";
import { CP_GTFS, prepareCpFeed } from "./lib/cp.mjs";
import { buildMetrobusFiles } from "./lib/metrobus.mjs";
import { buildDtsFiles } from "./lib/dts.mjs";

const OUT = "public/data";
const DAY_TYPES = ["weekday", "saturday", "sunday"];
const FEEDS = [
  { key: "stcp", dataset: "horarios-paragens-e-rotas-stcp", prefix: "", mode: "bus", sortBase: 0 },
  // Metro do Porto's own file (the portal's "Fonte - Mais Recente" link); the portal's uploaded copies can be broken zips
  { key: "metro", url: "https://www.metrodoporto.pt/metrodoporto/uploads/document/file/794/google_transit.zip", prefix: "M", mode: "metro", sortBase: 1000 },
  // CP publishes a year ahead: use the coming days' timetable, not the last one in the feed
  { key: "cp", url: CP_GTFS, prefix: "C", mode: "train", sortBase: 2000, prepare: prepareCpFeed, trainNumbers: true, fromToday: true },
  // feeds we build ourselves (files: () => { "routes.txt": text, … }); approx = times are estimates
  { key: "metrobus", files: buildMetrobusFiles, prefix: "X", mode: "bus", sortBase: 1500, approx: true },
  // DTS (Douro, Tâmega e Sousa) from scripts/data/dts.json (npm run dts); their line numbers overlap STCP's
  { key: "dts", files: () => buildDtsFiles(JSON.parse(readFileSync("scripts/data/dts.json", "utf8"))), optional: "scripts/data/dts.json",
    prefix: "D", mode: "bus", sortBase: 3000, op: "DTS", sharedShorts: true },
];

const R = 6371000, rad = (d) => (d * Math.PI) / 180;
const haversine = (a, b) => {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

// Distance along a polyline (with cumulative dists) of its point closest to p.
function alongShape(pts, dists, p) {
  const k = Math.cos(rad(p[0]));
  let best = { off: Infinity, along: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * 111320 * k, ay = pts[i][0] * 110540;
    const bx = pts[i + 1][1] * 111320 * k, by = pts[i + 1][0] * 110540;
    const px = p[1] * 111320 * k, py = p[0] * 110540;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const off = Math.hypot(ax + t * dx - px, ay + t * dy - py);
    if (off < best.off) best = { off, along: dists[i] + t * (dists[i + 1] - dists[i]) };
  }
  return best.along;
}

const fmt8 = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const fmtDate = (s) => (s ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null);

function readFeed(cfg, bytes) {
  const files = bytes ? unzipSync(bytes) : cfg.files();
  const txt = (name) => (!files[name] ? "" : typeof files[name] === "string" ? files[name] : strFromU8(files[name]));
  const list = (name) => (files[name] ? [...rows(txt(name))] : []);
  return {
    ...cfg,
    feedInfo: list("feed_info.txt")[0] || {},
    routesRaw: list("routes.txt"),
    stopsRaw: list("stops.txt"),
    trips: list("trips.txt"),
    shapesRaw: list("shapes.txt"),
    calendar: list("calendar.txt"),
    calendarDates: list("calendar_dates.txt"),
    stopTimesText: txt("stop_times.txt"),
  };
}

// Static network (routes/stops/patterns) for one feed, IDs prefixed.
function staticFromFeed(f) {
  const P = f.prefix;
  const routes = {};
  for (const r of f.routesRaw) {
    routes[P + r.route_id] = {
      id: P + r.route_id,
      short: r.route_short_name || r.route_id,
      long: (r.route_long_name || "").trim(),
      color: "#" + (r.route_color || "1565C0"),
      text: "#" + (r.route_text_color || "FFFFFF"),
      sort: f.sortBase + Number(r.route_sort_order || f.routesRaw.indexOf(r) + 1),
      mode: f.mode,
      ...(f.approx ? { approx: true } : {}),
      ...(f.op ? { op: f.op } : {}),
    };
  }

  const allStops = {};
  for (const s of f.stopsRaw) {
    if (!s.stop_id || s.stop_id === ".") continue;
    allStops[P + s.stop_id] = {
      id: P + s.stop_id, code: s.stop_code || "", name: s.stop_name,
      lat: Number(s.stop_lat), lon: Number(s.stop_lon), zone: s.zone_id, mode: f.mode,
    };
  }

  const tripInfo = new Map(), tripRoute = new Map();
  const shapeMeta = {};
  const headsByRoute = {};
  for (const t of f.trips) {
    tripInfo.set(t.trip_id, t.shape_id);
    tripRoute.set(t.trip_id, P + t.route_id);
    const m = (shapeMeta[t.shape_id] ||= { route: P + t.route_id, dir: Number(t.direction_id), heads: {} });
    m.heads[t.trip_headsign] = (m.heads[t.trip_headsign] || 0) + 1;
    (headsByRoute[P + t.route_id] ||= new Set()).add(t.trip_headsign);
  }
  // Metro has no useful long names (" - "): build one from the headsigns
  for (const r of Object.values(routes)) {
    if (r.long.replace(/[\s-]/g, "") === "" && headsByRoute[r.id]) r.long = [...headsByRoute[r.id]].join(" – ");
  }

  const shapePts = {};
  for (const p of f.shapesRaw) {
    (shapePts[p.shape_id] ||= []).push([Number(p.shape_pt_sequence), Number(p.shape_pt_lat), Number(p.shape_pt_lon),
      p.shape_dist_traveled === "" || p.shape_dist_traveled == null ? NaN : Number(p.shape_dist_traveled)]);
  }
  for (const pts of Object.values(shapePts)) {
    pts.sort((x, y) => x[0] - y[0]);
    if (pts.some((p) => !Number.isFinite(p[3]))) { // compute missing distances
      let d = 0;
      pts.forEach((p, i) => { if (i) d += haversine([pts[i - 1][1], pts[i - 1][2]], [p[1], p[2]]); p[3] = d; });
    }
  }

  // stop_times: per shape, canonical stop list + mean offset per position
  console.log(`  [${f.key}] reading stop_times…`);
  const agg = {};
  let curTrip = null, cur = [];
  const flush = () => {
    if (!curTrip || !cur.length) return;
    const shape = tripInfo.get(curTrip);
    if (!shape) return;
    cur.sort((a, b) => a.seq - b.seq);
    const t0 = cur[0].t;
    let a = agg[shape];
    if (!a) a = agg[shape] = { stops: cur.map((c) => ({ id: P + c.stop, dist: c.dist })), sum: new Array(cur.length).fill(0), n: 0 };
    if (cur.length !== a.stops.length || cur.some((c, i) => P + c.stop !== a.stops[i].id)) return;
    cur.forEach((c, i) => (a.sum[i] += c.t - t0));
    a.n++;
  };
  const stopTimes = [];
  const stopRoutes = {}; // every route that stops here (incl. ones sharing another route's shape, e.g. Metro Bx)
  for (const st of rows(f.stopTimesText)) {
    stopTimes.push(st);
    if (tripRoute.has(st.trip_id)) (stopRoutes[P + st.stop_id] ||= new Set()).add(tripRoute.get(st.trip_id));
    if (st.trip_id !== curTrip) { flush(); curTrip = st.trip_id; cur = []; }
    cur.push({ stop: st.stop_id, seq: Number(st.stop_sequence), t: toSec(st.arrival_time || st.departure_time),
      dist: st.shape_dist_traveled === "" || st.shape_dist_traveled == null ? NaN : Number(st.shape_dist_traveled) });
  }
  flush();

  const patterns = [];
  for (const [shapeId, a] of Object.entries(agg)) {
    const meta = shapeMeta[shapeId];
    const pts = shapePts[shapeId] || [];
    if (!meta || pts.length < 2 || !a.n) continue;
    const latlon = pts.map((p) => [p[1], p[2]]), dists = pts.map((p) => p[3]);
    for (const s of a.stops) { // metro stop_times carry no distances: project the station onto the shape
      if (!Number.isFinite(s.dist) && allStops[s.id]) s.dist = alongShape(latlon, dists, [allStops[s.id].lat, allStops[s.id].lon]);
    }
    const idx = simplify(latlon, 4);
    const head = Object.entries(meta.heads).sort((x, y) => y[1] - x[1])[0][0];
    patterns.push({
      id: P + shapeId, r: meta.route, d: meta.dir, h: head, n: a.n, mode: f.mode,
      poly: encodePolyline(idx.map((i) => latlon[i])),
      dist: idx.map((i) => Math.round(dists[i])),
      stops: a.stops.map((s, i) => [s.id, Math.round(s.dist || 0), Math.round(a.sum[i] / a.n)]).filter(([id]) => allStops[id]),
    });
  }

  const stops = Object.values(allStops).filter((s) => stopRoutes[s.id]).map((s) => ({
    ...s, lat: +s.lat.toFixed(6), lon: +s.lon.toFixed(6),
    routes: [...stopRoutes[s.id]].sort((x, y) => (routes[x]?.sort ?? 9999) - (routes[y]?.sort ?? 9999)),
  }));
  const routeList = Object.values(routes).filter((r) => headsByRoute[r.id]);

  // validity: feed_info, or the calendar span
  let start = f.feedInfo.feed_start_date, end = f.feedInfo.feed_end_date;
  if (!start || !end) {
    const dates = [...f.calendar.flatMap((c) => [c.start_date, c.end_date]), ...f.calendarDates.map((c) => c.date)].sort();
    start = dates[0]; end = dates[dates.length - 1];
  }
  return { routes: routeList, stops, patterns, stopTimes, validity: { start: fmtDate(start), end: fmtDate(end) } };
}

// ---------- main ----------
const locals = process.argv.slice(2);
const built = [];
const meta = { builtAt: new Date().toISOString(), feeds: {} };
for (const [i, cfg] of FEEDS.entries()) {
  if (cfg.optional && !existsSync(cfg.optional)) { console.warn(`  [${cfg.key}] skipped: no ${cfg.optional}`); continue; }
  const { bytes, source } = cfg.files ? { bytes: null, source: `${cfg.key} (built)` } : await loadZip(cfg.dataset, locals[i], cfg.url);
  let feed = readFeed(cfg, bytes);
  if (cfg.prepare) feed = cfg.prepare(feed);
  const s = staticFromFeed(feed);
  feed.stopTimes = s.stopTimes;
  built.push({ feed, ...s });
  meta.feeds[cfg.key] = { source: basename(source), ...s.validity, version: feed.feedInfo.feed_version || null };
  console.log(`  [${cfg.key}] ${s.routes.length} routes, ${s.stops.length} stops, ${s.patterns.length} patterns, valid ${s.validity.start} → ${s.validity.end}`);
}

// short names must stay unique across operators (live buses are looked up by short name)
const shorts = new Map();
for (const r of built.filter((b) => !b.feed.sharedShorts).flatMap((b) => b.routes)) {
  if (shorts.has(r.short)) throw new Error(`Route short name "${r.short}" used by ${shorts.get(r.short)} and ${r.id}`);
  shorts.set(r.short, r.id);
}

mkdirSync(OUT, { recursive: true });
const routeList = built.flatMap((b) => b.routes).sort((a, b) => a.sort - b.sort);
writeFileSync(`${OUT}/routes.json`, JSON.stringify({ meta, routes: routeList }));
writeFileSync(`${OUT}/stops.json`, JSON.stringify(built.flatMap((b) => b.stops)));
writeFileSync(`${OUT}/patterns.json`, JSON.stringify(built.flatMap((b) => b.patterns)));

meta.timetables = {};
for (const dayType of DAY_TYPES) {
  const parts = [], dates = {};
  for (const b of built) {
    const pick = serviceDateFor(b.feed, dayType, b.feed.fromToday ? { from: fmt8(new Date()) } : {});
    if (!pick) { console.warn(`  [${b.feed.key}] no ${dayType} service in feed`); continue; }
    parts.push({ feed: b.feed, services: pick.services });
    dates[b.feed.key] = fmtDate(pick.date);
  }
  const tt = { dayType, dates, ...buildTimetable(parts) };
  const body = JSON.stringify(tt);
  writeFileSync(`${OUT}/tt-${dayType}.json`, body);
  meta.timetables[dayType] = dates;
  const trips = tt.patterns.reduce((n, p) => n + p.t.length, 0);
  console.log(`tt-${dayType}.json: ${trips} trips, ${(body.length / 1024).toFixed(0)} KB (gzip ${(gzipSync(body).length / 1024).toFixed(0)} KB), dates ${JSON.stringify(dates)}`);
}
// rewrite routes.json now that the timetable dates are known
writeFileSync(`${OUT}/routes.json`, JSON.stringify({ meta, routes: routeList }));
console.log(`Done: ${routeList.length} routes, ${built.reduce((n, b) => n + b.stops.length, 0)} stops`);
