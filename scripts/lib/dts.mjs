// DTS — Linhas Douro, Tâmega e Sousa (the CIM Tâmega e Sousa bus network:
// Transdev, Rota da Razão, Etapas Remotas, Expressdiagram). No GTFS file is
// published; the operator site (linhasdourotamegaesousa.pt) reads an open API:
//   routes  GET  serverapp.cimts.wegoshare.com/api/cimtamegaesousa/index/routes
//   stops   GET  serverapp.cimts.wegoshare.com/api/cimtamegaesousa/index/stops
//   times   GET  services.cimts.wegoshare.com/v3/busdata/gtfs/timetable?route_id=&direction=&date=[&trip_id=]
// scripts/fetch-dts.mjs turns that into scripts/data/dts.json ("norm" below);
// buildDtsFiles turns norm into GTFS text files for scripts/build-gtfs.mjs.

export const DTS_ROUTES = "https://serverapp.cimts.wegoshare.com/api/cimtamegaesousa/index/routes";
export const DTS_STOPS = "https://serverapp.cimts.wegoshare.com/api/cimtamegaesousa/index/stops";
export const DTS_TIMETABLE = "https://services.cimts.wegoshare.com/v3/busdata/gtfs/timetable";
export const DAY_KEYS = { weekday: "W", saturday: "S", sunday: "U" };

export const cleanStopId = (id) => String(id ?? "").replace(/[^A-Za-z0-9_.-]/g, "");

/** A timetable answer listing every trip of the route, times aligned with trip_ids. */
export const isGrid = (b) => Array.isArray(b?.trip_ids) && b.trip_ids.length > 0 && b.times && typeof b.times === "object"
  && Object.values(b.times).every((a) => Array.isArray(a) && a.length === b.trip_ids.length);

/** Timetable answer (grid or one trip) -> [{ id, stops: [stopId], times: ["HH:MM"] }] */
export function tripsFromTimetable(b) {
  if (!isGrid(b)) return [];
  const order = Array.isArray(b.stop_sequence_order) ? b.stop_sequence_order : Object.keys(b.times);
  return b.trip_ids.map((id, i) => {
    const stops = [], times = [];
    for (const s of order) {
      const t = b.times[s]?.[i];
      if (t && /^\d{1,2}:\d\d/.test(t)) { stops.push(cleanStopId(s)); times.push(t.slice(0, 5)); }
    }
    return { id, stops, times };
  }).filter((t) => t.stops.length > 1);
}

const csv = (header, list) => [header.join(","), ...list.map((r) => header.map((h) => {
  const v = String(r[h] ?? "");
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}).join(","))].join("\n") + "\n";

/** norm (see fetch-dts.mjs) -> { "routes.txt": text, … } */
export function buildDtsFiles(norm) {
  const known = (id) => Object.hasOwn(norm.stops, id);
  const services = new Set(), used = new Set(), shapes = new Map();
  const trips = [], stopTimes = [];
  for (const t of norm.trips) {
    const pairs = t.stops.map((s, i) => [s, t.times[i]]).filter(([s]) => known(s));
    if (pairs.length < 2) continue;
    services.add(t.days);
    const sig = `${t.route}|${t.dir}|${pairs.map(([s]) => s).join(">")}`;
    if (!shapes.has(sig)) shapes.set(sig, { id: `${t.route}_${t.dir}_${shapes.size}`, stops: pairs.map(([s]) => s) });
    trips.push({ route_id: t.route, service_id: t.days, trip_id: t.id, trip_headsign: t.head || norm.stops[pairs.at(-1)[0]][0], direction_id: t.dir, shape_id: shapes.get(sig).id });
    pairs.forEach(([s, time], i) => {
      used.add(s);
      stopTimes.push({ trip_id: t.id, arrival_time: `${time}:00`, departure_time: `${time}:00`, stop_id: s, stop_sequence: i + 1 });
    });
  }
  const day = (key, k) => (key.includes(k) ? 1 : 0);
  return {
    "feed_info.txt": csv(["feed_publisher_name", "feed_lang", "feed_start_date", "feed_end_date", "feed_version"],
      [{ feed_publisher_name: "Linhas Douro, Tâmega e Sousa (via linhasdourotamegaesousa.pt)", feed_lang: "pt", feed_start_date: norm.meta.start, feed_end_date: norm.meta.end, feed_version: norm.meta.version || "" }]),
    "routes.txt": csv(["route_id", "route_short_name", "route_long_name", "route_type", "route_color", "route_text_color", "agency_id"],
      norm.routes.map((r) => ({ route_id: r.code, route_short_name: r.short, route_long_name: r.long, route_type: 3, route_color: r.color || "6b7280", route_text_color: r.text || "FFFFFF", agency_id: r.agency || "" }))),
    "stops.txt": csv(["stop_id", "stop_name", "stop_lat", "stop_lon"],
      [...used].map((id) => ({ stop_id: id, stop_name: norm.stops[id][0], stop_lat: norm.stops[id][1], stop_lon: norm.stops[id][2] }))),
    "trips.txt": csv(["route_id", "service_id", "trip_id", "trip_headsign", "direction_id", "shape_id"], trips),
    "stop_times.txt": csv(["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], stopTimes),
    "calendar.txt": csv(["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
      [...services].sort().map((k) => ({ service_id: k, monday: day(k, "W"), tuesday: day(k, "W"), wednesday: day(k, "W"), thursday: day(k, "W"), friday: day(k, "W"),
        saturday: day(k, "S"), sunday: day(k, "U"), start_date: norm.meta.start, end_date: norm.meta.end }))),
    "shapes.txt": csv(["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"],
      [...shapes.values()].flatMap((sh) => sh.stops.map((s, i) => ({ shape_id: sh.id, shape_pt_lat: norm.stops[s][1], shape_pt_lon: norm.stops[s][2], shape_pt_sequence: i + 1 })))),
  };
}
