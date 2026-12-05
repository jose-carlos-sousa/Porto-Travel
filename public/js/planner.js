// Trip planner: RAPTOR over the STCP + Metro + CP train timetables (see scripts/lib/timetable.mjs).
// Pure (no DOM) so it runs in the browser and in Node tests.
//
// Times are seconds since midnight of the day being planned; a timetable layer
// with offset -86400 brings yesterday's after-midnight runs in, +86400 tomorrow's.
import { haversine } from "./transit.js";

export const WALK_SPEED = 80 / 60 / 1.25; // m/s along the straight line (80 m/min, 1.25 detour factor)
export const walkSec = (m) => Math.round(m / WALK_SPEED);
const ACCESS_M = 1000;      // walk to/from stops at the ends of the trip
const FOOT_M = 400;         // walk between stops when changing
const PURE_WALK_M = 3000;   // offer "just walk" up to this (~45 min)
const SAME_STOP_CHANGE = 60;
const WALK_CHANGE = 120;
const SHORT = { access: 450, foot: 150 }; // second search that avoids walking
const INF = 2 ** 31 - 1;

// ---------- network ----------

function nearby(net, lat, lon, maxM) {
  const out = [];
  const g = net.grid, k = net.cell;
  const r = Math.ceil(maxM / 400) + 1; // cells are ~0.005° (≥ 400 m)
  const ci = Math.floor(lat / k), cj = Math.floor(lon / k);
  for (let i = ci - r; i <= ci + r; i++) {
    for (let j = cj - r; j <= cj + r; j++) {
      for (const s of g.get(`${i},${j}`) || []) {
        const st = net.stops[s];
        const d = haversine(lat, lon, st.lat, st.lon);
        if (d <= maxM) out.push([s, d]);
      }
    }
  }
  return out;
}

/** stops: stops.json entries; layers: [{tt, offset}] */
export function buildNetwork(stops, layers) {
  const net = { stops, idx: new Map(), grid: new Map(), cell: 0.005, patterns: [], byStop: [], foot: [] };
  stops.forEach((s, i) => {
    net.idx.set(s.id, i);
    const key = `${Math.floor(s.lat / net.cell)},${Math.floor(s.lon / net.cell)}`;
    (net.grid.get(key) || net.grid.set(key, []).get(key)).push(i);
    net.byStop.push([]);
  });
  for (const { tt, offset } of layers) {
    for (const raw of tt.patterns) {
      const seq = raw.s.map((i) => net.idx.get(tt.stops[i]));
      if (seq.some((x) => x === undefined) || !raw.t.length) continue;
      const n = seq.length;
      // times[stopPos][trip], trips in dep order (assumed FIFO along the route)
      const times = Array.from({ length: n }, () => new Int32Array(raw.t.length));
      raw.t.forEach((row, ti) => {
        let t = row[0] + offset;
        for (let i = 0; i < n; i++) { if (i) t += row[i]; times[i][ti] = t; }
      });
      const p = { id: net.patterns.length, r: raw.r, h: raw.h, d: raw.d, p: raw.p, mode: raw.mode || "bus", stops: seq, times, nTrips: raw.t.length, nums: raw.n || null };
      seq.forEach((s, pos) => net.byStop[s].push([p.id, pos]));
      net.patterns.push(p);
    }
  }
  for (let i = 0; i < stops.length; i++) {
    net.foot.push(nearby(net, stops[i].lat, stops[i].lon, FOOT_M).filter(([j]) => j !== i).map(([j, d]) => [j, Math.round(d)]));
  }
  return net;
}

// ---------- RAPTOR ----------

const tripId = (p, t) => `${p.id}:${t}`;

// earliest trip of pattern p leaving position pos at or after `time`
function earliestTrip(p, pos, time, exclude) {
  const col = p.times[pos];
  let lo = 0, hi = p.nTrips;
  while (lo < hi) { const m = (lo + hi) >> 1; if (col[m] < time) lo = m + 1; else hi = m; }
  while (lo < p.nTrips && exclude && exclude.has(tripId(p, lo))) lo++;
  return lo < p.nTrips ? lo : -1;
}

