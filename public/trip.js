// Trip planner UI: the Trip tab (#/trip), the place picker (#/trip/pick/…),
// trip details (#/trip/<n>) and drawing a trip on the map.
// Pure logic lives in js/planner.js, js/live.js, js/places.js, js/calendar.js.
import { buildNetwork, plan, planArriveBy, pickSuggestions, departuresAt } from "./js/planner.js";
import { applyLive } from "./js/live.js";
import { serviceDayLayers, secondsOfDay } from "./js/calendar.js";
import { encodePlace, decodePlace, createPlaces } from "./js/places.js";
import { haversine } from "./js/transit.js";
import { t, tn, months } from "./js/i18n.js";

const SVG = {
  walk: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>',
  swap: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 17.01V10h-2v7.01h-3L15 21l4-3.99h-3ZM9 3 5 6.99h3V14h2V6.99h3L9 3Z"/></svg>',
  home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>',
  work: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6V4h-4v2h4ZM4 8v11h16V8H4Zm16-2c1.1 0 2 .9 2 2v11c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V8c0-1.1.9-2 2-2h4V4c0-1.1.9-2 2-2h4c1.1 0 2 .9 2 2v2h4Z"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 17.3-6.2 3.7 1.6-7L2 9.2l7.1-.6L12 2l2.9 6.6 7.1.6-5.4 4.8 1.6 7z"/></svg>',
  gps: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm9 3h-2.1A7 7 0 0 0 13 5.1V3h-2v2.1A7 7 0 0 0 5.1 11H3v2h2.1a7 7 0 0 0 5.9 5.9V21h2v-2.1a7 7 0 0 0 5.9-5.9H21v-2Zm-9 6a5 5 0 1 1 0-10 5 5 0 0 1 0 10Z"/></svg>',
  map: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-6-2-6 2v16l6-2 6 2 6-2V3l-6 2Zm0 2.1v11.8l-6-2V5.1l6 2Z"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16Zm.5-13H11v6l5.2 3.2.8-1.3-4.5-2.7V7Z"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z"/></svg>',
};
const pad = (n) => String(n).padStart(2, "0");
const clock = (sec) => { const s = ((sec % 86400) + 86400) % 86400; return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}`; };
const mins = (sec) => Math.max(1, Math.round(sec / 60));
const fmtDur = (sec) => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)}`; };
const localInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/**
 * ctx: { state, store, API, esc, badge, routeOf, rid, routeColor, fmtDist, LIVE, PIN_SVG, norm,
 *        geocode, arrivalsFor, locate, render, STALE_SEC }
 */
