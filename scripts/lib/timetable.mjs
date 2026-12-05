// Builds compact per-day-type timetables from parsed GTFS feeds.
// Pure: feeds come in as arrays/iterables of row objects (header -> value).
//
// Output shape (public/data/tt-<dayType>.json):
//   { stops: [stopId…],
//     patterns: [{ r: routeId, h: headsign, d: dir, p: patternsJsonId, mode,
//                  s: [stopIdx…],              // exact stop sequence
//                  t: [[dep0, Δ1, Δ2…], …],    // per trip, sorted by dep0; seconds
//                  n: ["15543", …] }] }        // trains only: the train number of each trip in t
import { dayTypeFor, ptHolidays, isoDate } from "../../public/js/calendar.js";

export const toSec = (t) => {
  const [h, m, s] = String(t).trim().split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
};

const ymd = (s) => new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
const fmt = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const WD = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** Services active on each date the feed covers: Map<"YYYYMMDD", Set<service_id>>. */
export function activeServices(feed) {
  const byDate = new Map();
  const add = (date, sid) => (byDate.get(date) || byDate.set(date, new Set()).get(date)).add(sid);
  for (const c of feed.calendar) {
    for (let d = ymd(c.start_date), end = ymd(c.end_date); d <= end; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      if (c[WD[d.getDay()]] === "1") add(fmt(d), c.service_id);
    }
  }
  for (const x of feed.calendarDates) {
    if (x.exception_type === "1") add(x.date, x.service_id);
    else byDate.get(x.date)?.delete(x.service_id);
  }
  return byDate;
}

/**
 * Latest non-holiday date in the feed of the given day type with at least one service, or null.
 * With `from` ("YYYYMMDD"): the first such date on or after it instead (for feeds that publish
 * a year ahead, like CP's, where the latest dates are the least certain).
 */
export function serviceDateFor(feed, dayType, { from } = {}) {
  let dates = [...activeServices(feed)].filter(([, s]) => s.size).sort((a, b) => b[0].localeCompare(a[0]));
  if (from) {
    const later = dates.filter(([d]) => d >= from).reverse();
    if (later.some(([d]) => dayTypeFor(ymd(d)) === dayType)) dates = later;
  }
  for (const [date, services] of dates) {
    const d = ymd(date);
    if (ptHolidays(d.getFullYear()).has(isoDate(d))) continue; // holidays run odd mixes of services
    if (dayTypeFor(d) === dayType) return { date, services };
  }
  return null;
}

/** parts: [{ feed, services:Set }] -> { stops, patterns } */
export function buildTimetable(parts) {
  const stops = [], stopIdx = new Map();
  const sIdx = (id) => {
    if (!stopIdx.has(id)) { stopIdx.set(id, stops.length); stops.push(id); }
    return stopIdx.get(id);
  };
  const patterns = new Map();

  for (const { feed, services } of parts) {
    const P = feed.prefix || "";
    const trips = new Map();
    for (const t of feed.trips) if (services.has(t.service_id)) trips.set(t.trip_id, t);
    const rowsByTrip = new Map();
    for (const st of feed.stopTimes) {
      if (!trips.has(st.trip_id)) continue;
      let list = rowsByTrip.get(st.trip_id);
      if (!list) rowsByTrip.set(st.trip_id, (list = []));
      list.push([Number(st.stop_sequence), toSec(st.departure_time || st.arrival_time), st.stop_id]);
    }
    for (const [tripId, list] of rowsByTrip) {
      if (list.length < 2) continue;
      list.sort((a, b) => a[0] - b[0]);
      const t = trips.get(tripId);
      const r = P + t.route_id, d = Number(t.direction_id) || 0, h = t.trip_headsign || "";
      const seq = list.map((x) => P + x[2]);
      const key = `${r}|${d}|${h}|${seq.join(",")}`;
      let p = patterns.get(key);
      if (!p) {
        patterns.set(key, (p = { r, h, d, p: t.shape_id ? P + t.shape_id : null, mode: feed.mode, s: seq.map(sIdx), t: [] }));
        if (feed.trainNumbers) p.n = [];
      }
      p.t.push(list.map((x, i) => (i === 0 ? x[1] : x[1] - list[i - 1][1])));
      if (p.n) p.n.push(t.trip_short_name || "");
    }
  }
  const out = [...patterns.values()];
  for (const p of out) {
    if (!p.n) { p.t.sort((a, b) => a[0] - b[0]); continue; }
    const order = p.t.map((_, i) => i).sort((a, b) => p.t[a][0] - p.t[b][0]);
    p.t = order.map((i) => p.t[i]);
    p.n = order.map((i) => p.n[i]);
  }
  return { stops, patterns: out };
}