function raptor(net, { from, to, depart, maxRides, accessM, footM, exclude }) {
  const N = net.stops.length;
  const access = nearby(net, from.lat, from.lon, accessM);
  const egress = nearby(net, to.lat, to.lon, accessM);
  if (!access.length || !egress.length) return [];
  const egressSet = new Map(egress);

  const best = new Int32Array(N).fill(INF);
  const tau = [new Int32Array(N).fill(INF)];
  const parent = [new Array(N)];
  let marked = new Set();
  for (const [s, d] of access) {
    const t = depart + walkSec(d);
    if (t < tau[0][s]) { tau[0][s] = best[s] = t; parent[0][s] = { type: "access", meters: d }; marked.add(s); }
  }

  const results = [];
  for (let k = 1; k <= maxRides && marked.size; k++) {
    tau[k] = Int32Array.from(tau[k - 1]);
    parent[k] = new Array(N);
    // patterns to scan, from the earliest marked position
    const queue = new Map();
    for (const s of marked) {
      for (const [pid, pos] of net.byStop[s]) {
        if (!queue.has(pid) || pos < queue.get(pid)) queue.set(pid, pos);
      }
    }
    const newly = new Set();
    let targetBound = INF;
    for (const [s, d] of egress) if (tau[k - 1][s] < INF) targetBound = Math.min(targetBound, tau[k - 1][s] + walkSec(d));

    for (const [pid, start] of queue) {
      const p = net.patterns[pid];
      let trip = -1, boardPos = -1;
      for (let i = start; i < p.stops.length; i++) {
        const s = p.stops[i];
        if (trip >= 0) {
          const arr = p.times[i][trip];
          if (arr < best[s] && arr < targetBound) {
            tau[k][s] = best[s] = arr;
            parent[k][s] = { type: "ride", p, trip, boardPos, alightPos: i };
            newly.add(s);
          }
        }
        const prev = tau[k - 1][s];
        if (prev < INF) {
          const pa = parent[k - 1][s];
          const ready = prev + (k === 1 || pa?.type === "walk" ? 0 : SAME_STOP_CHANGE);
          if (trip < 0 || ready <= p.times[i][trip]) {
            const t = earliestTrip(p, i, ready, exclude);
            if (t >= 0 && (trip < 0 || p.times[i][t] < p.times[i][trip])) { trip = t; boardPos = i; }
          }
        }
      }
    }
    // footpaths from stops reached by a ride in this round
    marked = new Set(newly);
    for (const s of newly) {
      for (const [n, d] of net.foot[s]) {
        if (d > footM) continue;
        const t = tau[k][s] + WALK_CHANGE + walkSec(d);
        if (t < best[n] && t < tau[k][n]) {
          tau[k][n] = best[n] = t;
          parent[k][n] = { type: "walk", from: s, meters: d };
          marked.add(n);
        }
      }
    }
    // best way to the destination using exactly this round's rides
    let bestArr = INF, bestStop = -1;
    for (const s of marked) {
      if (!egressSet.has(s)) continue;
      const a = tau[k][s] + walkSec(egressSet.get(s));
      if (a < bestArr) { bestArr = a; bestStop = s; }
    }
    if (bestStop >= 0) results.push(rebuild(net, { from, to, k, stop: bestStop, tau, parent, egressM: egressSet.get(bestStop) }));
  }
  return results;
}

function rebuild(net, { from, to, k, stop, tau, parent, egressM }) {
  const legs = [];
  const sid = (s) => net.stops[s].id;
  // egress
  legs.push({ type: "walk", from: { stopId: sid(stop) }, to: { lat: to.lat, lon: to.lon }, meters: Math.round(egressM),
    start: tau[k][stop], end: tau[k][stop] + walkSec(egressM) });
  let s = stop;
  while (k > 0) {
    const pa = parent[k][s];
    if (!pa) { k--; continue; }
    if (pa.type === "walk") {
      legs.push({ type: "walk", from: { stopId: sid(pa.from) }, to: { stopId: sid(s) }, meters: pa.meters,
        start: tau[k][pa.from], end: tau[k][pa.from] + walkSec(pa.meters) });
      s = pa.from;
      continue;
    }
    const { p, trip, boardPos, alightPos } = pa;
    legs.push({
      type: "ride", route: p.r, mode: p.mode, head: p.h, dir: p.d, pattern: p.p, tripId: tripId(p, trip), ...(p.nums?.[trip] ? { train: p.nums[trip] } : {}),
      board: sid(p.stops[boardPos]), alight: sid(p.stops[alightPos]), boardIdx: boardPos, alightIdx: alightPos,
      start: p.times[boardPos][trip], end: p.times[alightPos][trip], stops: alightPos - boardPos,
      stopIds: p.stops.slice(boardPos, alightPos + 1).map(sid),
    });
    s = p.stops[boardPos];
    k--;
  }
  const pa0 = parent[0][s];
  legs.push({ type: "walk", from: { lat: from.lat, lon: from.lon }, to: { stopId: sid(s) }, meters: Math.round(pa0.meters), start: 0, end: 0 });
  legs.reverse();
  // leave just in time for the first ride
  const firstRide = legs.find((l) => l.type === "ride");
  legs[0].end = firstRide.start;
  legs[0].start = firstRide.start - walkSec(legs[0].meters);
  return finish(legs.filter((l) => l.type === "ride" || l.meters > 0)); // drop 0 m walks (origin is the stop)
}

function finish(legs) {
  const rides = legs.filter((l) => l.type === "ride");
  return {
    depart: legs[0].start,
    arrive: legs.at(-1).end,
    rides: rides.length,
    walkMeters: legs.filter((l) => l.type === "walk").reduce((m, l) => m + l.meters, 0),
    legs,
    key: rides.length ? rides.map((r) => `${r.route}@${r.board}>${r.alight}`).join("|") : "walk",
  };
}

