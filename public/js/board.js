// Departure lists that are never empty just because no bus reports live:
// live GPS arrivals where a bus reports, timetable times otherwise. Pure.
// Times are seconds since midnight of today.

const SAME_BUS = 300; // a timetable time within 5 min of a live one is that same bus

/**
 * One stop's departures, live first-class: [{ route, head, t, live?, busId? }] sorted by time.
 * live: [{ route, head, t, busId }]; sched: [{ route, head, t }]; key(route) normalizes route ids.
 */
export function mergeDepartures(live, sched, key = String) {
  const out = live.map((d) => ({ ...d, live: true }));
  for (const d of sched) {
    const k = `${key(d.route)}|${d.head}`;
    if (live.some((l) => `${key(l.route)}|${l.head}` === k && Math.abs(l.t - d.t) <= SAME_BUS)) continue;
    out.push({ ...d });
  }
  return out.sort((a, b) => a.t - b.t);
}

/**
 * "Leaving near you": one row per line and direction, at the closest stop that has it.
 * stops: [{ stop, meters, walkSec, live: [...], sched: [...] }], closest first.
 * Returns [{ route, head, stop, meters, walkSec, next: [deps you can still catch], missed: bool }]
 * sorted by the first departure you can catch; lines with nothing catchable go last.
 */
export function nearBoard(stops, nowSec, { key = String, limit = 10 } = {}) {
  const groups = new Map();
  for (const s of stops) {
    for (const d of mergeDepartures(s.live || [], s.sched || [], key)) {
      if (d.t < nowSec - 60) continue;
      const k = `${key(d.route)}|${d.head}`;
      let g = groups.get(k);
      if (g && g.stop !== s.stop) continue; // a closer stop already has this line and direction
      if (!g) groups.set(k, (g = { route: d.route, head: d.head, stop: s.stop, meters: s.meters, walkSec: s.walkSec, all: [] }));
      g.all.push(d);
    }
  }
  const rows = [...groups.values()].map((g) => {
    g.all.sort((a, b) => a.t - b.t);
    const next = g.all.filter((d) => d.t - nowSec >= g.walkSec - 30);
    const { all, ...rest } = g;
    return { ...rest, next: next.slice(0, 2), missed: !next.length && all.length > 0, first: all[0] };
  });
  rows.sort((a, b) => (a.next[0]?.t ?? 1e9) - (b.next[0]?.t ?? 1e9) || a.meters - b.meters);
  return rows.slice(0, limit);
}

/** Stops with the same name within `radius` m (both sides of a street) as one group, closest first. */
export function groupByName(list, norm = (s) => s.toLowerCase(), dist, radius = 150) {
  const out = [];
  for (const item of list) {
    const g = out.find((x) => norm(x.stops[0].name) === norm(item.stop.name) && x.stops[0].mode === item.stop.mode
      && dist(x.stops[0], item.stop) <= radius);
    if (g) g.stops.push(item.stop);
    else out.push({ stops: [item.stop], meters: item.meters });
  }
  return out;
}
