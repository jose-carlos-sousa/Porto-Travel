// Builds the browser's app state from public/data in Node, so the assistant's
// tools can run outside the browser (used by scripts/eval-agent.mjs).
import { readFile } from "node:fs/promises";
import { preparePattern, matchBus, etaToStop } from "../../public/js/transit.js";
import { createTrip } from "../../public/trip.js";
import { createAgentTools } from "../../public/js/agent-tools.js";
import { addUnirToState, createUnirClient } from "../../public/js/unir.js";

const DATA = new URL("../../public/data/", import.meta.url);
const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const STALE_SEC = 180;

/**
 * -> { tools, state, trip, setMe(me|null), setBuses(list) }
 * base: dev server URL for /api/geocode, /api/buses, /api/unir and /api/places (optional; without it
 *       addresses, live buses, Unir times and place search are unavailable).
 */
export async function createAgentEnv({ base = null, now = () => new Date() } = {}) {
  const read = async (f) => JSON.parse(await readFile(new URL(f, DATA), "utf8"));
  const [rj, stops, pj] = await Promise.all([read("routes.json"), read("stops.json"), read("patterns.json")]);
  const state = {
    routes: new Map(), routeByShort: new Map(), routeList: rj.routes, meta: rj.meta,
    stops, stopById: new Map(stops.map((s) => [s.id, s])),
    patternsByRoute: new Map(), patternById: new Map(), buses: [], me: null, unirStops: [],
  };
  try { addUnirToState(state, await read("unir-stops.json")); } catch { /* no Unir data built */ }
  for (const r of rj.routes) { state.routes.set(r.id, r); state.routeByShort.set(r.short, r); }
  for (const raw of pj) {
    const p = preparePattern(raw);
    state.patternById.set(p.id, p);
    if (!state.patternsByRoute.has(p.r)) state.patternsByRoute.set(p.r, []);
    state.patternsByRoute.get(p.r).push(p);
  }
  for (const [id, list] of [...state.patternsByRoute]) {
    const short = state.routes.get(id)?.short;
    if (short && short !== id && !state.patternsByRoute.has(short)) state.patternsByRoute.set(short, list);
  }
  const routeOf = (id) => state.routes.get(String(id)) || state.routeByShort.get(String(id));
  const rid = (id) => routeOf(id)?.id ?? String(id);
  const arrivalsFor = (stopId, limit = 12) => {
    const out = [];
    for (const b of state.buses) {
      const age = (now().getTime() - Date.parse(b.ts)) / 1000;
      if (age > STALE_SEC * 2) continue;
      let best = null;
      for (const m of b.matches) { const e = etaToStop(m, stopId, age); if (e && !e.isLast && (!best || e.eta < best.eta)) best = e; }
      if (best) out.push({ bus: b, ...best, age });
    }
    return out.sort((a, b) => a.eta - b.eta).slice(0, limit);
  };
  const geocode = async (q) => {
    if (!base) return [];
    const r = await fetch(`${base}/api/geocode?q=${encodeURIComponent(q.trim())}`);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d.results;
  };
  // timetables are read from disk, like the browser fetches /data/tt-*.json
  const realFetch = globalThis.fetch;
  const unir = base ? createUnirClient({ API: base, fetchFn: (...a) => realFetch(...a) }) : null;
  const places = base ? async (q, lat, lon) => {
    const r = await realFetch(`${base}/api/places?q=${encodeURIComponent(q)}&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    return d;
  } : null;
  globalThis.fetch = async (url, init) => {
    const m = /\/data\/(tt-\w+\.json)$/.exec(String(url));
    if (m) { const body = await readFile(new URL(m[1], DATA), "utf8"); return new Response(body, { status: 200 }); }
    return realFetch(url, init);
  };
  globalThis.location ??= { hash: "#/ask" };
  const mem = new Map();
  const store = { get: (k, d) => (mem.has(k) ? structuredClone(mem.get(k)) : d), set: (k, v) => mem.set(k, structuredClone(v)) };
  const ctx = {
    state, store, API: "", esc, badge: esc, routeOf, rid, routeColor: () => "#000", routeLabel: (id) => routeOf(id)?.short || id,
    fmtDist: (m) => `${Math.round(m)} m`, LIVE: "", PIN_SVG: "", norm, STALE_SEC, geocode, arrivalsFor,
    locate: () => {}, render: () => {}, now,
  };
  const trip = createTrip(ctx);
  const tools = createAgentTools({ ...ctx, trip, ...(unir ? { unir } : {}), ...(places ? { places } : {}) });
  return {
    tools, state, trip,
    setMe: (me) => { state.me = me; },
    setBuses: (list) => { state.buses = list.map((b) => ({ ...b, matches: matchBus(b, state.patternsByRoute) })); },
  };
}
