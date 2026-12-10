import {
  haversine, preparePattern, project, matchBus, etaToStop, nextStops, nearestStops,
} from "./js/transit.js";
import { createTrip } from "./trip.js";
import { createAsk } from "./ask.js";
import { createAgentTools } from "./js/agent-tools.js";
import { encodePlace } from "./js/places.js";
import { secondsOfDay, isoDate } from "./js/calendar.js";
import { addUnirToState, createUnirClient, ensureUnirRoute, upcoming, isUnirId, UNIR_COLOR } from "./js/unir.js";
import { createPoller } from "./js/poller.js";
import { departuresAt } from "./js/planner.js";
import { mergeDepartures, nearBoard, groupByName } from "./js/board.js";
import { t, tn, initLang, setLang, getLang, onLang } from "./js/i18n.js";
import { createLiveFeed, metroRouteId } from "./js/mqtt-live.js";
import { vehicleIcon, bearingBetween, shortestAngle, lerpLatLng, arrowRadius, PILL_ZOOM } from "./js/markers.js";
initLang();

// When packaged as a mobile app, set window.PORTO_API_BASE to the Worker URL
// (e.g. "https://porto-travel.<you>.workers.dev") before this script loads.
const API = window.PORTO_API_BASE || "";
const REFRESH_MS = 15000;
const STALE_SEC = 180;
const PORTO = [41.1496, -8.6109];
const MAX_FROM_PORTO = 30000; // m — further than this, a fix is surely wrong for this app
const BAD_ACCURACY = 1500;    // m — IP/Wi-Fi based guesses are usually worse than this

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const fmtEta = (s) => (s < 60 ? t("now") : `${Math.round(s / 60)}<small> min</small>`);
const walkMin = (m) => Math.max(1, Math.round((m * 1.25) / 80));
const ago = (iso) => (Date.now() - Date.parse(iso)) / 1000;
const fmtAgo = (sec) => (sec < 60 ? t("{n} s ago", { n: Math.round(sec) }) : t("{n} min ago", { n: Math.round(sec / 60) }));
const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const TRAIN_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2c-4 0-8 .5-8 4v9.5A3.5 3.5 0 0 0 7.5 19L6 20.5v.5h2l2-2h4l2 2h2v-.5L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-4-4-8-4Zm-6 5h12v4H6V7Zm1.5 7a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm9 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z"/></svg>';
const BUS_SVG = '<svg viewBox="0 0 24 24"><path d="M6 2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2l1 3h-2l-1-3H8l-1 3H5l1-3a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm0 2v6h12V4H6Z"/></svg>';
const STAR_SVG = '<svg viewBox="0 0 24 24"><path d="m12 17.3-6.2 3.7 1.6-7L2 9.2l7.1-.6L12 2l2.9 6.6 7.1.6-5.4 4.8 1.6 7z"/></svg>';

const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};

// ---------- state ----------
const state = {
  trains: new Map(), // live Metro trains from Porto Digital: id -> { id, route, dir, lat, lon, bearing, head, ts }
  routes: new Map(), routeByShort: new Map(), routeList: [], meta: null,
  stops: [], stopById: new Map(), unirStops: [],
  patternsByRoute: new Map(), patternById: new Map(),
  buses: [], lastUpdate: null,
  favs: new Set(store.get("favStops", [])),
  me: store.get("manualLoc", null), // {lat, lon, accuracy, manual, label}
  geoNote: null,
  query: "",
};

const routeOf = (id) => state.routes.get(String(id)) || state.routeByShort.get(String(id));
const rid = (id) => routeOf(id)?.id ?? String(id);
const routeColor = (id) => routeOf(id)?.color || "#334155";
const routeText = (id) => routeOf(id)?.text || "#fff";
const routeLabel = (id) => routeOf(id)?.short || id;
const isMetro = (id) => routeOf(id)?.mode === "metro";
const isUnir = (id) => routeOf(id)?.mode === "unir";
const isTrain = (id) => routeOf(id)?.mode === "train";
const badge = (id) => {
  const kind = isMetro(id) ? "metro" : isUnir(id) ? "unir" : isTrain(id) ? "train" : "";
  const title = { metro: "Metro", unir: "Unir", train: t("CP train") }[kind];
  return `<span class="badge${kind ? ` ${kind}` : ""}" style="background:${esc(routeColor(id))};color:${esc(routeText(id))}"${title ? ` title="${esc(title)}"` : ""}>${esc(routeLabel(id))}</span>`;
};
const unir = createUnirClient({ API });
// a stop as a trip-planner place: Unir stops aren't in the planner's network, so use their position
const stopPlace = (s) => (s.mode === "unir" ? encodePlace({ kind: "ll", lat: s.lat, lon: s.lon, label: s.name }) : `stop:${s.id}`);
const busesOn = (routeId) => state.buses.filter((b) => rid(b.route) === rid(routeId));

// ---------- data ----------
async function loadStatic() {
  const [rj, sj, pj] = await Promise.all(["routes", "stops", "patterns"].map((f) =>
    fetch(`${API}/data/${f}.json`).then((r) => {
      if (!r.ok) throw new Error(`Missing /data/${f}.json — run "npm run gtfs"`);
      return r.json();
    })));
  state.routeList = rj.routes;
  state.meta = rj.meta;
  // a line number names the first route with it (STCP before DTS, whose numbers overlap)
  for (const r of rj.routes) { state.routes.set(r.id, r); if (!state.routeByShort.has(r.short)) state.routeByShort.set(r.short, r); }
  state.stops = sj;
  for (const s of sj) state.stopById.set(s.id, s);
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
}

