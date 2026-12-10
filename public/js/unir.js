// Unir (Área Metropolitana do Porto buses): stops from /data/unir-stops.json and
// each stop's timetable from the Worker (/api/unir). Timetable only: Unir has no
// public live data. Unir stops are kept out of the trip planner's network (there
// is no Unir route data to plan with); they are listed with the other stops.
// Pure apart from the client's fetch, so it runs in Node tests too.

export const UNIR_COLOR = "#0e7490";
export const unirRouteId = (line) => `U${line}`;
export const isUnirId = (id) => typeof id === "string" && id.startsWith("U:");

/** A Unir line as a route entry for the app's route maps. */
export const unirRoute = (line) => ({ id: unirRouteId(line), short: String(line), long: `Unir ${line}`, mode: "unir", color: UNIR_COLOR, text: "#fff" });

/**
 * unir-stops.json -> { stops: [{ id: "U:prt:190", code, name, lat, lon, zone, mode: "unir", routes: ["U5002", …] }], lines: ["5002", …] }
 */
export function buildUnirStops(data) {
  const stops = [];
  const lines = new Set();
  for (const row of data?.stops || []) {
    const [code, name, lat, lon, zone, ls] = row;
    if (!code || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const list = String(ls || "").split(" ").filter(Boolean);
    list.forEach((l) => lines.add(l));
    stops.push({ id: `U:${code}`, code, name, lat, lon, zone: zone || "", mode: "unir", routes: list.map(unirRouteId) });
  }
  return { stops, lines: [...lines].sort() };
}

/** Add Unir stops and lines to the app state (stopById, routes, routeByShort; never routeList). */
export function addUnirToState(state, data) {
  const { stops, lines } = buildUnirStops(data);
  state.unirStops = stops;
  for (const s of stops) state.stopById.set(s.id, s);
  for (const l of lines) ensureUnirRoute(state, l);
  // for the Lines tab: every Unir line with its stops, and per direction the stops
  // in travel order (data.lines, built from the AMP timetables by npm run unir)
  const byLine = new Map(lines.map((l) => [unirRouteId(l), []]));
  for (const s of stops) for (const r of s.routes) byLine.get(r)?.push(s);
  state.unirLines = lines.map((l) => ({ ...unirRoute(l), stops: byLine.get(unirRouteId(l)), dirs: unirDirs(state, data?.lines?.[l]) }))
    .sort((a, b) => a.short.localeCompare(b.short, "pt", { numeric: true }));
  return stops.length;
}

/** [{ dir, head, stops: ["mat:114", …] }] -> [{ dir, head, stops: [stop, …] }] (stops we know of, in order) */
function unirDirs(state, dirs) {
  return (Array.isArray(dirs) ? dirs : [])
    .map((d) => ({ dir: String(d.dir), head: String(d.head || ""), stops: (d.stops || []).map((c) => state.stopById.get(`U:${c}`)).filter(Boolean) }))
    .filter((d) => d.stops.length > 1);
}

export function ensureUnirRoute(state, line) {
  const id = unirRouteId(line);
  if (!state.routes.has(id)) {
    const r = unirRoute(line);
    state.routes.set(id, r);
    if (!state.routeByShort.has(r.short)) state.routeByShort.set(r.short, r);
  }
  return id;
}

/** deps from /api/unir ([{ t, line, head }]) from a time of day on: [{ t, line, head }] */
export function upcoming(deps, fromSec, limit = 12, line = null) {
  return (deps || []).filter((d) => d.t >= fromSec && (!line || d.line === String(line))).slice(0, limit);
}

/** Fetches stop timetables through the Worker, caching them for 10 minutes. */
export function createUnirClient({ API = "", fetchFn = (...a) => fetch(...a), ttlMs = 600000, now = () => Date.now() } = {}) {
  const cache = new Map(); // `${code}|${date}` -> { at, promise }
  return {
    /** -> Promise<{ date, stop, deps }> */
    departures(code, date) {
      const key = `${code}|${date}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.promise;
      const promise = fetchFn(`${API}/api/unir?stop=${encodeURIComponent(code)}&date=${encodeURIComponent(date)}`)
        .then(async (r) => {
          const body = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
          return body;
        });
      cache.set(key, { at: now(), promise });
      promise.catch(() => cache.delete(key));
      return promise;
    },
  };
}
