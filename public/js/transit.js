// Pure transit logic (no DOM, no Leaflet) so it can be reused and tested,
// and later moved into a mobile app or the Worker as-is.

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function decodePolyline(str) {
  const pts = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lon += d;
    }
    pts.push([lat / 1e5, lon / 1e5]);
  }
  return pts;
}

/** Prepare raw pattern JSON for fast lookups. */
export function preparePattern(p) {
  const pts = decodePolyline(p.poly);
  const stopIdx = new Map();
  p.stops.forEach(([id], i) => {
    if (!stopIdx.has(id)) stopIdx.set(id, []);
    stopIdx.get(id).push(i);
  });
  return { ...p, pts, stopIdx };
}

/**
 * Project a point onto a pattern's polyline.
 * Returns { along: meters from start, off: perpendicular meters, seg }.
 */
export function project(pattern, lat, lon) {
  const { pts, dist } = pattern;
  const k = Math.cos(rad(lat));
  let best = { off: Infinity, along: 0, seg: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][1] * 111320 * k, ay = pts[i][0] * 110540;
    const bx = pts[i + 1][1] * 111320 * k, by = pts[i + 1][0] * 110540;
    const px = lon * 111320 * k, py = lat * 110540;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = ax + t * dx - px, ey = ay + t * dy - py;
    const off = Math.sqrt(ex * ex + ey * ey);
    if (off < best.off) best = { off, along: dist[i] + t * (dist[i + 1] - dist[i]), seg: i };
  }
  return best;
}

/** Scheduled offset (s from trip start) at a distance along the pattern. */
export function timeAt(pattern, along) {
  const s = pattern.stops;
  if (along <= s[0][1]) return s[0][2];
  for (let i = 1; i < s.length; i++) {
    if (along <= s[i][1]) {
      const [, d0, t0] = s[i - 1], [, d1, t1] = s[i];
      return d1 === d0 ? t1 : t0 + ((along - d0) / (d1 - d0)) * (t1 - t0);
    }
  }
  return s[s.length - 1][2];
}

const MAX_OFF = 70; // m: how far a bus can be from a shape and still be "on" it

/**
 * Find which patterns (shapes) a live bus is running on.
 * Uses the reported route and direction; falls back to any direction of the route.
 */
export function matchBus(bus, patternsByRoute) {
  const all = patternsByRoute.get(String(bus.route)) || [];
  let cands = bus.dir == null ? all : all.filter((p) => p.d === bus.dir);
  if (!cands.length) cands = all;
  const out = [];
  for (const p of cands) {
    const pr = project(p, bus.lat, bus.lon);
    if (pr.off <= MAX_OFF) out.push({ p, along: pr.along, off: pr.off });
  }
  return out.sort((a, b) => a.off - b.off);
}

/**
 * Estimate when a bus reaches a stop. Returns null if the stop is not ahead.
 * ageSec: seconds since the bus position was observed.
 */
export function etaToStop(match, stopId, ageSec = 0) {
  const { p, along } = match;
  const idxs = p.stopIdx.get(stopId);
  if (!idxs) return null;
  for (const i of idxs) {
    const [, sd, st] = p.stops[i];
    if (sd >= along - 25) {
      const raw = st - timeAt(p, along);
      const eta = Math.max(0, raw - Math.max(0, ageSec));
      let stopsAway = 0;
      for (let j = 0; j < i; j++) if (p.stops[j][1] >= along - 25) stopsAway++;
      return { eta, meters: Math.max(0, sd - along), stopsAway, isLast: i === p.stops.length - 1, pattern: p };
    }
  }
  return null;
}

/** Upcoming stops for a matched bus. */
export function nextStops(match, n = 4, ageSec = 0) {
  const { p, along } = match;
  const tNow = timeAt(p, along);
  return p.stops
    .filter(([, d]) => d >= along - 25)
    .slice(0, n)
    .map(([id, d, t]) => ({ id, meters: Math.max(0, d - along), eta: Math.max(0, t - tNow - ageSec) }));
}

export function nearestStops(stops, lat, lon, { limit = 8, maxMeters = 1000 } = {}) {
  const out = [];
  for (const s of stops) {
    // cheap prefilter (~0.015° ≈ 1.2–1.6 km)
    if (Math.abs(s.lat - lat) > 0.015 || Math.abs(s.lon - lon) > 0.02) continue;
    const d = haversine(lat, lon, s.lat, s.lon);
    if (d <= maxMeters) out.push({ stop: s, meters: d });
  }
  return out.sort((a, b) => a.meters - b.meters).slice(0, limit);
}
