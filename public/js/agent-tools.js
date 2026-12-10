// The assistant's lookup tools. They run in the browser on the app's own data
// (stops, lines, timetables, live buses, the trip planner) and return compact JSON
// for the model, with stable ids and links into the app. Names and schemas are
// fixed on the server in src/agent/prompt.js.
import { departuresAt, walkSec } from "./planner.js";
import { dayTypeFor, isoDate, secondsOfDay } from "./calendar.js";
import { encodePlace, decodePlace } from "./places.js";
import { haversine } from "./transit.js";
import { upcoming, ensureUnirRoute } from "./unir.js";

const pad = (n) => String(n).padStart(2, "0");
const hhmm = (sec) => { const s = ((Math.round(sec) % 86400) + 86400) % 86400; return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}`; };
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d\d-\d\d$/;
const ROUGH_M = 1500;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FEED_NAMES = { stcp: "STCP bus", metro: "Metro do Porto", cp: "CP train" };
const ME_WORDS = new Set(["me", "here", "my location", "current location", "where i am", "aqui", "eu", "minha localizacao", "a minha localizacao", "onde estou"]);
/** "me", "here", "my current location", "near me", "perto de mim", "user's location"… (normalized text) */
const isMeText = (n) => ME_WORDS.has(n)
  || /^(?:near |close to |perto de |junto a )?(?:me|mim|here|aqui)$/.test(n)
  || /^(?:(?:the )?users?'?s? |my |a minha |minha |o meu |meu )?(?:current |actual |atual )?(?:location|position|localizacao|posicao)(?: atual| actual)?$/.test(n);
const walkMin = (m) => Math.max(1, Math.round((m * 1.25) / 80));
const str = (v, max = 120) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * ctx: { state, trip, arrivalsFor, geocode, routeOf, rid, norm, STALE_SEC, now?,
 *        unir? (createUnirClient), places? (async (what, lat, lon) -> /api/places answer) }
 * trip: createTrip(...) result (planQuery, network, places, tripHash).
 */
export function createAgentTools(ctx) {
  const { state, trip, norm } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date());
  const short = (routeId) => ctx.routeOf(routeId)?.short || String(routeId);
  // which network a route belongs to when its number alone could mislead (DTS numbers overlap STCP's;
  // Metrobus times are estimates from the published frequency)
  const netOf = (routeId) => {
    const r = ctx.routeOf(routeId);
    return r?.approx ? { network: "Metrobus", approximate: true } : r?.op ? { network: r.op } : {};
  };
  const kindOf = (s) => (s.mode === "metro" ? "station" : s.mode === "train" ? "train_station" : s.mode === "unir" ? "unir_stop" : "stop");
  const allStops = () => (state.unirStops?.length ? [...state.stops, ...state.unirStops] : state.stops);
  // Unir stops aren't in the trip planner's network: plan to/from their position
  const stopRef = (s) => (s.mode === "unir" ? encodePlace({ kind: "ll", lat: s.lat, lon: s.lon, label: s.name }) : `stop:${s.id}`);
  const linesAt = (s) => [...new Set((s.routes || []).map(short))].slice(0, 12);
  const stopName = (id) => state.stopById.get(id)?.name || id;
  const stopLink = (id) => `#/stop/${encodeURIComponent(id)}`;

  function timetableNote() {
    const today = isoDate(now());
    const ended = Object.entries(state.meta?.feeds || {}).filter(([, f]) => f?.end && f.end < today);
    if (!ended.length) return undefined;
    return `Timetables may be out of date: ${ended.map(([k, f]) => `the ${FEED_NAMES[k] || k} timetable ended on ${f.end}`).join(" and ")}. Real times can differ; live bus times are still current.`;
  }
  const withNote = (o) => { const n = timetableNote(); return n ? { ...o, timetableNote: n } : o; };

  // ---------- finding stops and places ----------
  /** Stops ranked by how well their name matches: [{ stop, score }] (lower is better). */
  function matchStops(query, limit = 8) {
    const q = norm(query.trim());
    if (!q) return [];
    const out = [];
    for (const s of allStops()) {
      const n = norm(s.name);
      let score = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(` ${q}`) || n.includes(`.${q}`) ? 2 : n.includes(q) ? 3 : -1;
      if (score < 0 && norm(s.code || s.id) === q) score = 0;
      if (score < 0) continue;
      out.push({ stop: s, score: score - (s.mode === "metro" || s.mode === "train" ? 0.5 : 0) + (s.mode === "unir" ? 0.25 : 0) });
    }
    return out.sort((a, b) => a.score - b.score || a.stop.name.length - b.stop.name.length || a.stop.id.localeCompare(b.stop.id)).slice(0, limit);
  }
  const stopById = (s) => state.stopById.get(s) || state.stopById.get(s.toUpperCase()) || (s.startsWith("stop:") ? state.stopById.get(s.slice(5)) : null);
  const savedByName = (s) => trip.places.saved().find((p) => norm(p.name) === norm(s));

  async function addresses(query, n = 3) {
    if (query.trim().length < 3) return [];
    const list = await ctx.geocode(query);
    return (list || []).slice(0, n);
  }

  /** A place string from the model -> { ref (URL form), label, lat, lon } | { error, ... } */
  async function resolvePlace(input) {
    const s = str(input, 200);
    if (!s) return { error: "place_missing", hint: "Give a place: a stop id, a name, an address or \"me\"." };
    if (isMeText(norm(s).replace(/[‘’]/g, "'"))) {
      if (!state.me) return { error: "location_unknown", hint: "The user's location isn't known. Ask where they are (a stop, street or landmark), or suggest tapping \"Locate me\" on the Nearby tab." };
      if (!state.me.manual && state.me.accuracy > ROUGH_M) return { error: "location_uncertain", hint: `The phone's location is only accurate to about ${Math.round(state.me.accuracy / 100) / 10} km. Ask the user for a nearby stop, street or landmark.` };
      return { ref: "me", label: "My location", lat: state.me.lat, lon: state.me.lon };
    }
    if (s.startsWith("ll:")) {
      const p = decodePlace(s, state.stopById);
      if (p) return { ref: s, label: p.label, lat: p.lat, lon: p.lon };
    }
    const byId = stopById(s);
    if (byId) return { ref: stopRef(byId), label: byId.name, lat: byId.lat, lon: byId.lon };
    const saved = savedByName(s);
    if (saved) return { ref: encodePlace(saved.place), label: saved.name, lat: saved.place.lat, lon: saved.place.lon };
    const [best] = matchStops(s, 1);
    if (best && best.score <= 2) return { ref: stopRef(best.stop), label: best.stop.name, lat: best.stop.lat, lon: best.stop.lon };
    let addr = [];
    try { addr = await addresses(s, 1); } catch { /* address search down: fall back to loose stop matches */ }
    if (addr[0]) {
      const a = addr[0];
      return { ref: encodePlace({ kind: "ll", lat: a.lat, lon: a.lon, label: a.name }), label: a.sub ? `${a.name}, ${a.sub}` : a.name, lat: a.lat, lon: a.lon };
    }
    if (best) return { ref: stopRef(best.stop), label: best.stop.name, lat: best.stop.lat, lon: best.stop.lon };
    return { error: "place_not_found", place: s, hint: "No stop, station, saved place or address matches. Ask the user for another name or a nearby street." };
  }

  // ---------- tools ----------
  async function search_places({ query } = {}) {
    const q = str(query, 100);
    if (!q) return { error: "bad_arguments", hint: "query is required" };
    const results = [];
    for (const p of trip.places.saved()) {
      const n = norm(p.name), nq = norm(q);
      if (n.includes(nq) || nq.includes(n)) results.push({ kind: "saved", name: p.name, ref: p.name, place: p.place.label || "" });
    }
    for (const { stop: s } of matchStops(q, 7)) {
      results.push({ kind: kindOf(s), id: s.id, name: s.name, lines: linesAt(s), ref: s.id, link: stopLink(s.id) });
    }
    let addressNote;
    try {
      for (const a of await addresses(q, 3)) {
        results.push({ kind: "address", name: a.name, area: a.sub || "", ref: encodePlace({ kind: "ll", lat: a.lat, lon: a.lon, label: a.name }) });
      }
    } catch { addressNote = "Address search is unavailable right now; only stops and saved places were searched."; }
    const out = { query: q, results: results.slice(0, 10) };
    if (addressNote) out.note = addressNote;
    if (!out.results.length) { out.error = "not_found"; out.hint = "Nothing matches. Ask the user for another name, a nearby street or a landmark."; }
    return out;
  }

  /** when: { type, time?, date? } -> { when (URL form), label, date } | { error } */
  /**
   * HH:MM and an optional YYYY-MM-DD -> { d: Date, past } | { error }.
   * Without a date: today, or tomorrow if that time passed more than an hour ago (or at all, with rollPassed).
   */
  function atTime(time, date, { rollPassed = false } = {}) {
    const m = TIME.exec(str(time, 5));
    if (!m) return { error: "bad_time", hint: "Times must be HH:MM (24-hour)." };
    const t = now();
    let d;
    if (date != null && date !== "") {
      const dm = DATE.test(String(date)) && String(date).split("-").map(Number);
      d = dm && new Date(dm[0], dm[1] - 1, dm[2], +m[1], +m[2]);
      if (!d || d.getMonth() !== dm[1] - 1 || d.getDate() !== dm[2]) return { error: "bad_time", hint: "Dates must be YYYY-MM-DD." };
    } else {
      d = new Date(t.getFullYear(), t.getMonth(), t.getDate(), +m[1], +m[2]);
      if (d.getTime() < t.getTime() - (rollPassed ? 60000 : 3600000)) d.setDate(d.getDate() + 1);
    }
    return { d, past: d.getTime() < t.getTime() - 60000, explicit: date != null && date !== "" };
  }

  function parseWhen(when) {
    const type = when?.type || "leave_now";
    if (type === "leave_now") return { when: "now", label: "leave now" };
    if (type !== "depart_at" && type !== "arrive_by") return { error: "bad_time", hint: "when.type must be leave_now, depart_at or arrive_by" };
    const r = atTime(when.time, when.date, { rollPassed: type === "arrive_by" });
    if (r.error) return r;
    const day = isoDate(r.d), time = `${pad(r.d.getHours())}:${pad(r.d.getMinutes())}`;
    if (r.past) {
      if (type === "arrive_by" || day < isoDate(now())) return { error: "time_passed", hint: `${day} ${time} is in the past. Ask the user for a later time, or plan for now.` };
      // a departure time earlier today (less than an hour ago): those buses have gone, so plan from now
      return { when: "now", label: "leave now", note: `The requested time ${time} has passed; these trips leave from now (${hhmm(secondsOfDay(now()))}).` };
    }
    const word = type === "depart_at" ? "dep" : "arr";
    return { when: `${word}:${day}T${time}`, label: `${type === "depart_at" ? "depart" : "arrive by"} ${day} ${time}` };
  }

  /** The runs of this ride's line just before and after the planned one, with exact times between the same stops. */
  function otherRuns(net, l) {
    const [pid, ti] = String(l.tripId || "").split(":").map(Number);
    const p = net?.patterns[pid];
    if (!p || !Number.isInteger(ti) || l.boardIdx == null) return undefined;
    const out = [];
    for (const k of [ti - 1, ti + 1, ti + 2]) {
      if (k < 0 || k >= p.nTrips) continue;
      out.push({ ...(k < ti ? { earlier: true } : {}), depart: hhmm(p.times[l.boardIdx][k]), arrive: hhmm(p.times[l.alightIdx][k]), ...(p.nums?.[k] ? { trainNumber: p.nums[k] } : {}) });
    }
    return out.length ? out : undefined;
  }

  function formatLeg(l, destination, net) {
    if (l.type === "ride") {
      const other = otherRuns(net, l);
      return {
        type: "ride", mode: l.mode, line: short(l.route), ...netOf(l.route), headsign: l.head, board: stopName(l.board), alight: stopName(l.alight),
        depart: hhmm(l.start), arrive: hhmm(l.end), stops: l.stops, ...(l.train ? { trainNumber: l.train } : {}), ...(l.live ? { live: true } : {}),
        ...(other ? { otherRunsOfThisRide: other } : {}),
      };
    }
    return { type: "walk", minutes: Math.max(1, Math.round((l.end - l.start) / 60)), meters: Math.round(l.meters), to: l.to?.stopId ? stopName(l.to.stopId) : destination, leave: hhmm(l.start), reach: hhmm(l.end) };
  }

  async function plan_trip({ from, to, when } = {}) {
    const w = parseWhen(when);
    if (w.error) return w;
    const a = await resolvePlace(from);
    if (a.error) return { ...a, which: "from" };
    const b = await resolvePlace(to);
    if (b.error) return { ...b, which: "to" };
    const q = { from: a.ref, to: b.ref, when: w.when };
    const link = trip.tripHash(q);
    const r = await trip.planQuery(q);
    // walking the whole way, for comparison (same speed and detour factor as the planner)
    const directM = Number.isFinite(a.lat) && Number.isFinite(b.lat) ? haversine(a.lat, a.lon, b.lat, b.lon) * 1.25 : null;
    const walking = directM != null && directM <= 6000 ? { minutes: Math.max(1, Math.round(walkSec(directM / 1.25) / 60)), meters: Math.round(directM) } : null;
    const base = { from: a.label, to: b.label, when: w.label, ...(w.note ? { note: w.note } : {}), ...(walking ? { walking } : {}), link };
    if (r.status === "here") return { ...base, error: "same_place", hint: "Both places are within about 100 m: no trip needed." };
    if (r.status === "no-location") return { error: "location_unknown", hint: "The user's location isn't known. Ask where they are." };
    if (r.status === "rough-location") return { error: "location_uncertain", hint: "The phone's location is too rough to plan from. Ask for a nearby stop or street." };
    if (r.status === "bad-place") return { error: "place_not_found", hint: "One of the places couldn't be found." };
    if (r.status !== "done") {
      if (walking && walking.minutes <= 40) return withNote({ ...base, advice: `No transit trip found, but it's a ${walking.minutes}-minute walk: suggest walking.` });
      return withNote({ ...base, error: "no_trip", hint: "The planner found no trip (up to 3 rides, walks up to about 1 km). The places may be too far from the network, or there's no service then." });
    }
    const arriveBy = w.when.startsWith("arr:");
    const net = await trip.network(r.when.date).catch(() => null);
    const options = r.suggestions.map((s, i) => {
      const o = s.option;
      return {
        label: s.label, ...(o.rides ? {} : { walkOnly: true }), depart: hhmm(o.depart), arrive: hhmm(o.arrive), minutes: Math.round((o.arrive - o.depart) / 60),
        // door to door from the asked time, waiting included (what to compare with walking)
        ...(arriveBy ? {} : { arriveInMinutes: Math.round((o.arrive - r.nowSec) / 60), waitMinutes: Math.max(0, Math.round((o.depart - r.nowSec) / 60)) }),
        vehicles: o.rides, changes: Math.max(0, o.rides - 1), walkMeters: Math.round(o.walkMeters), legs: o.legs.map((l) => formatLeg(l, b.label, net)).filter((l) => l.type === "ride" || l.meters >= 60),
        ...(o.status === "live" ? { firstRideLive: true } : {}),
        link: `${trip.tripHash(q, `/${i}`)}&k=${encodeURIComponent(s.id)}`,
      };
    });
    const live = options.some((o) => o.firstRideLive);
    return withNote({ ...base, source: live ? "timetable+live" : "timetable", options, advice: tripAdvice(options, walking, arriveBy) });
  }

  /** One plain recommendation for the model: walk when it's about as quick, else the best ride. */
  function tripAdvice(options, walking, arriveBy) {
    const rides = options.filter((o) => !o.walkOnly);
    const best = rides[0];
    const total = (o) => (arriveBy ? o.minutes : o.arriveInMinutes);
    if (!best) return walking ? `Walking (${walking.minutes} min) is the best option: no ride gets there sooner. Recommend walking.` : undefined;
    if (!walking) return `Take the "${best.label}" option.`;
    const ride = total(best);
    if (walking.minutes <= ride) return `Walking (${walking.minutes} min) gets there as soon as or sooner than any ride (${ride} min door to door, waiting included): recommend walking.`;
    if (walking.minutes <= ride + 5 || walking.minutes <= 12) return `Walking takes ${walking.minutes} min, about the same as the best ride (${ride} min door to door): recommend walking, and give the ride as the alternative.`;
    if (walking.minutes <= 25) return `The ride saves ${walking.minutes - ride} min over walking (${walking.minutes} min): give the ride, and mention walking is an option.`;
    return `Riding is clearly faster than walking (${walking.minutes} min): give the "${best.label}" option.`;
  }

  const lineMatches = (routeId, line) => !line || norm(short(routeId)) === norm(line) || norm(ctx.rid(routeId)) === norm(line);
  /**
   * The stop and its same-name neighbours (other side of the street, the Metro station of that name),
   * for a name or id. With a line, only the ones that line serves (if any do).
   */
  function findStopGroup(input, line) {
    const s = str(input, 100);
    if (!s) return [];
    const byId = stopById(s);
    const saved = !byId && savedByName(s);
    const first = byId || (saved?.place?.stopId && state.stopById.get(saved.place.stopId)) || matchStops(s, 1)[0]?.stop;
    if (!first) return [];
    const same = allStops().filter((x) => x.id !== first.id && norm(x.name) === norm(first.name)
      && haversine(x.lat, x.lon, first.lat, first.lon) < 400);
    let group = [first, ...same];
    if (line) {
      const served = group.filter((x) => (x.routes || []).some((r) => lineMatches(r, line)));
      if (served.length) group = served;
    }
    return group.slice(0, 6);
  }

  /** The last departure tonight of each line and direction at these stops (service runs past midnight). */
  function lastDepartures(net, group, from, lineQ, goesTo = () => true) {
    const END = 86400 + 4.5 * 3600; // 04:30 next morning; tomorrow's own service starts later
    const best = new Map();
    for (const s of group) {
      const i = net.idx.get(s.id);
      if (i === undefined) continue;
      for (const [pid, pos] of net.byStop[i]) {
        const p = net.patterns[pid];
        if (pos === p.stops.length - 1 || !lineMatches(p.r, lineQ) || !goesTo(pid, pos)) continue;
        let last = -1;
        for (let k = 0; k < p.nTrips; k++) { const t = p.times[pos][k]; if (t >= from && t <= END && t > last) last = t; }
        if (last < 0) continue;
        const key = `${p.r}|${p.h}`;
        if (!best.has(key) || best.get(key).t < last) best.set(key, { route: p.r, head: p.h, t: last, at: s.name });
      }
    }
    return [...best.values()].sort((a, b) => a.t - b.t).slice(0, 15)
      .map((d) => ({ line: short(d.route), ...netOf(d.route), headsign: d.head, time: hhmm(d.t), fromStop: d.at, ...(d.t >= 86400 ? { afterMidnight: true } : {}) }));
  }

  async function next_departures({ stop, line, time, date, last, to } = {}) {
    const lineQ = str(line, 10);
    const group = findStopGroup(stop, lineQ);
    if (!group.length) return { error: "stop_not_found", stop: str(stop), hint: "Use search_places to find the stop's id." };
    let at = now(), fromNow = true;
    if (time || date) {
      const r = atTime(time || "04:00", date);
      if (r.error) return r;
      at = r.d;
      fromNow = false;
    }
    const t = secondsOfDay(at);
    const net = await trip.network(at);
    const seen = new Set();
    // only what goes towards `to`: patterns that call later at a stop within ~700 m of it
    let goesTo = () => true, toLabel, targetIds = null;
    if (to) {
      const dest = await resolvePlace(to);
      if (dest.error) return { ...dest, which: "to" };
      toLabel = dest.label;
      targetIds = new Set(net.stops.filter((s) => haversine(dest.lat, dest.lon, s.lat, s.lon) <= 700).map((s) => s.id));
      const targets = new Set([...targetIds].map((id) => net.idx.get(id)));
      goesTo = (pid, pos) => net.patterns[pid].stops.slice(pos + 1).some((s) => targets.has(s));
    }
    const unirStops = group.filter((s) => s.mode === "unir");
    let unirNote;
    const unirDeps = [];
    if (unirStops.length) {
      if (!ctx.unir) unirNote = "Unir timetables aren't available here.";
      else {
        const lists = await Promise.allSettled(unirStops.map((s) => ctx.unir.departures(s.code, isoDate(at))));
        if (lists.some((r) => r.status === "rejected")) unirNote = "The Unir timetable service didn't answer for some stops; Unir times may be missing.";
        for (const r of lists) {
          if (r.status !== "fulfilled") continue;
          for (const d of upcoming(r.value.deps, t, 40)) {
            unirDeps.push({ route: ensureUnirRoute(state, d.line), head: d.head || `Unir ${d.line}`, time: d.t, unir: true });
          }
        }
      }
    }
    // with a destination, also look at stops a short walk away with other names (Aliados ↔ Praça da Liberdade)
    const from = to ? [...group.filter((s) => s.mode !== "unir"), ...state.stops.filter((s) => s.mode !== "unir" && !group.includes(s)
      && haversine(group[0].lat, group[0].lon, s.lat, s.lon) <= 250)] : group.filter((s) => s.mode !== "unir");
    const names = new Set(from.map((s) => s.name));
    const scheduled = [...from.flatMap((s) => departuresAt(net, s.id, t, 80).map((d) => ({ ...d, at: s.name }))).filter((d) => goesTo(d.pid, d.pos)), ...(to ? [] : unirDeps)]
      .filter((d) => lineMatches(d.route, lineQ))
      .sort((a, b) => a.time - b.time)
      .filter((d) => { const k = `${d.route}|${d.head}|${d.time}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .slice(0, 12)
      .map((d) => ({ line: short(d.route), ...(d.unir ? { network: "Unir" } : d.mode === "train" ? { network: "CP train", trainNumber: d.train } : netOf(d.route)), headsign: d.head, time: hhmm(d.time), inMinutes: Math.round((d.time - t) / 60), ...(names.size > 1 && d.at ? { fromStop: d.at } : {}) }));
    const live = !fromNow ? [] : group.filter((s) => s.mode === "bus").flatMap((s) => ctx.arrivalsFor(s.id, 20))
      .filter((a) => a.age <= ctx.STALE_SEC && lineMatches(a.bus.route, lineQ))
      .filter((a) => {
        if (!targetIds) return true;
        const ids = (a.pattern?.stops || []).map((x) => x[0]);
        const at = ids.findIndex((id) => group.some((s) => s.id === id));
        return at >= 0 && ids.slice(at + 1).some((id) => targetIds.has(id));
      })
      .sort((a, b) => a.eta - b.eta)
      .slice(0, 8)
      .map((a) => ({ line: short(a.bus.route), headsign: a.pattern?.h || "", inMinutes: Math.round(a.eta / 60), time: hhmm(t + a.eta), stopsAway: a.stopsAway, live: true }));
    const out = {
      stop: group[0].name, kind: kindOf(group[0]), stopIds: group.map((s) => s.id), link: stopLink(group[0].id),
      date: isoDate(at), dayType: dayTypeFor(at), from: hhmm(t), source: live.length ? "timetable+live" : "timetable", live, scheduled,
    };
    // how long the user needs to get there, so the model can skip departures they can't catch
    const me = state.me;
    if (fromNow && me && (me.manual || !(me.accuracy > ROUGH_M))) {
      const m = haversine(me.lat, me.lon, group[0].lat, group[0].lon);
      if (m <= 5000) out.walkMinutesFromUser = walkMin(m);
    }
    if (group.every((s) => s.mode === "metro")) out.note = "Metro has no live positions: timetable only.";
    else if (group.every((s) => s.mode === "train")) out.note = "CP trains: timetable only (no live delays). Suggest checking the train number on cp.pt.";
    else if (group.every((s) => s.mode === "unir")) out.note = "Unir buses have no live positions: timetable only (from the AMP).";
    else if (scheduled.length && scheduled.every((d) => d.network === "DTS")) out.note = "DTS buses (Douro, Tâmega e Sousa) have no live positions: timetable only. Their line numbers overlap STCP's: say 'DTS' with the number.";
    else if (scheduled.some((d) => d.approximate)) out.note = "Metrobus times are approximate (Metro do Porto publishes only the frequency: every 10 min at weekday peaks, 15 min otherwise). Say 'about'.";
    else if (fromNow && !live.length) out.note = "No live buses are heading here right now; times are from the timetable.";
    const endsHere = (s) => {
      const i = net.idx.get(s.id);
      return i !== undefined && net.byStop[i].length > 0 && net.byStop[i].every(([pid, pos]) => pos === net.patterns[pid].stops.length - 1);
    };
    if (to) out.to = toLabel;
    if (to && !scheduled.length) out.toNote = `Nothing from here goes directly to ${toLabel}${lineQ ? ` on line ${lineQ}` : ""}: use plan_trip for a trip with changes.`;
    if (last === true) {
      out.lastDepartures = lastDepartures(net, from, t, lineQ, goesTo);
      if (unirStops.length) out.lastNote = "lastDepartures don't include Unir buses; see scheduled for them.";
    }
    if (unirNote) out.note = `${out.note ? out.note + " " : ""}${unirNote}`;
    if (unirStops.length) out.unirNote = "Unir buses aren't in the trip planner; plan_trip only uses STCP, Metro and CP trains.";
    if (!scheduled.length && !unirStops.length && group.every(endsHere)) {
      out.terminus = true;
      out.note = `${out.note ? out.note + " " : ""}This is the last stop of the lines that come here, so nothing departs from it. Look for a nearby stop with the same name, or use plan_trip.`;
    } else if (!scheduled.length) {
      out.note = `${out.note ? out.note + " " : ""}No more ${lineQ ? `line ${lineQ} ` : ""}departures in the timetable from ${hhmm(t)}${lineQ ? " (or that line doesn't stop here)" : ""}.`;
    }
    return withNote(out);
  }

  async function line_info({ line } = {}) {
    const q = str(line, 20);
    const route = ctx.routeOf(q) || ctx.routeOf(q.toUpperCase()) || state.routeList.find((r) => norm(r.short) === norm(q));
    if (!route) {
      const similar = state.routeList.filter((r) => norm(r.long || "").includes(norm(q))).slice(0, 5).map((r) => r.short);
      return { error: "line_not_found", line: q, ...(similar.length ? { similar } : {}), hint: "Lines are named like 200, 500, ZM, 1M, Metro A–F, CP train lines (Braga, Guimarães, Marco, Aveiro, Leixões, Douro, Minho, Norte, Vouga), or Unir 4-digit numbers like 5002." };
    }
    if (route.mode === "unir") {
      const at = (state.unirStops || []).filter((s) => s.routes.includes(route.id));
      const names = [...new Set(at.map((s) => s.name))].sort();
      return {
        line: route.short, name: `Unir ${route.short}`, mode: "unir", stopCount: at.length,
        stopsNotInOrder: names.length > 40 ? [...names.slice(0, 40), "…"] : names,
        note: "Unir line: only its stops are known (not their order or the route). There are no live Unir positions and the trip planner doesn't include Unir. For times, use next_departures at one of its stops.",
        ...(at[0] ? { link: stopLink(at[0].id) } : {}),
      };
    }
    const byDir = new Map();
    for (const p of state.patternsByRoute.get(route.id) || []) {
      const cur = byDir.get(p.d);
      if (!cur || (p.n || 0) > (cur.n || 0) || ((p.n || 0) === (cur.n || 0) && p.stops.length > cur.stops.length)) byDir.set(p.d, p);
    }
    const directions = [...byDir.values()].sort((a, b) => a.d - b.d).map((p) => {
      const names = p.stops.map(([id]) => stopName(id)).filter((n, i, a) => !i || n !== a[i - 1]);
      return { headsign: p.h, stopCount: names.length, stops: names.length > 70 ? [...names.slice(0, 35), "…", ...names.slice(-34)] : names };
    });
    const nowMs = now().getTime();
    const liveBuses = route.mode !== "bus" || route.op || route.approx ? null
      : state.buses.filter((b) => ctx.rid(b.route) === route.id && (nowMs - Date.parse(b.ts)) / 1000 <= ctx.STALE_SEC).length;
    const out = { line: route.short, name: route.long, mode: route.mode, ...netOf(route.id), directions, liveBuses, link: `#/line/${encodeURIComponent(route.id)}` };
    const twins = state.routeList.filter((r) => r !== route && r.short === route.short)
      .map((r) => ({ network: r.approx ? "Metrobus" : r.op || (r.mode === "bus" ? "STCP" : r.mode), name: r.long, link: `#/line/${encodeURIComponent(r.id)}` }));
    if (twins.length) out.sameNumberElsewhere = twins;
    if (route.mode === "metro") out.note = "Metro has no live positions.";
    if (route.mode === "train") out.note = "CP train line: timetable only, no live positions or delays.";
    if (route.op === "DTS") out.note = "DTS line (Douro, Tâmega e Sousa): timetable only, no live positions.";
    if (route.approx) out.note = "Metrobus: approximate times only (Metro do Porto publishes just the frequency: every 10 min at weekday peaks 07–10 and 17–20, 15 min otherwise, 06:30–22:00).";
    return out;
  }

  async function nearby_stops({ place, mode } = {}) {
    const p = await resolvePlace(place || "me");
    if (p.error) return p;
    const want = ["bus", "metro", "unir", "train"].includes(mode) ? mode : "any";
    const maxM = want === "metro" || want === "train" ? 3000 : want === "unir" ? 1500 : 800;
    const list = [];
    for (const s of allStops()) {
      if (want !== "any" && s.mode !== want) continue;
      if (Math.abs(s.lat - p.lat) > 0.03 || Math.abs(s.lon - p.lon) > 0.04) continue;
      const m = haversine(p.lat, p.lon, s.lat, s.lon);
      if (m <= maxM) list.push({ s, m });
    }
    list.sort((a, b) => a.m - b.m);
    const stops = list.slice(0, 8).map(({ s, m }) => ({ id: s.id, name: s.name, kind: kindOf(s), lines: linesAt(s), meters: Math.round(m), walkMinutes: walkMin(m), link: stopLink(s.id) }));
    const out = { near: p.label, stops };
    if (!stops.length) out.note = `No ${want === "any" ? "stops or stations" : want === "metro" ? "Metro stations" : want === "train" ? "train stations" : want === "unir" ? "Unir stops" : "STCP bus stops"} within ${maxM >= 1000 ? `${maxM / 1000} km` : `${maxM} m`}.`;
    return out;
  }

  async function find_places({ what, near } = {}) {
    const w = str(what, 80);
    if (w.length < 2) return { error: "bad_arguments", hint: "what is required, e.g. \"pharmacy\", \"restaurant\" or \"McDonald's\"." };
    if (!ctx.places) return { error: "unavailable", hint: "Place search isn't available here." };
    const p = await resolvePlace(near || "me");
    if (p.error) return p;
    let d;
    try { d = await ctx.places(w, p.lat, p.lon); } catch { return { error: "unavailable", hint: "Place search isn't answering right now. Suggest trying again in a minute." }; }
    const results = (d.results || []).map((r) => {
      const m = Math.round(haversine(p.lat, p.lon, r.lat, r.lon));
      const ref = encodePlace({ kind: "ll", lat: r.lat, lon: r.lon, label: r.name });
      return {
        name: r.name, ...(r.kind ? { kind: r.kind } : {}), ...(r.address ? { address: r.address } : {}),
        meters: m, walkMinutes: walkMin(m), ref,
        link: trip.tripHash({ from: p.ref, to: ref }),
      };
    }).sort((a, b) => a.meters - b.meters).slice(0, 6);
    const out = { what: w, near: p.label, searchedAs: d.type === "category" ? "type of place" : "name", results,
      note: "From OpenStreetMap: names and positions only (no opening hours, prices or ratings), and it can be out of date or miss places." };
    if (!results.length) { out.error = "not_found"; out.hint = `Nothing called or of type "${w}" found near ${p.label}. Ask for another name or type.`; }
    return out;
  }

  async function user_context() {
    const d = now();
    const out = { time: hhmm(secondsOfDay(d)), date: isoDate(d), weekday: WEEKDAYS[d.getDay()], dayType: dayTypeFor(d) };
    if (out.dayType === "sunday" && d.getDay() !== 0) out.holiday = true;
    const me = state.me;
    if (!me) out.location = { known: false };
    else {
      let nearest = null;
      for (const s of state.stops) {
        const m = haversine(me.lat, me.lon, s.lat, s.lon);
        if (m < 1500 && (!nearest || m < nearest.m)) nearest = { s, m };
      }
      out.location = {
        known: true, source: me.manual ? "set by the user" : "GPS",
        ...(me.manual && me.label ? { label: me.label } : {}),
      };
      if (!me.manual && me.accuracy > ROUGH_M) {
        // a guess (e.g. from the network): no nearest stop, or the model would plan from a random place
        out.location.approximate = true;
        out.location.hint = `The location is only accurate to about ${Math.round(me.accuracy / 100) / 10} km: don't use it. Ask the user for a nearby stop, street or landmark.`;
      } else if (nearest) {
        out.location.nearestStop = nearest.s.name;
        out.location.nearestStopMeters = Math.round(nearest.m);
      } else out.location.nearestStop = null;
    }
    out.savedPlaces = trip.places.saved().map((p) => p.name);
    out.liveBusesNow = (state.buses || []).filter((b) => (d.getTime() - Date.parse(b.ts)) / 1000 <= ctx.STALE_SEC).length;
    return withNote(out);
  }

  return { search_places, plan_trip, next_departures, line_info, nearby_stops, find_places, user_context };
}