/** Plan from `from` to `to` leaving at `depart`. Returns options sorted by arrival. */
export function plan(net, { from, to, depart, maxRides = 3, excludeTrips = null }) {
  const out = new Map();
  const add = (o) => { const prev = out.get(o.key); if (!prev || o.arrive < prev.arrive) out.set(o.key, o); };
  const direct = haversine(from.lat, from.lon, to.lat, to.lon);
  for (const prof of [{ access: ACCESS_M, foot: FOOT_M }, SHORT]) {
    for (const o of raptor(net, { from, to, depart, maxRides, accessM: prof.access, footM: prof.foot, exclude: excludeTrips })) add(o);
  }
  if (direct <= PURE_WALK_M) {
    add(finish([{ type: "walk", from: { lat: from.lat, lon: from.lon }, to: { lat: to.lat, lon: to.lon },
      meters: Math.round(direct), start: depart, end: depart + walkSec(direct) }]));
  }
  // a ride that arrives later than just walking is pointless
  const walk = out.get("walk");
  return [...out.values()].filter((o) => !walk || o === walk || o.arrive < walk.arrive)
    .sort((a, b) => a.arrive - b.arrive || a.rides - b.rides);
}

/** Latest departures that arrive by `arriveBy`. */
export function planArriveBy(net, { from, to, arriveBy, maxRides = 3, excludeTrips = null }) {
  const byKey = new Map();
  for (const back of [120, 90, 75, 60, 50, 40, 30, 20, 10]) {
    for (const o of plan(net, { from, to, depart: arriveBy - back * 60, maxRides, excludeTrips })) {
      if (o.arrive > arriveBy) continue;
      const prev = byKey.get(o.key);
      if (!prev || o.depart > prev.depart) byKey.set(o.key, o);
    }
  }
  const walk = byKey.get("walk");
  if (walk) { // walking: leave as late as possible too
    const dur = walk.arrive - walk.depart;
    Object.assign(walk.legs[0], { start: arriveBy - dur, end: arriveBy });
    byKey.set("walk", { ...walk, depart: arriveBy - dur, arrive: arriveBy });
  }
  return [...byKey.values()].sort((a, b) => b.depart - a.depart || a.arrive - b.arrive);
}

const SLACK = 20 * 60;
const WALK_SLACK = 8 * 60; // walking within 8 min of the fastest ride is worth showing

/** Up to 3 labelled suggestions: Fastest, Fewest changes, Least walking. */
export function pickSuggestions(options, { arriveBy = false } = {}) {
  const uniq = new Map();
  for (const o of options) { const p = uniq.get(o.key); if (!p || o.arrive < p.arrive) uniq.set(o.key, o); }
  const list = [...uniq.values()];
  if (!list.length) return [];
  const better = arriveBy
    ? (a, b) => b.depart - a.depart || a.arrive - b.arrive || a.rides - b.rides
    : (a, b) => a.arrive - b.arrive || a.rides - b.rides || a.walkMeters - b.walkMeters;
  const fastest = [...list].sort(better)[0];
  // walking the whole way isn't "fewest changes": it gets its own "Walk" card below
  const okAll = list.filter((o) => (arriveBy ? o.depart >= fastest.depart - SLACK : o.arrive <= fastest.arrive + SLACK));
  const rideOk = okAll.filter((o) => o.key !== "walk");
  const ok = rideOk.length ? rideOk : okAll;
  const fewest = [...ok].sort((a, b) => a.rides - b.rides || better(a, b))[0];
  const leastWalk = [...ok].sort((a, b) => a.walkMeters - b.walkMeters || better(a, b))[0];
  const out = [{ label: "Fastest", option: fastest }];
  if (fewest.key !== fastest.key && fewest.rides < fastest.rides) out.push({ label: "Fewest changes", option: fewest });
  if (!out.some((x) => x.option.key === leastWalk.key) && leastWalk.walkMeters < fastest.walkMeters) out.push({ label: "Least walking", option: leastWalk });
  // just walking, when it's nearly as good as riding (it's always shown when it's the fastest)
  const walk = list.find((o) => o.key === "walk");
  if (walk && !out.some((x) => x.option === walk)
    && (arriveBy ? walk.depart >= fastest.depart - WALK_SLACK : walk.arrive <= fastest.arrive + WALK_SLACK)) {
    out.splice(1, 0, { label: "Walk", option: walk });
  }
  return out;
}

/** Timetable departures from a stop at or after `time`: [{route, head, mode, dir, time, train?}], soonest first. */
export function departuresAt(net, stopId, time, limit = 10) {
  const s = net.idx.get(stopId);
  if (s === undefined) return [];
  const out = [];
  for (const [pid, pos] of net.byStop[s]) {
    const p = net.patterns[pid];
    if (pos === p.stops.length - 1) continue; // trips end here
    const first = earliestTrip(p, pos, time, null);
    for (let t = first; t >= 0 && t < p.nTrips && t < first + limit; t++) {
      out.push({ route: p.r, head: p.h, mode: p.mode, dir: p.d, time: p.times[pos][t], pid, pos, ...(p.nums?.[t] ? { train: p.nums[t] } : {}) });
    }
  }
  return out.sort((a, b) => a.time - b.time).slice(0, limit);
}