export function createTrip(ctx, hooks = {}) {
  const { state, esc, badge } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());
  const places = createPlaces(ctx.store);
  const tts = new Map();        // dayType -> Promise<tt>
  const nets = new Map();       // layer key -> Promise<Network>
  const readyNets = new Map();  // layer key -> Network (sync access once loaded)
  const loading = new Set();    // layer keys being loaded
  const loadErrors = new Map(); // layer key -> { error, at }: don't retry right away
  const LOAD_RETRY_MS = 30000;
  const ROUGH_M = 1500;         // a GPS fix worse than this is a guess (e.g. from the network)
  let session = null;           // the plan for the current query, kept across live refreshes
  let askedLocation = false;
  let roughOk = false;

  // ---------- query <-> URL ----------
  function readQuery(params) {
    const when = params.get("when") || "now";
    return { from: params.get("from") || "me", to: params.get("to") || "", when };
  }
  function tripHash(q, path = "") {
    const sp = new URLSearchParams();
    sp.set("from", q.from || "me");
    if (q.to) sp.set("to", q.to);
    if (q.when && q.when !== "now") sp.set("when", q.when);
    return `#/trip${path}?${sp}`;
  }
  const currentQuery = () => readQuery(new URLSearchParams(location.hash.split("?")[1] || ""));

  /** { mode: "now"|"dep"|"arr", date: Date } */
  function parseWhen(when) {
    const m = /^(dep|arr):(\d{4}-\d\d-\d\dT\d\d:\d\d)$/.exec(when || "");
    if (!m) return { mode: "now", date: now() };
    const d = new Date(m[2]);
    return Number.isNaN(+d) ? { mode: "now", date: now() } : { mode: m[1], date: d };
  }

  function resolve(str) {
    const p = decodePlace(str, state.stopById);
    if (!p) return null;
    if (p.kind !== "me") return p;
    if (!state.me) return { ...p, pending: true };
    const label = state.me.manual && state.me.label && state.me.label !== "picked on map" ? t("My location ({label})", { label: state.me.label }) : t("My location");
    return { ...p, lat: state.me.lat, lon: state.me.lon, label, rough: !state.me.manual && state.me.accuracy > ROUGH_M };
  }
  const placeLabel = (str) => (str ? (str === "me" && !state.me ? t("My location") : resolve(str)?.label) || t("Unknown place") : "");

  // ---------- data ----------
  const netKey = (date) => serviceDayLayers(date).map((l) => `${l.dayType}${l.offset}`).join("|");
  function loadTT(dayType) {
    if (!tts.has(dayType)) {
      tts.set(dayType, fetch(`${ctx.API}/data/tt-${dayType}.json`).then((r) => {
        if (!r.ok) throw new Error(`Missing /data/tt-${dayType}.json — run "npm run gtfs"`);
        return r.json();
      }).catch((e) => { tts.delete(dayType); throw e; }));
    }
    return tts.get(dayType);
  }
  function loadNet(date) {
    const key = netKey(date);
    if (readyNets.has(key)) return Promise.resolve(readyNets.get(key));
    if (!nets.has(key)) {
      const layers = serviceDayLayers(date);
      nets.set(key, Promise.all(layers.map((l) => loadTT(l.dayType)))
        .then((list) => {
          const n = buildNetwork(state.stops, layers.map((l, i) => ({ tt: list[i], offset: l.offset })));
          readyNets.set(key, n);
          return n;
        })
        .catch((e) => { nets.delete(key); throw e; }));
    }
    return nets.get(key);
  }

  // ---------- planning ----------
  function liveFn(routeId, dir, stopId) {
    return ctx.arrivalsFor(stopId, 40)
      .filter((a) => a.age <= ctx.STALE_SEC && ctx.rid(a.bus.route) === routeId && a.pattern.d === dir)
      .map((a) => ({ eta: a.eta, busId: a.bus.id }));
  }
  const firstTrip = (o) => o.legs.find((l) => l.type === "ride")?.tripId;
  const idOf = (o) => `${o.key}@${o.depart}`; // a scheduled option, stable across live refreshes

  // Plan from scratch: live data drops options whose first bus can't be caught, then re-plans without it.
  function planFresh(base, net, t, record = true) {
    hooks.onPlan?.();
    const isNow = base.when.mode === "now";
    const excl = new Set();
    let raw = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      raw = base.when.mode === "arr"
        ? planArriveBy(net, { from: base.from, to: base.to, arriveBy: t, excludeTrips: excl })
        : plan(net, { from: base.from, to: base.to, depart: t, excludeTrips: excl });
      if (!isNow) break;
      const bad = raw.filter((o) => ["missed", "broken"].includes(applyLive(o, liveFn, t).status));
      if (!bad.length) break;
      for (const o of bad) excl.add(firstTrip(o));
      raw = raw.filter((o) => !bad.includes(o));
    }
    // choose with live times, but keep the scheduled options so later refreshes re-apply live data to the same trips
    const liveOf = new Map(raw.map((o) => [isNow ? applyLive(o, liveFn, t).option : o, o]));
    const picks = pickSuggestions([...liveOf.keys()], { arriveBy: base.when.mode === "arr" })
      .map((s) => ({ label: s.label, raw: liveOf.get(s.option) }));
    if (picks.length && record) places.pushRecent(base.q.from, base.q.to);
    return picks;
  }

  // The same options with the latest live data; null when one of them can no longer be taken.
  function refreshLive(picks, t) {
    const out = [];
    for (const p of picks) {
      const { option, status } = applyLive(p.raw, liveFn, t);
      if (status === "missed" || status === "broken" || option.depart < t - 60) return null;
      out.push({ label: p.label, option: { ...option, status }, id: idOf(p.raw) });
    }
    return out;
  }

  function planned(q, net, when) {
    const from = resolve(q.from), to = resolve(q.to);
    const key = JSON.stringify(q) + (state.me ? `${state.me.lat.toFixed(4)},${state.me.lon.toFixed(4)}` : "");
    const base = { key, q, from, to, when };
    if (haversine(from.lat, from.lon, to.lat, to.lon) < 120) return { ...base, status: "here" };
    const t = secondsOfDay(when.date);
    const isNow = when.mode === "now";
    let suggestions = null;
    if (session?.key === key && session.net === net) {
      suggestions = isNow ? refreshLive(session.picks, t) : session.picks.map((p) => ({ label: p.label, option: p.raw, id: idOf(p.raw) }));
    }
    if (!suggestions) {
      const picks = planFresh(base, net, t);
      session = { key, net, picks };
      suggestions = isNow ? refreshLive(picks, t) || [] : picks.map((p) => ({ label: p.label, option: p.raw, id: idOf(p.raw) }));
    }
    return { ...base, status: suggestions.length ? "done" : "none", suggestions, nowSec: t };
  }

  /** Current result for the query; starts loading if needed (re-renders when ready). */
  function resultFor(q) {
    const from = resolve(q.from), to = resolve(q.to);
    if (!from || !to) return { status: "bad-place" };
    if (from.pending || to.pending) {
      if (!askedLocation && !state.geoNote) { askedLocation = true; ctx.locate(); }
      return { status: state.geoNote ? "no-location" : "locating" };
    }
    if ((from.rough || to.rough) && !roughOk) return { status: "rough-location", accuracy: state.me.accuracy };
    const when = parseWhen(q.when);
    const key = netKey(when.date);
    const net = readyNets.get(key);
    if (!net) {
      const err = loadErrors.get(key);
      if (err && Date.now() - err.at < LOAD_RETRY_MS) return { status: "error", error: err.error };
      if (!loading.has(key)) {
        loading.add(key);
        loadNet(when.date)
          .then(() => { loading.delete(key); loadErrors.delete(key); ctx.render({ keepScroll: true }); })
          .catch((e) => { loading.delete(key); loadErrors.set(key, { error: e.message, at: Date.now() }); ctx.render({ keepScroll: true }); });
      }
      return { status: "loading" };
    }
    try { return planned(q, net, when); } catch (e) { return { status: "error", error: e.message }; }
  }

  /**
   * One plan for a query, outside the Trip screen (used by the assistant): no session, no recents.
   * -> { status: "done"|"none"|"here"|"bad-place"|"no-location"|"rough-location", from, to, when, suggestions, nowSec }
   */
  async function planQuery(q) {
    const from = resolve(q.from), to = resolve(q.to);
    if (!from || !to) return { status: "bad-place" };
    if (from.pending || to.pending) return { status: "no-location" };
    if (from.rough || to.rough) return { status: "rough-location", accuracy: state.me.accuracy };
    const when = parseWhen(q.when);
    if (haversine(from.lat, from.lon, to.lat, to.lon) < 120) return { status: "here", from, to, when };
    const net = await loadNet(when.date);
    const t = secondsOfDay(when.date);
    const picks = planFresh({ q, from, to, when }, net, t, false);
    const suggestions = when.mode === "now"
      ? refreshLive(picks, t) || []
      : picks.map((p) => ({ label: p.label, option: p.raw, id: idOf(p.raw) }));
    return { status: suggestions.length ? "done" : "none", from, to, when, suggestions, nowSec: t };
  }

  // ---------- pieces ----------
  const walkChip = (l) => `<span class="leg walk">${SVG.walk}${mins(l.end - l.start)}</span>`;
  const rideChip = (l) => `<span class="leg ride">${badge(l.route)}${l.live ? ctx.LIVE : ""}</span>`;
  const legChips = (o) => o.legs.map((l) => (l.type === "walk" ? (l.meters >= 60 ? walkChip(l) : "") : rideChip(l)))
    .filter(Boolean).join('<span class="sep" aria-hidden="true">›</span>');

  function staleBanner() {
    const meta = state.meta;
    if (!meta?.feeds) return "";
    const today = new Date().toISOString().slice(0, 10);
    const ends = Object.values(meta.feeds).map((f) => f.end).filter(Boolean).sort();
    if (!ends.length || ends[0] >= today) return "";
    const oldest = new Date(ends[0]);
    return `<div class="stale-banner">${SVG.clock}<span>${t("Timetables from {month} {year}; times may have changed.", { month: months()[oldest.getMonth()], year: oldest.getFullYear() })}</span></div>`;
  }

  function leaveText(o, r) {
    if (r.when.mode !== "now") return t("Leave at {time}", { time: clock(o.depart) });
    const d = o.depart - r.nowSec;
    return d <= 60 ? t("Leave now") : t("Leave in {n} min", { n: mins(d) });
  }
  function liveNote(o) {
    const first = o.legs.find((l) => l.type === "ride");
    if (!first?.live) return "";
    const d = Math.round(first.delay / 60);
    return ` · ${ctx.LIVE}<b class="livetxt">${d > 0 ? t("bus {n} min late", { n: d }) : d < 0 ? t("bus {n} min early", { n: -d }) : t("bus on time")}</b>`;
  }

  function suggestionCard(s, i, r) {
    const o = s.option;
    const changes = Math.max(0, o.rides - 1);
    const meta = [leaveText(o, r), o.rides ? (changes ? tn(changes, "{n} change", "{n} changes") : t("direct")) : t("walk only"),
      o.walkMeters >= 60 ? t("{d} walk", { d: ctx.fmtDist(o.walkMeters) }) : ""].filter(Boolean).join(" · ");
    return `<li><a class="row suggestion" href="${tripHash(r.q, `/${i}`)}&k=${encodeURIComponent(s.id)}" data-key="${esc(o.key)}" data-depart="${o.depart}">
      <span class="grow">
        <div class="sg-top"><span class="sg-label">${esc(t(s.label))}</span><span class="sg-times" data-arrive="${o.arrive}">${o.legs.some((l) => l.type === "ride" && ctx.routeOf(l.route)?.approx) ? "≈" : ""}${clock(o.depart)} → ${clock(o.arrive)}</span></div>
        <div class="legs">${legChips(o)}</div>
        <div class="sub">${meta}${liveNote(o)}</div>
      </span>
      <span class="right"><span class="eta">${Math.round((o.arrive - o.depart) / 60)}<small> min</small></span></span></a></li>`;
  }

  function fieldBtn(id, which, label, value, placeholder) {
    return `<button id="${id}" class="tf-field" data-act="trip-pick" data-which="${which}">
      <span class="tf-dot ${which}" aria-hidden="true"></span>
      <span class="grow"><span class="tf-label">${label}</span><span class="tf-val ${value ? "" : "ph"}">${esc(value || placeholder)}</span></span></button>`;
  }

  function whenRow(q) {
    const w = parseWhen(q.when);
    return `<div class="tf-when">
      <span class="tf-clock">${SVG.clock}</span>
      <select id="trip-when" aria-label="${t("When")}">
        <option value="now" ${w.mode === "now" ? "selected" : ""}>${t("Leave now")}</option>
        <option value="dep" ${w.mode === "dep" ? "selected" : ""}>${t("Depart at")}</option>
        <option value="arr" ${w.mode === "arr" ? "selected" : ""}>${t("Arrive by")}</option>
      </select>
      ${w.mode === "now" ? "" : `<input id="trip-time" type="datetime-local" value="${localInput(w.date)}" aria-label="${t("Date and time")}" />`}
    </div>`;
  }

  const iconFor = (p) => SVG[p.icon] || SVG.star;
  function savedChips(q) {
    const list = places.saved();
    return `<div class="chips">${list.map((p) =>
      `<a class="saved-chip" href="${tripHash({ ...q, to: encodePlace(p.place) })}">${iconFor(p)}<span>${esc(p.name)}</span></a>`).join("")}
      <a class="saved-chip add" href="${tripHash(q, "/pick/save")}"><span>＋ ${list.length ? t("Add") : t("Save a place (Home, Work…)")}</span></a></div>`;
  }

  // ---------- views ----------
  function tripView(params) {
    const q = readQuery(params);
    const head = `
      <div class="tripform">
        <div class="tf-fields">
          ${fieldBtn("trip-from", "from", t("From"), placeLabel(q.from), t("Choose start"))}
          ${fieldBtn("trip-to", "to", t("To"), placeLabel(q.to), t("Where to?"))}
        </div>
        <button id="trip-swap" class="iconbtn" data-act="trip-swap" aria-label="${t("Swap start and destination")}">${SVG.swap}</button>
      </div>
      ${whenRow(q)}
      ${savedChips(q)}`;
    if (!q.to) {
      const rec = places.recents().filter((r) => decodePlace(r.from, state.stopById) && decodePlace(r.to, state.stopById));
      return head + (rec.length ? `<h2>${t("Recent trips")}</h2><ul class="card list">${rec.map((r) => `
        <li><a class="row" href="${tripHash({ ...q, from: r.from, to: r.to })}"><span class="placeicon">${SVG.clock}</span>
          <span class="grow"><div class="title">${esc(placeLabel(r.to))}</div><div class="sub">${t("from {place}", { place: esc(placeLabel(r.from)) })}</div></span></a></li>`).join("")}</ul>`
        : `<p class="note">${t("Choose where you want to go. Trips use STCP buses, the Metro and CP trains, with up to 2 changes.")}</p>`);
    }
    const r = resultFor(q);
    let body;
    if (r.status === "loading" || r.status === "locating") {
      body = `<p class="note">${r.status === "locating" ? t("Finding your location…") : t("Loading timetables…")}</p><div class="skeleton"></div><div class="skeleton"></div>`;
    } else if (r.status === "no-location" || r.status === "rough-location") {
      const which = q.from === "me" ? "from" : "to";
      const note = r.status === "rough-location"
        ? t("Your location is rough (±{acc}), probably guessed from your network, so this trip could start from the wrong place.", { acc: ctx.fmtDist(r.accuracy) })
        : !state.geoNote ? "" : typeof state.geoNote === "string" ? state.geoNote : t(state.geoNote.k, state.geoNote.v);
      body = `<div class="card empty">${esc(note)}<div class="actions">
        <a class="btn" href="${tripHash(q, `/pick/${which}`)}">${which === "from" ? t("Enter a start address") : t("Enter the address")}</a>
        ${r.status === "rough-location" ? `<button class="btn ghost" data-act="use-rough">${t("Use it anyway")}</button>` : ""}
        <button class="btn ghost" data-act="relocate">${t("Try GPS again")}</button></div></div>`;
    } else if (r.status === "bad-place") {
      body = `<div class="card empty">${t("That place couldn't be found. Choose it again.")}</div>`;
    } else if (r.status === "error") {
      body = `<div class="card empty">${t("Couldn't plan this trip ({error}).", { error: esc(r.error) })}</div>`;
    } else if (r.status === "here") {
      body = `<div class="card empty">${t("You're already there — the start and destination are less than 120 m apart.")}</div>`;
    } else if (r.status === "none") {
      body = `<div class="card empty">${r.when.mode === "now" ? t("No trip found within 2 changes right now. Try a later time, or a start or destination closer to a stop.") : t("No trip found within 2 changes. Try a later time, or a start or destination closer to a stop.")}</div>`;
    } else {
      const later = r.suggestions[0].option;
      const d = r.when.date;
      body = `<ul class="card list sg-list">${r.suggestions.map((s, i) => suggestionCard(s, i, r)).join("")}</ul>
        ${r.when.mode === "arr" ? "" : `<div class="actions"><a id="trip-later" class="btn ghost" href="${tripHash({ ...q, when: `dep:${localInput(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, later.depart + 60))}` })}">${t("Later trips")}</a></div>`}
        <p class="note">${ctx.LIVE} ${t("= live bus position. Other times are from the timetable.")}</p>`;
    }
    return head + staleBanner() + body;
  }

  // picker: start, destination, or a place to save
  let pickPending = null; // place chosen for saving, waiting for a name
  function pickView(which, params) {
    if (!["from", "to", "save"].includes(which)) which = "to";
    const q = readQuery(params);
    const presetSave = which === "save" && params.get("place") ? decodePlace(params.get("place"), state.stopById) : null;
    if (which === "save" && (pickPending || presetSave)) return saveForm(pickPending || presetSave, q);
    const title = which === "from" ? t("Choose start") : which === "to" ? t("Where to?") : t("Save a place");
    return `<h1>${title}</h1>
      <label class="search addr">${ctx.PIN_SVG}
        <input id="pick-q" type="search" placeholder="${t("Address, stop or station")}" autocomplete="off" enterkeyhint="search" aria-label="${t("Search places")}" data-which="${which}" />
      </label>
      <div id="pick-results">${pickResults(which, "")}</div>`;
  }

  const choiceRow = (place, title, sub, icon, extra = "") => `
    <li class="pickrow"><button class="row" data-act="choose" data-place="${esc(encodePlace(place))}" data-label="${esc(title)}">
      <span class="placeicon">${icon}</span>
      <span class="grow"><div class="title">${esc(title)}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</span></button>${extra}</li>`;

  function stopSub(s) {
    if (s.mode === "metro") return `Metro · ${t("lines {list}", { list: s.routes.map(ctx.routeLabel).map(esc).join(" ") })}`;
    if (s.mode === "train") return `${t("Train station")} · ${t("lines {list}", { list: s.routes.map(ctx.routeLabel).map(esc).join(", ") })}`;
    return `${t("Stop {code}", { code: esc(s.code) })} · ${t("lines {list}", { list: s.routes.map(ctx.routeLabel).map(esc).join(", ") })}`;
  }
  const stopIcon = (s) => (s.mode === "metro" ? `<span class="metro-m">M</span>` : s.mode === "train" ? `<span class="train-t">${ctx.TRAIN_SVG}</span>` : ctx.PIN_SVG);

  function pickResults(which, text) {
    const n = ctx.norm(text.trim());
    if (!n) {
      const saved = places.saved();
      const recentPlaces = ctx.store.get("recentPlaces", []);
      return `<ul class="card list">
          ${which !== "save" ? choiceRow({ kind: "me" }, t("My location"), state.me && !state.me.manual ? "GPS" : t("Uses GPS"), SVG.gps) : ""}
          <li><a class="row" href="#/map?pick=trip-${which}&${new URLSearchParams(location.hash.split("?")[1] || "")}"><span class="placeicon">${SVG.map}</span><span class="grow"><div class="title">${t("Pick on map")}</div></span></a></li>
        </ul>
        ${saved.length && which !== "save" ? `<h2>${t("Saved places")}</h2><ul class="card list">${saved.map((p) => choiceRow(p.place, p.name, esc(p.place.label || ""), iconFor(p),
          `<button class="iconbtn ghost rm" data-act="rm-place" data-id="${esc(p.id)}" aria-label="${t("Remove {name}", { name: esc(p.name) })}">${SVG.x}</button>`)).join("")}</ul>` : ""}
        ${recentPlaces.length ? `<h2>${t("Recent places")}</h2><ul class="card list">${recentPlaces.map((p) =>
          choiceRow({ kind: "ll", lat: p.lat, lon: p.lon, label: p.name }, p.name, esc(p.sub || ""), ctx.PIN_SVG)).join("")}</ul>` : ""}`;
    }
    const stops = state.stops
      .filter((s) => ctx.norm(s.name).includes(n) || (s.code && ctx.norm(s.code).startsWith(n)))
      .sort((a, b) => (b.mode !== "bus") - (a.mode !== "bus") || (ctx.norm(a.name).startsWith(n) ? 0 : 1) - (ctx.norm(b.name).startsWith(n) ? 0 : 1))
      .slice(0, 8);
    const savedHits = places.saved().filter((p) => ctx.norm(p.name).includes(n));
    let html = "";
    if (savedHits.length) html += `<h2>${t("Saved places")}</h2><ul class="card list">${savedHits.map((p) => choiceRow(p.place, p.name, esc(p.place.label || ""), iconFor(p))).join("")}</ul>`;
    if (stops.length) html += `<h2>${t("Stops & stations")}</h2><ul class="card list">${stops.map((s) => choiceRow({ kind: "stop", stopId: s.id }, s.name, stopSub(s), stopIcon(s))).join("")}</ul>`;
    html += `<h2>${t("Addresses")}</h2><div id="pick-addr"><div class="card empty">${n.length < 3 ? t("Type at least 3 letters to search addresses.") : t("Searching addresses…")}</div></div>`;
    return html;
  }

  let addrTimer;
  function onPickInput(input) {
    const which = input.dataset.which, text = input.value;
    $("pick-results").innerHTML = pickResults(which, text);
    clearTimeout(addrTimer);
    if (text.trim().length < 3) return;
    addrTimer = setTimeout(async () => {
      try {
        const list = await ctx.geocode(text);
        if ($("pick-q")?.value !== text || !$("pick-addr")) return;
        $("pick-addr").innerHTML = list.length
          ? `<ul class="card list">${list.map((p) => choiceRow({ kind: "ll", lat: p.lat, lon: p.lon, label: p.name }, p.name, esc(p.sub || ""), ctx.PIN_SVG)).join("")}</ul>`
          : `<div class="card empty">${t("No addresses found in the Porto area.")}</div>`;
      } catch (err) {
        if (err.name !== "AbortError" && $("pick-addr")) $("pick-addr").innerHTML = `<div class="card empty">${t("Address search unavailable right now.")}</div>`;
      }
    }, 300);
  }
  const $ = (id) => document.getElementById(id);

  function saveForm(place, q) {
    const name = place.kind === "stop" || place.kind === "ll" ? place.label : "";
    return `<h1>${t("Save a place")}</h1>
      <p class="meta">${esc(place.label || "")}</p>
      <form id="save-form" class="saveform" data-place="${esc(encodePlace(place))}">
        <div class="seg icons" role="radiogroup" aria-label="${t("Type")}">
          <button type="button" data-icon="home" role="radio" aria-checked="false">${SVG.home}${t("Home")}</button>
          <button type="button" data-icon="work" role="radio" aria-checked="false">${SVG.work}${t("Work")}</button>
          <button type="button" data-icon="star" role="radio" aria-checked="true" class="on">${SVG.star}${t("Other")}</button>
        </div>
        <label class="search addr"><input id="save-name" type="text" value="${esc(name)}" placeholder="${t("Name, e.g. FEUP")}" maxlength="40" aria-label="${t("Name")}" /></label>
        <div class="actions"><button type="submit" class="btn">${t("Save")}</button><a class="btn ghost" href="${tripHash(q)}">${t("Cancel")}</a></div>
      </form>`;
  }

  function detailView(n, params) {
    const q = readQuery(params);
    const r = resultFor(q);
    if (r.status !== "done") return tripView(params);
    const s = pickOption(r, n, params);
    if (!s) return `<div class="card empty">${t("This trip has already left or can no longer be caught.")}
      <div class="actions"><a class="btn" href="${tripHash(q)}">${t("See current options")}</a></div></div>`;
    const o = s.option;
    const name = (id) => esc(state.stopById.get(id)?.name || id);
    const items = [];
    let prevRide = null;
    o.legs.forEach((l, i) => {
      if (l.type === "walk") {
        const to = l.to.stopId ? `<b>${name(l.to.stopId)}</b>` : `<b>${esc(r.to.label)}</b>`;
        const next = o.legs[i + 1];
        const wait = next?.type === "ride" ? next.start - l.end : 0;
        items.push(`<li class="tl-walk"><div class="tl-time">${clock(l.start)}</div><div class="tl-body">${SVG.walk}
          <div>${t("Walk {n} min ({d}) to {to}", { n: mins(l.end - l.start), d: ctx.fmtDist(l.meters), to })}${wait >= 60 ? `<div class="sub">${t("wait {n} min", { n: mins(wait) })}</div>` : ""}</div></div></li>`);
      } else {
        if (prevRide && o.legs[i - 1] === prevRide) {
          items.push(`<li class="tl-change"><div class="tl-time"></div><div class="tl-body"><div>${t("Change at {stop}", { stop: `<b>${name(l.board)}</b>` })} · ${t("wait {n} min", { n: mins(l.start - prevRide.end) })}</div></div></li>`);
        }
        const between = l.stopIds.slice(1, -1);
        items.push(`<li class="tl-ride" style="--c:${esc(ctx.routeColor(l.route))}">
          <div class="tl-time">${l.live ? ctx.LIVE : ""}${ctx.routeOf(l.route)?.approx ? "≈" : ""}${clock(l.start)}</div>
          <div class="tl-body"><div>
            <div class="tl-line">${badge(l.route)} <span>→ ${esc(l.head)}</span></div>
            <div class="sub">${t(l.mode === "metro" ? "Metro from {stop}" : l.mode === "train" ? "Train from {stop}" : "Bus from {stop}", { stop: `<b>${name(l.board)}</b>` })}${l.train ? ` · ${t("train {n}", { n: esc(l.train) })}` : ""}${l.live ? ` · <span class="livetxt">${l.busId ? t("live, bus {id}", { id: esc(l.busId) }) : t("live")}</span>` : ""}</div>
            <details><summary>${tn(l.stops, "Ride {n} stop", "Ride {n} stops")} · ${mins(l.end - l.start)} min</summary>
              <ol class="tl-stops">${between.map((id) => `<li>${name(id)}</li>`).join("")}</ol></details>
            <div class="tl-off">${t("Get off at {stop}", { stop: `<b>${name(l.alight)}</b>` })} · ${clock(l.end)}</div>
          </div></div></li>`);
        prevRide = l;
      }
    });
    items.push(`<li class="tl-end"><div class="tl-time">${clock(o.arrive)}</div><div class="tl-body"><div>${t("Arrive at {place}", { place: `<b>${esc(r.to.label)}</b>` })}</div></div></li>`);
    const changes = Math.max(0, o.rides - 1);
    return `
      <h1>${clock(o.depart)} → ${clock(o.arrive)} <span class="h1sub">· ${fmtDur(o.arrive - o.depart)}</span></h1>
      <div class="meta">${esc(t(s.label))} · ${o.rides ? (changes ? tn(changes, "{n} change", "{n} changes") : t("direct")) : t("walk only")} · ${t("{d} walk", { d: ctx.fmtDist(o.walkMeters) })}</div>
      <div class="meta">${esc(r.from.label)} → ${esc(r.to.label)}</div>
      ${staleBanner()}
      <ol class="timeline card">${items.join("")}</ol>
      <div class="actions">
        <a class="btn ghost mapbtn" href="#/map?trip=${Number(n)}&${new URLSearchParams(location.hash.split("?")[1] || "")}">${t("Show on map")}</a>
        <a class="btn ghost" data-act="save-dest" href="${tripHash(q, "/pick/save")}&place=${encodeURIComponent(q.to)}">${t("Save destination")}</a>
        <a class="btn ghost" data-act="reverse" href="${tripHash({ ...q, from: q.to, to: q.from })}">${t("Trip back")}</a>
      </div>`;
  }

  // ---------- events (called from app.js delegation) ----------
  function onClick(e) {
    const el = e.target.closest("[data-act], [data-icon]");
    if (!el) return false;
    const act = el.dataset.act;
    const q = currentQuery();
    if (act === "trip-pick") { location.hash = tripHash(q, `/pick/${el.dataset.which}`); return true; }
    if (act === "trip-swap") {
      if (!q.to) return true;
      location.replace(tripHash({ ...q, from: q.to, to: q.from }));
      return true;
    }
    if (act === "choose") {
      const which = location.hash.match(/#\/trip\/pick\/(\w+)/)?.[1];
      const place = el.dataset.place;
      if (which === "save") {
        pickPending = decodePlace(place, state.stopById);
        ctx.render();
        return true;
      }
      choose(which, place);
      return true;
    }
    if (act === "use-rough") { roughOk = true; ctx.render(); return true; }
    if (act === "relocate") { askedLocation = true; state.geoNote = null; ctx.locate(); ctx.render(); return true; }
    if (act === "rm-place") { places.remove(el.dataset.id); ctx.render({ keepScroll: true }); return true; }
    if (el.dataset.icon) {
      el.parentElement.querySelectorAll("[data-icon]").forEach((b) => { b.classList.toggle("on", b === el); b.setAttribute("aria-checked", b === el); });
      const input = $("save-name");
      const word = { home: "Home", work: "Work" }[el.dataset.icon];
      if (word && input) input.value = word;
      return true;
    }
    if (act === "save-dest" || act === "reverse") { location.hash = el.getAttribute("href"); return true; }
    return false;
  }

  function choose(which, place) {
    const q = currentQuery();
    if (place.startsWith("ll:")) { // remember typed addresses like the Nearby place search does
      const p = decodePlace(place, state.stopById);
      const rec = ctx.store.get("recentPlaces", []).filter((x) => x.name !== p.label);
      rec.unshift({ lat: p.lat, lon: p.lon, name: p.label, sub: "" });
      ctx.store.set("recentPlaces", rec.slice(0, 6));
    }
    const next = { ...q, [which === "from" ? "from" : "to"]: place };
    location.replace(tripHash(next));
  }

  function onSubmit(e) {
    if (e.target.id !== "save-form") return false;
    e.preventDefault();
    const form = e.target;
    const place = decodePlace(form.dataset.place, state.stopById);
    const icon = form.querySelector("[data-icon].on")?.dataset.icon || "star";
    const name = $("save-name").value.trim() || { home: "Home", work: "Work" }[icon] || place.label;
    places.save({ name, icon, place: { ...place, label: place.label } });
    pickPending = null;
    location.replace(tripHash(currentQuery()));
    return true;
  }

  function onChange(e) {
    if (e.target.id === "trip-when" || e.target.id === "trip-time") {
      const q = currentQuery();
      const mode = $("trip-when").value;
      if (mode === "now") { location.replace(tripHash({ ...q, when: "now" })); return true; }
      const t = $("trip-time")?.value || localInput(new Date(Date.now() + 15 * 60000));
      location.replace(tripHash({ ...q, when: `${mode}:${t.slice(0, 16)}` }));
      return true;
    }
    return false;
  }
  function onInput(e) {
    if (e.target.id === "pick-q") { onPickInput(e.target); return true; }
    return false;
  }

  /** Map picking for the trip (pick=trip-from|trip-to): returns true if handled. */
  function onMapPick(pick, place) {
    const which = pick === "trip-from" ? "from" : pick === "trip-to" ? "to" : pick === "trip-save" ? "save" : null;
    if (!which) return false;
    if (which === "save") { pickPending = decodePlace(place, state.stopById); location.hash = tripHash(currentQuery(), "/pick/save"); return true; }
    const q = currentQuery();
    location.hash = tripHash({ ...q, [which]: place });
    return true;
  }

  // the option a details/map page shows: by its id when the URL has one (the list may have changed since)
  function pickOption(r, n, params) {
    const k = params.get("k");
    return k ? r.suggestions.find((x) => x.id === k) || null : r.suggestions[Number(n)] || null;
  }

  // ---------- map ----------
  let svgRenderer = null;
  function drawOnMap(L, layer, n, params) {
    const q = readQuery(params);
    const r = resultFor(q);
    if (r.status !== "done") return null;
    const s = pickOption(r, n || "0", params);
    if (!s) return null;
    const pts = [];
    const renderer = svgRenderer || (svgRenderer = L.svg({ padding: 0.5 }));
    const ll = (end) => (end.stopId ? [state.stopById.get(end.stopId).lat, state.stopById.get(end.stopId).lon] : [end.lat, end.lon]);
    for (const l of s.option.legs) {
      if (l.type === "walk") {
        const line = [ll(l.from), ll(l.to)];
        layer.addLayer(L.polyline(line, { renderer, color: "#475569", weight: 4, dashArray: "2 8", lineCap: "round" }));
        pts.push(...line);
      } else {
        const line = rideLine(l);
        layer.addLayer(L.polyline(line, { renderer, color: "#fff", weight: 9, opacity: 0.9 }));
        layer.addLayer(L.polyline(line, { renderer, color: ctx.routeColor(l.route), weight: 6 }));
        for (const id of [l.board, l.alight]) {
          const st = state.stopById.get(id);
          layer.addLayer(L.circleMarker([st.lat, st.lon], { radius: 6, color: ctx.routeColor(l.route), weight: 3, fillColor: "#fff", fillOpacity: 1 })
            .bindTooltip(esc(st.name)));
        }
        pts.push(...line);
      }
    }
    const a = [r.from.lat, r.from.lon], b = [r.to.lat, r.to.lon]; // first/last leg may be a ride (trip starts at a stop)
    layer.addLayer(L.circleMarker(a, { radius: 8, color: "#fff", weight: 3, fillColor: "#16a34a", fillOpacity: 1 }).bindTooltip(esc(r.from.label)));
    layer.addLayer(L.circleMarker(b, { radius: 8, color: "#fff", weight: 3, fillColor: "#dc2626", fillOpacity: 1 }).bindTooltip(esc(r.to.label)));
    return pts;
  }

  // the ride's own shape between the two stops, or a line through its stops
  function rideLine(l) {
    const p = state.patternById.get(l.pattern);
    const stopLine = l.stopIds.map((id) => [state.stopById.get(id).lat, state.stopById.get(id).lon]);
    if (!p) return stopLine;
    const i0 = p.stops.findIndex(([id]) => id === l.board);
    const i1 = p.stops.findIndex(([id], i) => i > i0 && id === l.alight);
    if (i0 < 0 || i1 < 0) return stopLine;
    const d0 = p.stops[i0][1], d1 = p.stops[i1][1];
    const mid = p.pts.filter((_, i) => p.dist[i] > d0 && p.dist[i] < d1);
    return [stopLine[0], ...mid, stopLine.at(-1)];
  }

  /** Next timetable departures at a stop (for Metro stations). */
  async function departures(stopId, limit = 10) {
    const t = now();
    const net = await loadNet(t);
    return departuresAt(net, stopId, secondsOfDay(t), limit);
  }

  return {
    views: { trip: tripView, tripPick: pickView, tripDetail: detailView },
    onClick, onChange, onInput, onSubmit, onMapPick, drawOnMap, departures, places, tripHash, resultFor,
    clock, planQuery, network: (date) => loadNet(date), liveFn,
  };
}
