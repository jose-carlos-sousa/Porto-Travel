// Metrobus (Metro do Porto's bus rapid transit on Avenida da Boavista, Casa da
// Música – Império). Metro do Porto publishes no timetable for it, only the
// service pattern: 06:30–22:00 every day, every 10 minutes on weekdays 07–10 h and
// 17–20 h, every 15 minutes otherwise. This builds a GTFS feed from that pattern,
// so its times are approximate (routes.json marks the route `approx`).
//
// Platforms: Metro do Porto's Metrobus platforms in OpenStreetMap (operator
// "Metro do Porto", Av. da Boavista), looked up 2026-12-10.

export const METROBUS_STATIONS = [
  { id: "CMU", name: "Casa da Música", lat: 41.15821, lon: -8.63078 },
  { id: "GJU", name: "Guerra Junqueiro", lat: 41.1592, lon: -8.63683 },
  { id: "BES", name: "Bessa", lat: 41.16055, lon: -8.64492 },
  { id: "PMA", name: "Pinheiro Manso", lat: 41.1619, lon: -8.6529 },
  { id: "SER", name: "Serralves", lat: 41.16063, lon: -8.65883 },
  { id: "JBA", name: "João de Barros", lat: 41.15848, lon: -8.6643 },
  { id: "IMP", name: "Império", lat: 41.15553, lon: -8.67181 },
];

export const METROBUS = { first: 6 * 3600 + 30 * 60, last: 22 * 3600, runSec: 120, peaks: [[7, 10], [17, 20]], peakMin: 10, offMin: 15 };
const COLOR = "0098A6";

const pad = (n) => String(n).padStart(2, "0");
const hms = (s) => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
const csv = (header, list) => [header.join(","), ...list.map((r) => header.map((h) => {
  const v = String(r[h] ?? "");
  return /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}).join(","))].join("\n") + "\n";

/** Departure times (s after midnight) from one terminus. */
export function metrobusDepartures(weekday) {
  const out = [];
  for (let t = METROBUS.first; t <= METROBUS.last;) {
    out.push(t);
    const h = t / 3600;
    const peak = weekday && METROBUS.peaks.some(([a, b]) => h >= a && h < b);
    t += (peak ? METROBUS.peakMin : METROBUS.offMin) * 60;
  }
  return out;
}

/** -> { "routes.txt": text, "stops.txt": …, "trips.txt", "stop_times.txt", "calendar.txt", "shapes.txt", "feed_info.txt" } */
export function buildMetrobusFiles() {
  const dirs = [METROBUS_STATIONS, [...METROBUS_STATIONS].reverse()];
  const trips = [], stopTimes = [], shapes = [];
  dirs.forEach((list, d) => list.forEach((s, i) => shapes.push({ shape_id: `MB${d}`, shape_pt_lat: s.lat, shape_pt_lon: s.lon, shape_pt_sequence: i + 1 })));
  for (const [service, weekday] of [["WD", true], ["WE", false]]) {
    dirs.forEach((list, d) => {
      for (const t0 of metrobusDepartures(weekday)) {
        const trip_id = `MB-${service}-${d}-${hms(t0).slice(0, 5).replace(":", "")}`;
        trips.push({ route_id: "MB", service_id: service, trip_id, trip_headsign: list.at(-1).name, direction_id: d, shape_id: `MB${d}` });
        list.forEach((s, i) => {
          const t = hms(t0 + i * METROBUS.runSec);
          stopTimes.push({ trip_id, arrival_time: t, departure_time: t, stop_id: s.id, stop_sequence: i + 1 });
        });
      }
    });
  }
  return {
    "feed_info.txt": csv(["feed_publisher_name", "feed_lang", "feed_start_date", "feed_end_date", "feed_version"],
      [{ feed_publisher_name: "porto-travel (from Metro do Porto's published frequency)", feed_lang: "pt", feed_start_date: "20260420", feed_end_date: "20271231", feed_version: "approx-1" }]),
    "routes.txt": csv(["route_id", "route_short_name", "route_long_name", "route_type", "route_color", "route_text_color"],
      [{ route_id: "MB", route_short_name: "MB", route_long_name: "Metrobus Casa da Música – Império", route_type: 3, route_color: COLOR, route_text_color: "FFFFFF" }]),
    "stops.txt": csv(["stop_id", "stop_name", "stop_lat", "stop_lon"], METROBUS_STATIONS.map((s) => ({ stop_id: s.id, stop_name: s.name, stop_lat: s.lat, stop_lon: s.lon }))),
    "trips.txt": csv(["route_id", "service_id", "trip_id", "trip_headsign", "direction_id", "shape_id"], trips),
    "stop_times.txt": csv(["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], stopTimes),
    "calendar.txt": csv(["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"], [
      { service_id: "WD", monday: 1, tuesday: 1, wednesday: 1, thursday: 1, friday: 1, saturday: 0, sunday: 0, start_date: "20260420", end_date: "20271231" },
      { service_id: "WE", monday: 0, tuesday: 0, wednesday: 0, thursday: 0, friday: 0, saturday: 1, sunday: 1, start_date: "20260420", end_date: "20271231" },
    ]),
    "shapes.txt": csv(["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"], shapes),
  };
}