// Unir stops load after the rest: the app works without them.
async function loadUnir() {
  try {
    const r = await fetch(`${API}/data/unir-stops.json`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    addUnirToState(state, await r.json());
    if (map) addUnirMarkers();
    render({ keepScroll: true });
  } catch (e) {
    console.warn("Unir stops unavailable:", e.message);
  }
}

async function refreshBuses() {
  try {
    const r = await fetch(`${API}/api/buses`, { cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    state.lastUpdate = data.updatedAt;
    state.buses = data.buses.map((b) => ({ ...b, matches: matchBus(b, state.patternsByRoute) }));
    setStatus();
    render({ keepScroll: true });
  } catch (e) {
    setStatus(t("Live data unavailable ({error}), retrying…", { error: e.message }), true);
  }
}

function setStatus(msg, bad = false) {
  const el = $("status");
  if (!msg && !state.lastUpdate) { el.classList.toggle("stale", bad); el.innerHTML = `<span class="dot"></span>${t("Loading live buses…")}`; return; }
  const time = new Date(state.lastUpdate).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" });
  // only say "live" when buses are actually reporting
  const fresh = state.buses.some((b) => ago(b.ts) <= STALE_SEC);
  el.classList.toggle("stale", bad || (!msg && !fresh));
  el.innerHTML = `<span class="dot"></span>${msg ? esc(msg) : esc(fresh ? t("Live · {time}", { time }) : t("No live buses right now: timetable times"))}`;
}

// ---------- arrivals ----------
function arrivalsFor(stopId, limit = 12) {
  const out = [];
  for (const b of state.buses) {
    const age = ago(b.ts);
    if (age > STALE_SEC * 2) continue;
    let best = null;
    for (const m of b.matches) {
      const e = etaToStop(m, stopId, age);
      if (e && !e.isLast && (!best || e.eta < best.eta)) best = e;
    }
    if (best) out.push({ bus: b, ...best, age });
  }
  return out.sort((a, b) => a.eta - b.eta).slice(0, limit);
}

// fleet number when the feed has one (city broker); STCP's own feed only has trip codes
const busName = (b) => (/^\d{1,5}$/.test(String(b.id)) ? b.id : "");
const LIVE_ = () => `<span class="live" title="${t("Live GPS position")}"></span>`;
const etaHtml = (a, cls = "") =>
  `<span class="eta ${a.eta < 60 ? "now" : ""} ${a.age > STALE_SEC ? "old" : ""} ${cls}">${a.age > STALE_SEC ? "" : LIVE_()}${fmtEta(a.eta)}</span>`;

const arrivalRow = (a) => `
  <li><a class="row" href="#/bus/${encodeURIComponent(a.bus.id)}">
    ${badge(a.bus.route)}
    <span class="grow"><div class="title">→ ${esc(a.pattern.h)}</div>
      <div class="sub">${a.stopsAway === 0 ? t("arriving") : tn(a.stopsAway, "{n} stop away", "{n} stops away")} · ${fmtDist(a.meters)}${a.age > STALE_SEC ? ` · ${t("last signal {ago}", { ago: fmtAgo(a.age) })}` : ""}</div></span>
    <span class="right">${etaHtml(a)}</span>
  </a></li>`;

const miniArrivals = (stopId) => {
  const arr = arrivalsFor(stopId, 4);
  return arr.length
    ? `<div class="mini-arr">${arr.map((a) => `<span class="chip">${badge(a.bus.route)}${a.age > STALE_SEC ? "" : LIVE_()}${a.eta < 60 ? t("now") : `${Math.round(a.eta / 60)} min`}</span>`).join("")}</div>`
    : `<div class="mini-arr none">${t("No live buses heading here right now")}</div>`;
};

// compass direction from the user to a point
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
function bearingTo(lat, lon) {
  const y = Math.sin((lon - state.me.lon) * Math.PI / 180) * Math.cos(lat * Math.PI / 180);
  const x = Math.cos(state.me.lat * Math.PI / 180) * Math.sin(lat * Math.PI / 180) -
    Math.sin(state.me.lat * Math.PI / 180) * Math.cos(lat * Math.PI / 180) * Math.cos((lon - state.me.lon) * Math.PI / 180);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
const compass = (s) => {
  if (!state.me) return "";
  const b = bearingTo(s.lat, s.lon);
  return `<span class="compass"><svg viewBox="0 0 24 24" style="transform:rotate(${b}deg)"><path d="M12 3 6 20l6-4 6 4z"/></svg>${DIRS[Math.round(b / 45) % 8]}</span>`;
};
const walkInfo = (s) => {
  if (!state.me) return "";
  const m = haversine(state.me.lat, state.me.lon, s.lat, s.lon);
  return `${compass(s)} ${fmtDist(m)} · ${t("{n} min walk", { n: walkMin(m) })}`;
};

const metroLines = (s) => `<span class="mini-arr metro-lines">${s.routes.map(badge).join("")}</span>`;
const unirLines = (s) => lineChips(s.routes, 10);
const lineChips = (routes, max = 6) => {
  const list = [...new Set(routes)];
  return `<span class="lchips">${list.slice(0, max).map(badge).join("")}${list.length > max ? `<span class="more">+${list.length - max}</span>` : ""}</span>`;
};
const kindIcon = (s) => (s.mode === "metro" ? `<span class="metro-m" aria-hidden="true">M</span>`
  : s.mode === "unir" ? `<span class="unir-u" aria-hidden="true">U</span>`
  : s.mode === "train" ? `<span class="train-t" aria-hidden="true">${TRAIN_SVG}</span>` : `<span class="bus-b" aria-hidden="true">${BUS_SVG}</span>`);
const kindName = (s) => t(s.mode === "metro" ? "Metro station" : s.mode === "unir" ? "Unir stop" : s.mode === "train" ? "Train station" : "STCP stop");
// a stop row; `group` = the same stop on both sides of the street, shown once
const stopRow = (s, group = [s]) => {
  const routes = group.flatMap((x) => x.routes || []);
  const live = s.mode === "bus" ? group.flatMap((x) => arrivalsFor(x.id, 3)).filter((a) => a.age <= STALE_SEC).sort((x, y) => x.eta - y.eta).slice(0, 3) : [];
  return `<li><a class="row" href="#/stop/${encodeURIComponent(s.id)}">
    ${kindIcon(s)}
    <span class="grow"><div class="title">${esc(s.name)}</div>
      <div class="sub">${state.me ? walkInfo(s) : kindName(s)}</div>
      ${lineChips(routes)}
      ${live.length ? `<div class="mini-arr">${live.map((a) => `<span class="chip">${badge(a.bus.route)}${LIVE_()}${a.eta < 60 ? t("now") : `${Math.round(a.eta / 60)} min`}</span>`).join("")}</div>` : ""}</span>
  </a></li>`;
};
const sameStop = (s) => [s, ...[...state.stops, ...state.unirStops].filter((x) => x.id !== s.id && x.mode === s.mode
  && norm(x.name) === norm(s.name) && haversine(x.lat, x.lon, s.lat, s.lon) <= 150)];

// a departure time: live (dot + minutes), soon (minutes) or later (clock)
function depTime(d, nowSec, cls = "") {
  const sec = Math.max(0, d.t - nowSec);
  if (d.live) return `<span class="eta ${sec < 60 ? "now" : ""} ${cls}">${LIVE_()}${fmtEta(sec)}</span>`;
  return `<span class="eta sched ${cls}">${approxMark(d)}${sec < 3600 ? fmtEta(sec) : trip.clock(d.t)}</span>`;
}
// "≈ " before times of routes whose timetable is an estimate (Metrobus)
const approxMark = (d) => (routeOf(d.route)?.approx ? "≈ " : "");
const thenTxt = (d, nowSec) => (d ? `<div class="then">${t("then {time}", { time: approxMark(d) + (d.t - nowSec < 3600 ? `${Math.round((d.t - nowSec) / 60)} min` : trip.clock(d.t)) })}</div>` : "");

// "Next departures near you": live where buses report, timetable otherwise (built in the background)
const nearCache = { loc: "", key: "", rows: null, busy: false };
function nearRows() {
  const loc = `${state.me.lat.toFixed(4)},${state.me.lon.toFixed(4)}`;
  const key = `${loc}|${state.lastUpdate}|${Math.floor(Date.now() / 30000)}`;
  if (nearCache.key !== key && !nearCache.busy) {
    nearCache.busy = true;
    computeNear().then((rows) => { Object.assign(nearCache, { loc, key, rows }); })
      .catch(() => { Object.assign(nearCache, { loc, key, rows: nearCache.loc === loc ? nearCache.rows : [] }); })
      .finally(() => { nearCache.busy = false; if (parseHash().name === "near" || !location.hash || location.hash === "#/") render({ keepScroll: true }); });
  }
  return nearCache.loc === loc ? nearCache.rows : null;
}
async function computeNear() {
  const now = new Date(), nowSec = secondsOfDay(now);
  const { lat, lon } = state.me;
  const net = await trip.network(now);
  const stops = nearestStops(state.stops, lat, lon, { limit: 25, maxMeters: 600 }).map(({ stop, meters }) => ({
    stop, meters, walkSec: walkMin(meters) * 60,
    live: stop.mode === "bus" ? arrivalsFor(stop.id, 40).filter((a) => a.age <= STALE_SEC).map((a) => ({ route: rid(a.bus.route), head: a.pattern.h, t: nowSec + a.eta, busId: a.bus.id })) : [],
    sched: departuresAt(net, stop.id, nowSec - 60, 20).map((d) => ({ route: d.route, head: d.head, t: d.time })),
  }));
  const unirNear = nearestStops(state.unirStops, lat, lon, { limit: 3, maxMeters: 500 });
  const unirLists = await Promise.allSettled(unirNear.map(({ stop }) => unir.departures(stop.code, isoDate(now))));
  unirNear.forEach(({ stop, meters }, i) => {
    const r = unirLists[i];
    if (r.status !== "fulfilled") return;
    stops.push({ stop, meters, walkSec: walkMin(meters) * 60, live: [],
      sched: upcoming(r.value.deps, nowSec - 60, 20).map((d) => ({ route: ensureUnirRoute(state, d.line), head: d.head || `Unir ${d.line}`, t: d.t })) });
  });
  stops.sort((a, b) => a.meters - b.meters);
  return nearBoard(stops, nowSec, { key: rid, limit: 10 });
}
const boardRow = (g, nowSec) => `<li><a class="row" href="#/stop/${encodeURIComponent(g.stop.id)}">
    ${badge(g.route)}
    <span class="grow"><div class="title">→ ${esc(g.head)}</div>
      <div class="sub">${esc(g.stop.name)} · ${t("{n} min walk", { n: Math.round(g.walkSec / 60) })}</div>
      ${g.missed ? `<div class="sub warn">${t("next one arrives before you can walk there")}</div>` : ""}</span>
    <span class="right">${g.next[0] ? depTime(g.next[0], nowSec) : depTime(g.first, nowSec, "missed")}${thenTxt(g.next[1], nowSec)}</span>
  </a></li>`;

// ---------- addresses ----------
const geoCache = new Map();
let geoCtrl = null;
async function geocode(q) {
  const k = norm(q.trim());
  if (geoCache.has(k)) return geoCache.get(k);
  geoCtrl?.abort();
  geoCtrl = new AbortController();
  const r = await fetch(`${API}/api/geocode?q=${encodeURIComponent(q.trim())}`, { signal: geoCtrl.signal });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  geoCache.set(k, d.results);
  return d.results;
}

// places of a type or name near a point (restaurants, pharmacies, …), for the assistant
async function placesNear(q, lat, lon) {
  const r = await fetch(`${API}/api/places?q=${encodeURIComponent(q.trim())}&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

const ctx_PIN = () => `<span class="pin-ico">${PIN_SVG}</span>`;
const PIN_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 1 7 7c0 5.2-7 13-7 13S5 14.2 5 9a7 7 0 0 1 7-7Zm0 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z"/></svg>';
const placeRow = (p) => `
  <li><button class="row" data-act="place" data-lat="${p.lat}" data-lon="${p.lon}" data-name="${esc(p.name)}" data-sub="${esc(p.sub || "")}">
    <span class="placeicon">${PIN_SVG}</span>
    <span class="grow"><div class="title">${esc(p.name)}</div>${p.sub ? `<div class="sub">${esc(p.sub)}</div>` : ""}</span>
  </button></li>`;

// Address results inside the main search: rendered from cache, fetched in the background.
function placesSection(q) {
  if (q.trim().length < 3) return "";
  const k = norm(q.trim());
  if (geoCache.has(k)) {
    const list = geoCache.get(k);
    return list.length ? `<h2>${t("Addresses")}</h2><ul class="card list">${list.map(placeRow).join("")}</ul>` : "";
  }
  geocode(q).then(() => { if (state.query === q) render({ keepScroll: true }); }).catch(() => {});
  return `<h2>${t("Addresses")}</h2><div class="card empty">${t("Searching addresses…")}</div>`;
}

function choosePlace({ lat, lon, name, sub }) {
  setManualLocation(lat, lon, name);
  const recents = store.get("recentPlaces", []).filter((p) => p.name !== name);
  recents.unshift({ lat, lon, name, sub });
  store.set("recentPlaces", recents.slice(0, 6));
  state.query = ""; $("q").value = "";
  if (location.hash === "#/" || location.hash === "") render(); else location.hash = "#/";
}

const HOME_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>';
const ROUTE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 15.2V7a4 4 0 0 0-8 0v10a2 2 0 0 1-4 0V8.8a3 3 0 1 0-2 0V17a4 4 0 0 0 8 0V7a2 2 0 0 1 4 0v8.2a3 3 0 1 0 2 0Z"/></svg>';

// The first thing on the home page: ask the assistant, or tap an example
const SEND_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21 23 12 2 3v7l15 2-15 2z"/></svg>';
function homeAsk() {
  const home = trip.places.home();
  const atHome = home && state.me && haversine(state.me.lat, state.me.lon, home.place.lat, home.place.lon) < 200;
  const chip = (q) => `<button class="ask-chip" data-act="home-ask" data-q="${esc(q)}">${esc(q)}</button>`;
  return `<form id="home-ask" class="home-ask" autocomplete="off">
      <input id="home-ask-input" type="text" maxlength="1000" enterkeyhint="send" placeholder="${t("Ask anything…")}" aria-label="${t("Ask the assistant")}">
      <button type="submit" aria-label="${t("Send")}">${SEND_SVG}</button>
    </form>
    <div id="home-matches"></div>
    <div class="ask-chips">
      ${home && !atHome ? `<a class="ask-chip strong" href="${trip.tripHash({ from: "me", to: encodePlace(home.place) })}">${HOME_SVG} ${t("Go home")}</a>` : ""}
      ${chip(t("Next bus near me?"))}${chip(t("Nearest pharmacy to me?"))}${chip(t("How do I get to the airport?"))}
    </div>`;
}

// Metro or train station: timetable departures (no live data for the Metro or CP)
const metroDeps = new Map(); // stopId -> {at, list} | "loading" | {error}
function metroStop(s) {
  const train = s.mode === "train";
  let cached = metroDeps.get(s.id);
  if (!cached || (cached.at && Date.now() - cached.at > 60000)) {
    if (cached !== "loading") {
      metroDeps.set(s.id, "loading");
      trip.departures(s.id, 12)
        .then((list) => { metroDeps.set(s.id, { at: Date.now(), list }); render({ keepScroll: true }); })
        .catch((e) => { metroDeps.set(s.id, { at: Date.now(), error: e.message }); render({ keepScroll: true }); });
    }
    cached = cached && cached !== "loading" ? cached : null;
  }
  const nowSec = secondsOfDay(new Date());
  const rows = cached?.list?.length ? cached.list.map((d) => `
      <li><a class="row" href="#/line/${encodeURIComponent(d.route)}/${d.dir}">${badge(d.route)}
        <span class="grow"><div class="title">→ ${esc(d.head)}</div><div class="sub">${trip.clock(d.time)}${d.train ? ` · ${t("train {n}", { n: esc(d.train) })}` : ""}</div></span>
        <span class="right"><span class="eta sched">${fmtEta(Math.max(0, d.time - nowSec))}</span></span></a></li>`).join("")
    : `<li class="empty">${cached?.error ? t("Timetable unavailable ({error})", { error: esc(cached.error) }) : cached ? t("No more departures today.") : t("Loading timetable…")}</li>`;
  const fav = state.favs.has(s.id);
  return `
    <div class="titlebar"><h1>${kindIcon(s)}${esc(s.name)}</h1>
      <button class="star ${fav ? "on" : ""}" data-act="fav" data-id="${esc(s.id)}" aria-label="${fav ? t("Remove from favourites") : t("Add to favourites")}">${STAR_SVG}</button></div>
    <div class="meta">${train ? t("CP train station") : t("Metro station · zone {zone}", { zone: esc(s.zone || "–") })}</div>
    ${state.me ? `<div class="meta" style="margin-top:4px">${t(state.me.manual ? "{walk} from your spot" : "{walk} from you", { walk: walkInfo(s) })}</div>` : ""}
    <div class="mini-arr metro-lines">${s.routes.map(badge).join("")}</div>
    <h2>${t("Next departures · timetable")}</h2>
    <ul class="card list">${rows}</ul>
    <div class="actions">
      <a class="btn" href="${trip.tripHash({ from: "me", to: `stop:${s.id}` })}">${ROUTE_SVG} ${t("Directions to here")}</a>
      <a class="btn ghost mapbtn" href="#/map?stop=${encodeURIComponent(s.id)}">${t("Show on map")}</a></div>
    <p class="note">${train ? t("Train times are from CP's published timetable; delays aren't shown. Check the train number on cp.pt before you travel.") : (liveTrains().length ? t("Metro times are from the published timetable. Trains on the map are live.") : t("Metro times are from the published timetable; there is no live Metro data."))}</p>`;
}

// Unir line: its stops in travel order per direction (from the AMP timetables);
// a line we have no order for lists its stops closest first, or by name
function unirLine(r, dirArg) {
  const line = state.unirLines?.find((x) => x.id === r.id);
  const stops = line?.stops || [];
  const dirs = line?.dirs || [];
  if (dirs.length) {
    const d = dirs.find((x) => x.dir === String(dirArg)) || dirs[0];
    const ordered = new Set(dirs.flatMap((x) => x.stops));
    const others = stops.filter((s) => !ordered.has(s));
    const near = state.me ? d.stops.reduce((b, s) => { const m = haversine(state.me.lat, state.me.lon, s.lat, s.lon); return m < b.m ? { s, m } : b; }, { s: null, m: Infinity }).s : null;
    const strip = d.stops.map((s) => `<li class="stop"><a href="#/stop/${encodeURIComponent(s.id)}">${esc(s.name)}</a>${s === near ? ` <span class="sub">· ${walkInfo(s)}</span>` : ""}</li>`).join("");
    return `<div class="titlebar"><h1>${badge(r.id)} Unir ${esc(r.short)}</h1></div>
      <p class="meta">${tn(d.stops.length, "{n} stop", "{n} stops")} · ${t("timetable only")}</p>
      ${dirs.length > 1 ? `<div class="seg">${dirs.map((x) =>
        `<button class="${x === d ? "on" : ""}" data-act="dir" data-href="#/line/${encodeURIComponent(r.id)}/${encodeURIComponent(x.dir)}">→ ${esc(x.head)}</button>`).join("")}</div>` : ""}
      <h2>${t("Towards {head}", { head: esc(d.head) })}</h2>
      <div class="card"><ul class="strip" style="--c:${esc(r.color)}">${strip}</ul></div>
      <p class="note">${t("Open a stop to see when this bus passes.")}</p>
      ${others.length ? `<h2>${t("Other stops on some trips")}</h2>
      <ul class="card list">${others.map((s) => `<li><a class="row" href="#/stop/${encodeURIComponent(s.id)}">${kindIcon(s)}<span class="grow"><div class="title">${esc(s.name)}</div></span></a></li>`).join("")}</ul>` : ""}`;
  }
  const list = state.me
    ? stops.map((s) => [s, haversine(state.me.lat, state.me.lon, s.lat, s.lon)]).sort((a, b) => a[1] - b[1]).map((x) => x[0])
    : [...stops].sort((a, b) => a.name.localeCompare(b.name, "pt"));
  return `<div class="titlebar"><h1>${badge(r.id)} Unir ${esc(r.short)}</h1></div>
    <p class="meta">${tn(stops.length, "{n} stop", "{n} stops")} · ${t("timetable only")}</p>
    <p class="note">${t("Open a stop to see when this bus passes.")}</p>
    <h2>${state.me ? t("Stops, closest first") : t("Stops")}</h2>
    <ul class="card list">${list.slice(0, 80).map((s) => `<li><a class="row" href="#/stop/${encodeURIComponent(s.id)}">${kindIcon(s)}<span class="grow"><div class="title">${esc(s.name)}</div>${state.me ? `<div class="sub">${walkInfo(s)}</div>` : ""}</span></a></li>`).join("")}</ul>
    ${list.length > 80 ? `<p class="note">${t("+{n} more stops", { n: list.length - 80 })}</p>` : ""}`;
}

// STCP stop (and the same stop across the street): timetable departures, refreshed every minute
const stcpDeps = new Map(); // ids -> {at, list} | "loading"
function stcpSched(group) {
  const key = group.map((x) => x.id).join("|");
  const c = stcpDeps.get(key);
  if (!c || (c !== "loading" && Date.now() - c.at > 60000)) {
    stcpDeps.set(key, "loading");
    const now = new Date();
    trip.network(now).then((net) => {
      const nowSec = secondsOfDay(now);
      const list = group.flatMap((x) => departuresAt(net, x.id, nowSec - 60, 20)).map((d) => ({ route: d.route, head: d.head, t: d.time }));
      stcpDeps.set(key, { at: Date.now(), list });
    }).catch(() => stcpDeps.set(key, { at: Date.now(), list: [] }))
      .finally(() => render({ keepScroll: true }));
  }
  return c && c !== "loading" ? c.list : null;
}

// Unir stop: timetable departures from the AMP service (no live Unir data)
const unirDeps = new Map(); // stopId|date -> {at, list} | "loading" | {error}
function unirStop(s) {
  const date = isoDate(new Date());
  const key = `${s.id}|${date}`;
  let cached = unirDeps.get(key);
  if (!cached || (cached.at && Date.now() - cached.at > 600000)) {
    if (cached !== "loading") {
      unirDeps.set(key, "loading");
      unir.departures(s.code, date)
        .then((d) => { for (const x of d.deps) ensureUnirRoute(state, x.line); unirDeps.set(key, { at: Date.now(), list: d.deps }); render({ keepScroll: true }); })
        .catch((e) => { unirDeps.set(key, { at: Date.now(), error: e.message }); render({ keepScroll: true }); });
    }
    cached = cached && cached !== "loading" ? cached : null;
  }
  const nowSec = secondsOfDay(new Date());
  const next = cached?.list ? upcoming(cached.list, nowSec - 60, 15) : [];
  const rows = next.length ? next.map((d) => `
      <li><div class="row">${badge(`U${d.line}`)}
        <span class="grow"><div class="title">→ ${esc(d.head || "Unir " + d.line)}</div><div class="sub">${trip.clock(d.t)}</div></span>
        <span class="right"><span class="eta sched">${fmtEta(Math.max(0, d.t - nowSec))}</span></span></div></li>`).join("")
    : `<li class="empty">${cached?.error ? t("Unir timetable unavailable right now ({error})", { error: esc(cached.error) }) : cached ? t("No more Unir departures today.") : t("Loading timetable…")}</li>`;
  const fav = state.favs.has(s.id);
  return `
    <div class="titlebar"><h1><span class="unir-u" aria-hidden="true">U</span>${esc(s.name)}</h1>
      <button class="star ${fav ? "on" : ""}" data-act="fav" data-id="${esc(s.id)}" aria-label="${fav ? t("Remove from favourites") : t("Add to favourites")}">${STAR_SVG}</button></div>
    <div class="meta">${t("Unir stop {code}", { code: esc(s.code) })}${s.zone ? t(" · zone {zone}", { zone: esc(s.zone) }) : ""}</div>
    ${state.me ? `<div class="meta" style="margin-top:4px">${t(state.me.manual ? "{walk} from your spot" : "{walk} from you", { walk: walkInfo(s) })}</div>` : ""}
    ${unirLines(s)}
    <h2>${t("Next departures · timetable")}</h2>
    <ul class="card list">${rows}</ul>
    <div class="actions">
      <a class="btn" href="${trip.tripHash({ from: "me", to: stopPlace(s) })}">${ROUTE_SVG} ${t("Directions to here")}</a>
      <a class="btn ghost mapbtn" href="#/map?stop=${encodeURIComponent(s.id)}">${t("Show on map")}</a></div>
    <p class="note">${t("Unir times are from the published timetable (AMP, paragens.amp.pt); Unir has no live bus positions. The trip planner covers STCP, Metro and trains only.")}</p>`;
}

// ---------- views ----------
const views = {
  near() {
    const favs = [...state.favs].map((id) => state.stopById.get(id)).filter(Boolean);
    const favHtml = favs.length ? `<h2>${t("Favourite stops")}</h2><ul class="card list">${favs.map((f) => stopRow(f)).join("")}</ul>` : "";
    if (!state.me) {
      return homeAsk() + `<div class="card hero">
        <p>${t("See what's leaving from the stops around you.")}</p>
        <button class="btn" data-act="locate">${t("Use my location")}</button>
        <a class="link" href="#/place">${t("or type an address")}</a>
        ${state.geoNote ? `<p class="note">${esc(geoNoteText())}</p>` : ""}</div>` + favHtml;
    }
    const where = state.me.manual
      ? t("Near {place}", { place: esc(state.me.label && state.me.label !== "picked on map" ? state.me.label : t("the spot you picked")) })
      : t("Near you");
    const nowSec = secondsOfDay(new Date());
    const rows = nearRows();
    const near = groupByName([...nearestStops(state.stops, state.me.lat, state.me.lon, { limit: 12, maxMeters: 900 }),
      ...nearestStops(state.unirStops, state.me.lat, state.me.lon, { limit: 4, maxMeters: 900 })]
      .sort((a, b) => a.meters - b.meters), norm, (a, b) => haversine(a.lat, a.lon, b.lat, b.lon)).slice(0, 6);
    return homeAsk() + `
      <div class="locbar"><span>${ctx_PIN()} ${where}</span><a href="#/place">${t("Change")}</a></div>
      ${state.geoNote ? `<p class="note">${esc(geoNoteText())}</p>` : ""}
      <h2>${t("Next departures near you")}</h2>
      ${rows === null ? `<div class="skeleton"></div>` : rows.length ? `<ul class="card list">${rows.map((g) => boardRow(g, nowSec)).join("")}</ul>`
        : `<div class="card empty">${t("No departures from stops within 600 m in the next hours.")}</div>`}
      ${favHtml}
      <h2>${t("Closest stops")}</h2>
      ${near.length ? `<ul class="card list">${near.map((g) => stopRow(g.stops[0], g.stops)).join("")}</ul>`
        : `<div class="card empty">${t("No STCP, Metro, Unir or train stops within 900 m of this location.")}</div>`}
      <p class="note">${LIVE_()} ${t("= live (bus GPS). Other times are from the timetable.")}</p>`;
  },

  lines() {
    const counts = new Map();
    for (const b of state.buses) if (ago(b.ts) <= STALE_SEC) counts.set(rid(b.route), (counts.get(rid(b.route)) || 0) + 1);
    const cell = (r) => {
      const n = counts.get(r.id) || 0;
      return `<a class="linecell" href="#/line/${encodeURIComponent(r.id)}">${badge(r.id)}
        <span class="grow"><div class="sub">${esc(r.long)}</div>${n ? `<div class="sub">${LIVE_()}<b>${t("{n} live", { n })}</b></div>` : ""}</span></a>`;
    };
    const buses = state.routeList.filter((r) => r.mode === "bus" && !r.op && !r.approx);
    const metrobus = state.routeList.filter((r) => r.approx);
    const dts = state.routeList.filter((r) => r.op === "DTS");
    const metro = state.routeList.filter((r) => r.mode === "metro");
    const trains = state.routeList.filter((r) => r.mode === "train");
    return `${metro.length ? `<h2><span class="metro-m small" aria-hidden="true">M</span> Metro</h2><div class="linegrid">${metro.map(cell).join("")}</div>` : ""}
      ${trains.length ? `<h2><span class="train-t small" aria-hidden="true">${TRAIN_SVG}</span> ${t("CP trains")}</h2>
      <p class="note">${t("Timetable only: CP Porto urban lines and regional trains.")}</p>
      <div class="linegrid">${trains.map(cell).join("")}</div>` : ""}
      ${metrobus.length ? `<h2>Metrobus</h2><p class="note">${t("Metrobus times are approximate: Metro do Porto publishes only the frequency.")}</p><div class="linegrid">${metrobus.map(cell).join("")}</div>` : ""}
      <h2>${t("STCP buses")}</h2><div class="linegrid">${buses.map(cell).join("")}</div>
      ${dts.length ? `<h2>${t("DTS buses (Douro, Tâmega e Sousa)")}</h2><p class="note">${t("Timetable only: Felgueiras, Amarante, Penafiel, Paredes, Lousada and the rest of Tâmega e Sousa.")}</p>
      <div class="linegrid">${dts.map(cell).join("")}</div>` : ""}
      ${state.unirLines?.length ? `<h2><span class="unir-u small" aria-hidden="true">U</span> ${t("Unir buses")}</h2>
      <p class="note">${t("Timetable only: open a stop to see when the bus passes.")}</p>
      <div class="linegrid">${state.unirLines.map((r) => `<a class="linecell" href="#/line/${encodeURIComponent(r.id)}">${badge(r.id)}
        <span class="grow"><div class="sub">${tn(r.stops.length, "{n} stop", "{n} stops")}</div></span></a>`).join("")}</div>` : ""}`;
  },

  stop(id) {
    const s = state.stopById.get(id);
    if (!s) return `<div class="empty">${t("Unknown stop.")}</div>`;
    if (s.mode === "metro" || s.mode === "train") return metroStop(s);
    if (s.mode === "unir") return unirStop(s);
    const group = sameStop(s); // both sides of the street
    const nowSec = secondsOfDay(new Date());
    const live = group.flatMap((x) => arrivalsFor(x.id, 20)).filter((a) => a.age <= STALE_SEC * 2)
      .map((a) => ({ route: rid(a.bus.route), head: a.pattern.h, t: nowSec + a.eta, busId: a.bus.id }));
    const sched = stcpSched(group);
    const deps = sched === null && !live.length ? null : mergeDepartures(live, sched || [], rid).filter((d) => d.t >= nowSec - 60).slice(0, 14);
    const fav = state.favs.has(id);
    return `
      <div class="titlebar"><h1>${esc(s.name)}</h1>
        <button class="star ${fav ? "on" : ""}" data-act="fav" data-id="${esc(id)}" aria-label="${fav ? t("Remove from favourites") : t("Add to favourites")}">${STAR_SVG}</button></div>
      <div class="meta">${state.me ? walkInfo(s) : s.routes.every((r) => routeOf(r)?.approx) ? t("Metrobus stop") : s.routes.every((r) => routeOf(r)?.op === "DTS") ? t("DTS stop (Douro, Tâmega e Sousa)") : t("STCP stop")}${s.zone ? t(" · zone {zone}", { zone: esc(s.zone) }) : ""}</div>
      ${lineChips(group.flatMap((x) => x.routes), 12)}
      <h2>${t("Next departures")}</h2>
      <ul class="card list">${deps === null ? `<li class="empty">${t("Loading timetable…")}</li>` : deps.length ? deps.map((d) => `
        <li><a class="row" href="${d.busId ? `#/bus/${encodeURIComponent(d.busId)}` : `#/line/${encodeURIComponent(d.route)}`}">${badge(d.route)}
          <span class="grow"><div class="title">→ ${esc(d.head)}</div><div class="sub">${d.live ? t("live") : `${approxMark(d)}${trip.clock(d.t)}`}</div></span>
          <span class="right">${depTime(d, nowSec)}</span></a></li>`).join("") : `<li class="empty">${t("No more departures today.")}</li>`}</ul>
      <div class="actions">
        <a class="btn" href="${trip.tripHash({ from: "me", to: `stop:${id}` })}">${ROUTE_SVG} ${t("Directions to here")}</a>
        <a class="btn ghost mapbtn" href="#/map?stop=${encodeURIComponent(id)}">${t("Show on map")}</a></div>
      <p class="note">${LIVE_()} ${t("= live (bus GPS). Other times are from the timetable.")}</p>
      ${group.some((x) => x.routes.some((r) => routeOf(r)?.approx)) ? `<p class="note">${t("Metrobus times are approximate: Metro do Porto publishes only the frequency.")}</p>` : ""}`;
  },

  line(id, dirArg) {
    const r = routeOf(id);
    if (!r) return `<div class="empty">${t("Unknown line.")}</div>`;
    if (r.mode === "unir") return unirLine(r, dirArg);
    const pats = state.patternsByRoute.get(r.id) || [];
    const main = {}; // most frequent pattern per direction
    for (const p of pats) if (!main[p.d] || p.n > main[p.d].n) main[p.d] = p;
    const dirs = Object.keys(main).map(Number).sort();
    if (!dirs.length) return `<div class="empty">${t("No route data for this line.")}</div>`;
    const buses = r.mode === "bus" ? busesOn(r.id) : [];
    // default to the direction with the most live buses
    const liveDir = dirs.map((d) => [d, buses.filter((b) => b.dir === d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const dir = dirArg !== undefined && dirs.includes(Number(dirArg)) ? Number(dirArg) : liveDir;
    const p = main[dir];

    // place each bus of this direction between two stops of the main pattern
    const byIdx = new Map();
    for (const b of buses) {
      if (b.dir != null && dirs.length > 1 && b.dir !== dir) continue;
      const pr = project(p, b.lat, b.lon);
      if (pr.off > 120) continue;
      let i = 0;
      while (i < p.stops.length - 1 && p.stops[i + 1][1] <= pr.along) i++;
      if (!byIdx.has(i)) byIdx.set(i, []);
      byIdx.get(i).push({ b, along: pr.along });
    }

    const strip = p.stops.map(([sid], i) => {
      const s = state.stopById.get(sid);
      const here = (byIdx.get(i) || []).sort((a, b) => a.along - b.along).map(({ b }) =>
        `<li class="bus"><span class="pin">${BUS_SVG}</span><a href="#/bus/${encodeURIComponent(b.id)}">${busName(b) ? t("Bus {id} · {ago}", { id: esc(busName(b)), ago: fmtAgo(ago(b.ts)) }) : t("Bus · {ago}", { ago: fmtAgo(ago(b.ts)) })}</a></li>`).join("");
      return `<li class="stop"><a href="#/stop/${encodeURIComponent(sid)}">${esc(s?.name || sid)}</a></li>${here}`;
    }).join("");
    const nHere = [...byIdx.values()].reduce((a, x) => a + x.length, 0);

    return `
      <div class="titlebar"><h1>${badge(r.id)} ${esc(r.long)}</h1></div>
      <div class="meta">${r.mode === "metro" ? (liveTrains(r.id).length ? tn(liveTrains(r.id).length, "Metro do Porto · {n} train live on this line", "Metro do Porto · {n} trains live on this line") : t("Metro do Porto · timetable only (no live positions)")) : r.mode === "train" ? t("CP · timetable only (no live positions)") : r.approx ? t("Metrobus · approximate times (Metro do Porto publishes only the frequency)") : r.op === "DTS" ? t("DTS (Douro, Tâmega e Sousa) · timetable only (no live positions)") : tn(buses.length, "{n} bus live on this line · {k} in this direction", "{n} buses live on this line · {k} in this direction", { k: nHere })}</div>
      ${dirs.length > 1 ? `<div class="seg">${dirs.map((d) =>
        `<button class="${d === dir ? "on" : ""}" data-act="dir" data-href="#/line/${encodeURIComponent(r.id)}/${d}">→ ${esc(main[d].h)}</button>`).join("")}</div>` : ""}
      <h2>${t("Towards {head}", { head: esc(p.h) })}</h2>
      <div class="card"><ul class="strip" style="--c:${esc(r.color)}">${strip}</ul></div>
      <div class="actions"><a class="btn ghost mapbtn" href="#/map?line=${encodeURIComponent(r.id)}">${t("Show on map")}</a></div>`;
  },

  bus(id) {
    const b = state.buses.find((x) => x.id === id);
    if (!b) return `<div class="empty">${t("Bus {id} is not reporting right now.", { id: esc(id) })}</div>`;
    const age = ago(b.ts);
    const m = b.matches[0];
    const next = m ? nextStops(m, 8, age) : [];
    return `
      <div class="titlebar"><h1>${badge(b.route)} ${m ? `→ ${esc(m.p.h)}` : ""}</h1></div>
      <div class="meta">${busName(b) ? `${t("Bus {id}", { id: esc(busName(b)) })} · ` : ""}${b.speed != null ? `${Math.round(b.speed)} km/h · ` : ""}${t("position {ago}", { ago: fmtAgo(age) })}</div>
      <h2>${t("Next stops")}</h2>
      <ul class="card list">${next.length ? next.map((n) => {
        const s = state.stopById.get(n.id);
        return `<li><a class="row" href="#/stop/${encodeURIComponent(n.id)}"><span class="grow"><div class="title">${esc(s?.name || n.id)}</div><div class="sub">${fmtDist(n.meters)}</div></span><span class="right eta ${n.eta < 60 ? "now" : ""}">${fmtEta(n.eta)}</span></a></li>`;
      }).join("") : `<li class="empty">${t("Couldn't place this bus on its route.")}</li>`}</ul>
      <div class="actions">
        <a class="btn ghost" href="#/line/${encodeURIComponent(rid(b.route))}${m ? `/${m.p.d}` : ""}">${t("Line {line}", { line: esc(routeLabel(b.route)) })}</a>
        <a class="btn ghost mapbtn" href="#/map?bus=${encodeURIComponent(b.id)}">${t("Show on map")}</a></div>`;
  },

  search(q) {
    const n = norm(q.replace(/^(linha|line)\s+/i, ""));
    const routes = [...state.routeList, ...(state.unirLines || [])].filter((r) => norm(r.short).startsWith(n) || norm(r.long).includes(n)).slice(0, 8);
    const stops = n.length < 2 ? [] : [...state.stops, ...state.unirStops]
      .filter((s) => norm(s.name).includes(n) || norm(s.code || "").startsWith(n))
      .sort((a, b) => (norm(a.name).startsWith(n) ? 0 : 1) - (norm(b.name).startsWith(n) ? 0 : 1) || (a.mode === "unir") - (b.mode === "unir"))
      .slice(0, 12);
    const places = placesSection(q);
    if (!routes.length && !stops.length && !places) return `<div class="empty">${t("Nothing matches “{q}”.", { q: esc(q) })}</div>`;
    return `${routes.length ? `<h2>${t("Lines")}</h2><ul class="card list">${routes.map((r) => `
        <li><a class="row" href="#/line/${encodeURIComponent(r.id)}">${badge(r.id)}<span class="grow"><div class="title">${esc(r.long)}</div>${busesOn(r.id).length ? `<div class="sub">${LIVE_()}${t("{n} live", { n: busesOn(r.id).length })}</div>` : ""}</span></a></li>`).join("")}</ul>` : ""}
      ${stops.length ? `<h2>${t("Stops")}</h2><ul class="card list">${stops.map((s) => stopRow(s)).join("")}</ul>` : ""}
      ${places}`;
  },

  place() {
    const recents = store.get("recentPlaces", []);
    return `
      <h1>${t("Set your location")}</h1>
      <p class="meta">${t("Type a street, address or place. We'll show buses near it.")}</p>
      <label class="search addr">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 1 7 7c0 5.2-7 13-7 13S5 14.2 5 9a7 7 0 0 1 7-7Zm0 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z"/></svg>
        <input id="addr" type="search" placeholder="${t("e.g. Rua de Santa Catarina 100")}" autocomplete="street-address" enterkeyhint="search" aria-label="${t("Address")}" />
      </label>
      <div id="addr-results"></div>
      <div class="actions">
        <button class="btn ghost" data-act="locate">${t("Use GPS")}</button>
        <a class="btn ghost" href="#/map?pick=1">${t("Pick on map")}</a>
      </div>
      ${state.geoNote ? `<p class="note">${esc(geoNoteText())}</p>` : ""}
      ${recents.length ? `<h2>${t("Recent places")} <a href="#" data-act="clear-recents" class="h2link">${t("clear")}</a></h2>
        <ul class="card list">${recents.map(placeRow).join("")}</ul>` : ""}`;
  },
};

const trip = createTrip({
  state, store, API, esc, badge, routeOf, rid, routeColor, routeLabel, fmtDist, get LIVE() { return LIVE_(); }, PIN_SVG, TRAIN_SVG, norm, STALE_SEC,
  geocode, arrivalsFor, locate: () => locate(), render: (o) => render(o),
});
const ask = createAsk({
  state, esc, badge, API, places: trip.places,
  tools: createAgentTools({ state, trip, arrivalsFor, geocode, routeOf, rid, norm, STALE_SEC, unir, places: placesNear }),
});

// ---------- router ----------
function parseHash() {
  const [path, qs] = location.hash.replace(/^#/, "").split("?");
  const parts = (path || "/").split("/").filter(Boolean).map(decodeURIComponent);
  return { name: parts[0] || "near", args: parts.slice(1), params: new URLSearchParams(qs || "") };
}

const desktop = matchMedia("(min-width: 900px)");
desktop.addEventListener("change", () => render());

// what the map should focus on for the current page (desktop shows both)
function mapParamsFor(name, args, params) {
  if (name === "trip" && args[0] !== "pick") {
    const p = new URLSearchParams(params);
    p.set("trip", /^\d+$/.test(args[0] || "") ? args[0] : "0");
    return p;
  }
  if (name === "stop") return new URLSearchParams({ stop: args[0] });
  if (name === "line") return new URLSearchParams({ line: args[0] });
  if (name === "bus") return new URLSearchParams({ bus: args[0] });
  return params;
}

let lastKey = "";
function render({ keepScroll = false } = {}) {
  if (!state.routes.size) return;
  const { name, args, params } = parseHash();
  const tab = name === "map" ? (params.get("trip") ? "trip" : "map") : name === "trip" ? "trip" : name === "ask" ? "ask" : name === "lines" || name === "line" ? "lines" : "near";
  document.querySelectorAll(".tabs a").forEach((a) => {
    const on = a.dataset.tab === tab || (desktop.matches && tab === "map" && a.dataset.tab === "near");
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  $("back").hidden = !(["stop", "line", "bus", "place"].includes(name) || (name === "trip" && args.length));
  // home and Ask have their own box: one place to type per screen
  const noSearch = name === "near" || name === "ask";
  document.querySelector(".toprow .search").hidden = noSearch;
  document.querySelector(".toprow").hidden = noSearch && $("back").hidden;
  if (noSearch && state.query) { state.query = ""; $("q").value = ""; }

  const mapOnly = !desktop.matches && name === "map" && !state.query;
  $("map").hidden = !(mapOnly || desktop.matches);
  $("view").hidden = mapOnly;
  if (state.lastUpdate && !params.get("pick")) setStatus();
  if (!$("map").hidden) showMap(mapParamsFor(name, args, params));
  if (mapOnly) return;

  const view = $("view");
  // the Ask page updates itself (see ask.js refresh): live refreshes leave it alone
  if (keepScroll && name === "ask" && !state.query && $("ask-log")) return;
  // don't wipe what the user is typing or choosing
  const active = document.activeElement;
  if (keepScroll && view.contains(active) && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
  if (keepScroll && !state.query && view.querySelector("#addr, #pick-q, #save-form") && (name === "place" || name === "trip")) return;
  const key = location.hash + "|" + state.query;
  const scroll = keepScroll && key === lastKey ? view.scrollTop : 0;
  lastKey = key;
  const page = state.query ? views.search(state.query) : pageFor(name, args, params);
  view.innerHTML = `<div class="wrap">${page}</div>`;
  view.scrollTop = scroll;
  if (name === "ask" && !state.query) ask.mounted();
  // on a line page, jump to the first live bus
  if (!scroll && name === "line" && !state.query) view.querySelector(".strip .bus")?.scrollIntoView({ block: "center" });
  if (name === "place" && !state.query) $("addr")?.focus();
}
function pageFor(name, args, params) {
  if (name === "ask") return ask.view();
  if (name === "trip") {
    if (args[0] === "pick") return trip.views.tripPick(args[1] || "to", params);
    if (/^\d+$/.test(args[0] || "")) return trip.views.tripDetail(args[0], params);
    return trip.views.trip(params);
  }
  if (name === "map" && params.get("trip")) return trip.views.tripDetail(params.get("trip"), params);
  return (views[name === "map" ? "near" : name] || views.near)(...args);
}
window.addEventListener("hashchange", () => { state.query = ""; $("q").value = ""; render(); });

// ---------- language (PT | EN) ----------
function applyLangStatic() {
  const pt = getLang() === "pt";
  document.querySelectorAll("[data-t]").forEach((el) => { el.textContent = t(el.dataset.t); });
  $("q").placeholder = t("Search line or stop");
  $("q").setAttribute("aria-label", t("Search line or stop"));
  $("back").setAttribute("aria-label", t("Back"));
  document.querySelector(".tabs")?.setAttribute("aria-label", t("Sections"));
  const b = $("lang");
  b.setAttribute("aria-label", pt ? t("Switch to English") : t("Switch to Portuguese"));
  b.querySelectorAll("[data-l]").forEach((s) => s.classList.toggle("on", s.dataset.l === getLang()));
  if (sharingBtn) { sharingBtn.title = t("Bikes & scooters"); sharingBtn.setAttribute("aria-label", t("Show bike and scooter sharing spots")); }
}
$("lang").onclick = () => setLang(getLang() === "pt" ? "en" : "pt");
onLang(() => { applyLangStatic(); if (state.lastUpdate) setStatus(); lastKey = ""; render(); });

$("back").onclick = () => (history.length > 1 ? history.back() : (location.hash = "#/"));
let searchTimer;
$("q").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { state.query = $("q").value.trim(); render(); }, 120);
});
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    clearTimeout(searchTimer); state.query = $("q").value.trim(); render();
    const first = $("view").querySelector("a.row");
    if (first) { $("q").blur(); location.hash = first.getAttribute("href"); }
  }
  if (e.key === "Escape") { $("q").value = ""; state.query = ""; render(); }
});

$("view").addEventListener("click", (e) => {
  const el = e.target.closest("[data-act], [data-icon]");
  if (!el) return;
  e.preventDefault();
  if (ask.onClick(e)) return;
  if (trip.onClick(e)) return;
  const act = el.dataset.act;
  if (act === "home-ask") { askFromHome(el.dataset.q); return; }
  if (act === "locate") locate();
  if (act === "place") choosePlace({ lat: +el.dataset.lat, lon: +el.dataset.lon, name: el.dataset.name, sub: el.dataset.sub });
  if (act === "clear-recents") { store.set("recentPlaces", []); render(); }
  if (act === "dir") location.replace(el.dataset.href);
  if (act === "fav") {
    const id = el.dataset.id;
    if (state.favs.has(id)) state.favs.delete(id); else state.favs.add(id);
    store.set("favStops", [...state.favs]);
    render({ keepScroll: true });
  }
});

$("view").addEventListener("change", (e) => trip.onChange(e));
// typing a line number or stop name in the home box: show them right away
function homeMatches(q) {
  const n = norm(q.trim().replace(/^(linha|line)\s+/i, ""));
  if (!n || q.length > 40) return "";
  const routes = [...state.routeList, ...(state.unirLines || [])].filter((r) => norm(r.short) === n || (n.length >= 3 && norm(r.short).startsWith(n))).slice(0, 2);
  const seen = new Set();
  const MODE = { metro: 0, train: 0, bus: 1, unir: 2 };
  const rank = (s) => (norm(s.name) === n ? 0 : norm(s.name).startsWith(n) ? 3 : 6) + (MODE[s.mode] ?? 2);
  const stops = n.length < 3 ? [] : [...state.stops, ...state.unirStops]
    .filter((s) => norm(s.name).includes(n))
    .sort((a, b) => rank(a) - rank(b))
    .filter((s) => { const k = `${norm(s.name)}|${s.mode}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 3);
  if (!routes.length && !stops.length) return "";
  return `<ul class="card list matches">${routes.map((r) => `<li><a class="row" href="#/line/${encodeURIComponent(r.id)}">${badge(r.id)}<span class="grow"><div class="title">${esc(r.long)}</div></span></a></li>`).join("")}
    ${stops.map((s) => `<li><a class="row" href="#/stop/${encodeURIComponent(s.id)}">${kindIcon(s)}<span class="grow"><div class="title">${esc(s.name)}</div><div class="sub">${kindName(s)}</div></span></a></li>`).join("")}</ul>`;
}
function askFromHome(q) {
  q = String(q || "").trim();
  if (!q) return;
  location.hash = "#/ask";
  ask.ask(q);
}
$("view").addEventListener("submit", (e) => {
  if (e.target.id === "home-ask") { e.preventDefault(); askFromHome($("home-ask-input")?.value); return; }
  if (!ask.onSubmit(e)) trip.onSubmit(e);
});
let addrTimer;
$("view").addEventListener("input", (e) => {
  if (e.target.id === "home-ask-input") { $("home-matches").innerHTML = homeMatches(e.target.value); return; }
  if (ask.onInput(e) || trip.onInput(e)) return;
  if (e.target.id !== "addr") return;
  clearTimeout(addrTimer);
  const q = e.target.value;
  const out = $("addr-results");
  if (q.trim().length < 3) { out.innerHTML = ""; return; }
  addrTimer = setTimeout(async () => {
    out.innerHTML = `<div class="card empty">${t("Searching…")}</div>`;
    try {
      const list = await geocode(q);
      if ($("addr")?.value !== q) return;
      out.innerHTML = list.length
        ? `<ul class="card list">${list.map(placeRow).join("")}</ul>`
        : `<div class="card empty">${t("No addresses found in the Porto area for “{q}”.", { q: esc(q) })}</div>`;
    } catch (err) {
      if (err.name !== "AbortError") out.innerHTML = `<div class="card empty">${t("Address search unavailable right now.")}</div>`;
    }
  }, 300);
});
$("view").addEventListener("keydown", (e) => {
  if (e.target.id === "addr" && e.key === "Enter") $("addr-results").querySelector("[data-act=place]")?.click();
});

// ---------- location ----------
// state.geoNote is { k: English text, v: values } so it follows the language switch
const geoNoteText = () => (typeof state.geoNote === "string" ? state.geoNote : t(state.geoNote.k, state.geoNote.v));
function locate() {
  if (!navigator.geolocation) { state.geoNote = { k: "This browser can't share your location." }; render(); return; }
  setStatus(t("Finding your location…"));
  navigator.geolocation.getCurrentPosition((pos) => {
    const { latitude: lat, longitude: lon, accuracy } = pos.coords;
    const fromPorto = haversine(lat, lon, PORTO[0], PORTO[1]);
    setStatus();
    if (fromPorto > MAX_FROM_PORTO) {
      state.geoNote = { k: "Your device reports a position {km} km from Porto (±{acc}). Without GPS, browsers guess from your IP address, which often points to Lisbon. Enter your address or pick your spot on the map instead.", v: { km: Math.round(fromPorto / 1000), acc: fmtDist(accuracy) } };
      render();
      return;
    }
    state.geoNote = accuracy > BAD_ACCURACY
      ? { k: "Your location is rough (±{acc}), probably guessed from your network. Enter your address for better results.", v: { acc: fmtDist(accuracy) } }
      : null;
    state.me = { lat, lon, accuracy, manual: false };
    store.set("manualLoc", null);
    if (parseHash().name === "place") location.hash = "#/"; else render();
  }, (err) => {
    setStatus();
    state.geoNote = err.code === 1
      ? { k: "Location permission was denied. You can enter your address instead." }
      : { k: "Couldn't get your location ({error}).", v: { error: err.message } };
    render();
  }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 15000 });
}

function setManualLocation(lat, lon, label) {
  state.me = { lat, lon, accuracy: 0, manual: true, label };
  state.geoNote = null;
  store.set("manualLoc", state.me);
}

// ---------- map (secondary view) ----------
let map, busLayer, overlay, meLayer, stopsLayer, metroLayer, trainLayer, sharingLayer, sharingBtn;
function initMap() {
  map = L.map("map", { zoomControl: false, preferCanvas: true }).setView(PORTO, 13);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> · Data: STCP / Metro do Porto / Porto Digital / AMP (Unir) / CP / DTS',
  }).addTo(map);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  overlay = L.layerGroup().addTo(map);
  stopsLayer = L.layerGroup();
  busLayer = L.layerGroup().addTo(map);
  meLayer = L.layerGroup().addTo(map);
  const renderer = L.canvas({ padding: 0.3 });
  metroLayer = L.layerGroup();
  trainLayer = L.layerGroup();
  for (const s of state.stops) {
    if (s.mode === "train") {
      L.circleMarker([s.lat, s.lon], { radius: 5, color: "#1e293b", weight: 2.5, fillColor: "#fff", fillOpacity: 1 })
        .bindTooltip(`${t("Train")} · ${s.name}`).on("click", (e) => { L.DomEvent.stop(e); onMapStop(s); }).addTo(trainLayer);
      continue;
    }
    if (s.mode === "metro") {
      L.circleMarker([s.lat, s.lon], { radius: 6, color: "#fff", weight: 2.5, fillColor: routeColor(s.routes[0]), fillOpacity: 1 })
        .bindTooltip(`Metro · ${s.name}`).on("click", (e) => { L.DomEvent.stop(e); onMapStop(s); }).addTo(metroLayer);
      continue;
    }
    L.circleMarker([s.lat, s.lon], { renderer, radius: 4, color: "#fff", weight: 1.5, fillColor: "#475569", fillOpacity: 1 })
      .bindTooltip(s.name).on("click", (e) => { L.DomEvent.stop(e); onMapStop(s); }).addTo(stopsLayer);
  }
  if (state.unirStops.length) addUnirMarkers();
  sharingLayer = L.layerGroup();
  addSharingControl();
  map.on("zoomend", () => { syncStopsLayer(); syncVehicles(); });
  map.on("click", (e) => {
    const pick = parseHash().params.get("pick");
    const { lat, lng } = e.latlng;
    if (pick && trip.onMapPick(pick, encodePlace({ kind: "ll", lat, lon: lng, label: "Dropped pin" }))) return;
    if (pick) { setManualLocation(lat, lng, "picked on map"); location.hash = "#/"; return; }
    const place = encodePlace({ kind: "ll", lat, lon: lng, label: "Dropped pin" });
    L.popup({ className: "dir-popup", closeButton: false }).setLatLng(e.latlng).setContent(`
      <div class="dir-pop">
        <a class="btn" href="${trip.tripHash({ from: "me", to: place })}">${t("Directions to here")}</a>
        <a class="btn ghost" href="${trip.tripHash({ from: place, to: "" })}">${t("Directions from here")}</a>
      </div>`).openOn(map);
  });
}
let unirMarkersAdded = false;
function addUnirMarkers() {
  if (unirMarkersAdded) return;
  unirMarkersAdded = true;
  const renderer = L.canvas({ padding: 0.3 });
  for (const s of state.unirStops) {
    L.circleMarker([s.lat, s.lon], { renderer, radius: 4, color: "#fff", weight: 1.5, fillColor: UNIR_COLOR, fillOpacity: 1 })
      .bindTooltip(`Unir · ${s.name}`).on("click", (e) => { L.DomEvent.stop(e); onMapStop(s); }).addTo(stopsLayer);
  }
}
function onMapStop(s) {
  const pick = parseHash().params.get("pick");
  if (pick && trip.onMapPick(pick, stopPlace(s))) return;
  if (pick) { setManualLocation(s.lat, s.lon, s.name); location.hash = "#/"; return; }
  location.hash = `#/stop/${encodeURIComponent(s.id)}`;
}
function syncStopsLayer() {
  const show = map.getZoom() >= 15;
  if (show !== map.hasLayer(stopsLayer)) { if (show) map.addLayer(stopsLayer); else map.removeLayer(stopsLayer); }
  const showMetro = map.getZoom() >= 12;
  if (showMetro !== map.hasLayer(metroLayer)) { if (showMetro) map.addLayer(metroLayer); else map.removeLayer(metroLayer); }
  const showTrain = map.getZoom() >= 11;
  if (showTrain !== map.hasLayer(trainLayer)) { if (showTrain) map.addLayer(trainLayer); else map.removeLayer(trainLayer); }
}

// ---------- bike & scooter sharing spots (live, from Porto's urban platform) ----------
const SCOOTER_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.8 17a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0Zm14 0a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 0 1 5.6 0ZM14 4h3l2.4 9.6A3.8 3.8 0 0 0 15.3 17H8.8a3.8 3.8 0 0 0-1-2.3l5.4-4.5L14 4Z"/></svg>';
const sharingPoller = createPoller({ load: () => (document.hidden ? Promise.resolve() : loadSharing()), interval: 60000, retry: 8000 });
function addSharingControl() {
  const Ctl = L.Control.extend({
    options: { position: "bottomright" },
    onAdd() {
      sharingBtn = L.DomUtil.create("button", "sharing-toggle");
      sharingBtn.type = "button";
      sharingBtn.innerHTML = SCOOTER_SVG;
      sharingBtn.title = t("Bikes & scooters");
      sharingBtn.setAttribute("aria-label", t("Show bike and scooter sharing spots"));
      L.DomEvent.disableClickPropagation(sharingBtn);
      L.DomEvent.on(sharingBtn, "click", () => setSharing(!store.get("sharingOn", false)));
      return sharingBtn;
    },
  });
  map.addControl(new Ctl());
  setSharing(store.get("sharingOn", false));
}
function setSharing(on) {
  store.set("sharingOn", on);
  sharingBtn.classList.toggle("on", on);
  sharingBtn.setAttribute("aria-pressed", on);
  sharingPoller.stop();
  if (!on) { map.removeLayer(sharingLayer); return; }
  map.addLayer(sharingLayer);
  sharingPoller.start(); // every minute; retries sooner with back-off while the source is down
}
async function loadSharing() {
  try {
    const r = await fetch(`${API}/api/sharing`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { spots } = await r.json();
    sharingLayer.clearLayers();
    for (const s of spots) {
      const icon = L.divIcon({ className: "", iconSize: [26, 26],
        html: `<div class="sharing-spot ${s.vehicles ? "" : "empty"}">${s.vehicles}</div>` });
      sharingLayer.addLayer(L.marker([s.lat, s.lon], { icon, keyboard: false })
        .bindTooltip(`${esc(s.name)}<br>${esc(tn(s.vehicles, "{n} bike/scooter parked", "{n} bikes/scooters parked"))}`, { direction: "top" }));
    }
  } catch (e) {
    // keep the last spots shown; the poller tries again soon
    setStatus(t("Bike & scooter spots unavailable right now ({error}), retrying…", { error: e.message }), true);
    throw e;
  }
}

let lastMapKey = null;
function showMap(params) {
  if (!map) initMap();
  map.invalidateSize();
  const line = params.get("line"), stopId = params.get("stop"), busId = params.get("bus"), pick = params.get("pick");
  const mk = params.toString() + (state.me ? `|${state.me.lat},${state.me.lon}` : "");
  const first = lastMapKey !== mk;
  lastMapKey = mk;
  if (pick) setStatus(pick.startsWith("trip-") ? t(pick === "trip-from" ? "Tap the map or a stop to choose the start" : pick === "trip-to" ? "Tap the map or a stop to choose the destination" : "Tap the map or a stop to choose a place") : t("Tap the map or a stop to set your location"));

  overlay.clearLayers();
  const tripN = params.get("trip");
  let tripPts = null;
  if (tripN != null) tripPts = trip.drawOnMap(L, overlay, tripN, params);
  if (tripN != null && !tripPts) lastMapKey = null; // still planning: fit the view once it's drawn
  if (line) {
    for (const p of state.patternsByRoute.get(rid(line)) || []) {
      overlay.addLayer(L.polyline(p.pts, { color: routeColor(line), weight: 5, opacity: 0.7 }));
    }
  }
  if (stopId && state.stopById.get(stopId)) {
    const s = state.stopById.get(stopId);
    overlay.addLayer(L.circleMarker([s.lat, s.lon], { radius: 10, color: "#2563eb", weight: 3, fillOpacity: 0.15 })
      .bindTooltip(s.name, { permanent: true, direction: "top", offset: [0, -8] }));
  }

  // Live vehicles: line-number pills with a heading arrow, dots when zoomed out
  lastVehicles = { line, list: liveVehicles(line), selected: busId };
  syncVehicles();

  meLayer.clearLayers();
  if (state.me) {
    meLayer.addLayer(L.marker([state.me.lat, state.me.lon], {
      icon: L.divIcon({ className: "", html: '<div class="me-dot"></div>', iconSize: [16, 16] }), interactive: false,
    }));
  }

  if (first) {
    const b = busId && state.buses.find((x) => x.id === busId);
    const s = stopId && state.stopById.get(stopId);
    if (tripPts?.length) map.fitBounds(L.latLngBounds(tripPts), { padding: [30, 30] });
    else if (line && overlay.getLayers().length) map.fitBounds(L.featureGroup(overlay.getLayers()).getBounds(), { padding: [20, 20] });
    else if (s) map.setView([s.lat, s.lon], 17);
    else if (b) map.setView([b.lat, b.lon], 16);
    else if (state.me) map.setView([state.me.lat, state.me.lon], 16);
  }
  syncStopsLayer();
}

// ---------- live vehicle markers ----------
// One Leaflet marker per vehicle, kept across refreshes so it can glide to its
// new position and turn its arrow instead of being redrawn.
const vehMarkers = new Map(); // id -> { m, lat, lon, heading, rot, key, href }
let lastVehicles = { line: null, list: [], selected: null };
const GLIDE_MS = 1000;

/** Everything live on the map, in one shape (optionally one line only). */
function liveVehicles(line = null) {
  const buses = state.buses.map((b) => ({
    id: b.id, route: b.route, lat: b.lat, lon: b.lon, bearing: b.bearing, ts: b.ts, glyph: "bus",
    tip: `${routeLabel(b.route)}${b.matches?.[0] ? ` → ${b.matches[0].p.h}` : ""}`, href: `#/bus/${encodeURIComponent(b.id)}`,
  }));
  const trains = liveTrains().map((x) => ({
    id: `metro:${x.id}`, route: x.route, lat: x.lat, lon: x.lon, bearing: x.bearing, ts: x.ts, glyph: "train",
    tip: `Metro ${routeLabel(x.route)}${x.head ? ` → ${x.head}` : ""}`, href: `#/line/${encodeURIComponent(x.route)}`,
  }));
  return [...buses, ...trains].filter((v) => !line || rid(v.route) === rid(line));
}

// ---------- live Metro trains (Porto Digital MQTT) ----------
const TRAIN_TTL_SEC = 120;
let trainFeed = null, trainRedraw = null;
function liveTrains(route = null) {
  const out = [];
  for (const [id, x] of state.trains) {
    if (ago(x.ts) > TRAIN_TTL_SEC) { state.trains.delete(id); continue; }
    if (!route || x.route === route) out.push(x);
  }
  return out;
}
function startTrainFeed() {
  if (trainFeed || typeof WebSocket === "undefined") return;
  trainFeed = createLiveFeed({
    topic: "/gtfsrt/vp/1/#",
    onVehicle: ({ topic, vehicle }) => {
      const route = metroRouteId(topic?.route || vehicle.route, state.routes);
      const id = topic?.vehicle || vehicle.id;
      if (!route || !id) return;
      state.trains.set(id, { id, route, dir: topic?.dir ?? vehicle.dir, lat: vehicle.lat, lon: vehicle.lon,
        bearing: Number.isFinite(vehicle.bearing) && vehicle.bearing ? vehicle.bearing : null, head: topic?.head || vehicle.head, ts: new Date().toISOString() });
      trainRedraw ??= setTimeout(() => {
        trainRedraw = null;
        if (map && $("map")?.offsetParent !== null) { lastVehicles.list = liveVehicles(lastVehicles.line); syncVehicles(); }
      }, 2000);
    },
  });
}

function glide(e, to) {
  const from = [e.m.getLatLng().lat, e.m.getLatLng().lng];
  const start = performance.now(), run = ++e.run;
  const step = (now) => {
    if (run !== e.run) return;
    const f = Math.min(1, (now - start) / GLIDE_MS);
    e.m.setLatLng(lerpLatLng(from, to, f < 1 ? 1 - (1 - f) ** 3 : 1));
    if (f < 1) requestAnimationFrame(step);
  };
  if (document.hidden) e.m.setLatLng(to); else requestAnimationFrame(step);
}

function syncVehicles() {
  if (!map) return;
  const zoom = map.getZoom(), pill = zoom >= PILL_ZOOM, seen = new Set();
  for (const v of lastVehicles.list) {
    seen.add(v.id);
    let e = vehMarkers.get(v.id);
    if (!e) {
      e = { lat: v.lat, lon: v.lon, heading: null, rot: null, key: "", run: 0 };
      e.m = L.marker([v.lat, v.lon], { keyboard: false, riseOnHover: true })
        .on("click", () => { location.hash = e.href; }).bindTooltip("", { className: "bus-tip", direction: "top", offset: [0, -10] });
      vehMarkers.set(v.id, e);
      busLayer.addLayer(e.m);
    } else if (e.lat !== v.lat || e.lon !== v.lon) {
      const h = bearingBetween(e, v);
      if (h != null) e.heading = h;
      e.lat = v.lat; e.lon = v.lon;
      glide(e, [v.lat, v.lon]);
    }
    if (Number.isFinite(v.bearing)) e.heading = v.bearing;
    e.href = v.href;
    if (e.heading != null) e.rot = e.rot == null ? e.heading : shortestAngle(e.rot, e.heading);
    const r = routeOf(v.route), sel = lastVehicles.selected === v.id, stale = ago(v.ts) > STALE_SEC;
    const key = [pill, routeLabel(v.route), r?.color, r?.text, v.glyph, stale, sel, e.rot != null].join("|");
    if (key !== e.key) {
      e.key = key;
      const ic = vehicleIcon({ label: routeLabel(v.route), color: r?.color, text: r?.text, bearing: e.rot, glyph: v.glyph, zoom, stale, selected: sel });
      e.size = ic.size;
      e.m.setIcon(L.divIcon({ className: "veh-icon", html: ic.html, iconSize: ic.size, iconAnchor: ic.anchor }));
      e.m.setZIndexOffset(sel ? 1000 : pill ? 100 : 0);
    } else if (e.rot != null) {
      const st = e.m.getElement()?.querySelector(".veh-arrow")?.style;
      st?.setProperty("--b", `${Math.round(e.rot)}deg`);
      st?.setProperty("--r", `${arrowRadius(e.size[0], e.size[1], e.rot)}px`);
    }
    e.m.setTooltipContent(esc(v.tip));
  }
  for (const [id, e] of vehMarkers) if (!seen.has(id)) { busLayer.removeLayer(e.m); vehMarkers.delete(id); }
}

// ---------- boot ----------
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshBuses(); });
setInterval(() => { if (!document.hidden) refreshBuses(); }, REFRESH_MS);

(async function boot() {
  applyLangStatic();
  try { await loadStatic(); } catch (e) { setStatus(e.message, true); return; }
  render();
  loadUnir();
  startTrainFeed();
  await refreshBuses();
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("/sw.js").catch(() => {});
})();
