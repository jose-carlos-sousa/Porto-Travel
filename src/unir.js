// Unir stop timetables, proxied from the AMP "Q.Horas UNIR" service
// (paragens.amp.pt/acarto2/get_horarios_prg). It answers one stop and one day
// at a time with the scheduled departures (no live data), as a JSON string
// inside JSON. We slim it and cache it: timetables change rarely.

export const UNIR_HORARIOS = "https://paragens.amp.pt/acarto2/get_horarios_prg";
export const UNIR_TTL = 3600;
const STOP = /^[a-z]{2,4}:\d{1,6}$/;
const DATE = /^\d{4}-\d\d-\d\d$/;

export const validUnirStop = (s) => STOP.test(String(s || ""));
export const validDate = (s) => {
  if (!DATE.test(String(s || ""))) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

const clean = (v, max = 80) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max);

function toSec(chegada, hora, minuto) {
  const m = /^(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(String(chegada || ""));
  if (m) return +m[1] * 3600 + +m[2] * 60 + +(m[3] || 0);
  if (Number.isFinite(+hora) && Number.isFinite(+minuto) && hora !== "" && minuto !== "") return +hora * 3600 + +minuto * 60;
  return null;
}

/**
 * The upstream body (a JSON string of JSON, or JSON) -> { stop: {code, name, zone, lat, lon}, deps: [{ t, line, head }] }
 * t: seconds since midnight of the requested day (can pass 24:00 for after-midnight trips).
 */
export function parseUnirDepartures(body) {
  let d = typeof body === "string" ? JSON.parse(body) : body;
  if (typeof d === "string") d = JSON.parse(d);
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new Error("unexpected answer");
  const seen = new Set();
  const deps = [];
  for (const h of Array.isArray(d.horarios) ? d.horarios : []) {
    const t = toSec(h?.chegada, h?.hora, h?.minuto);
    const line = clean(h?.linha, 12);
    if (t == null || !line) continue;
    const head = clean(h?.destino || h?.abrev);
    const key = h?.trip_id ? `${h.trip_id}|${t}` : `${line}|${head}|${t}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deps.push({ t, line, head });
  }
  deps.sort((a, b) => a.t - b.t || a.line.localeCompare(b.line));
  const num = (v) => (Number.isFinite(+v) && v !== null && v !== "" ? +(+v).toFixed(6) : null);
  return {
    stop: { code: clean(d.prg, 20), name: clean(d.designa), zone: clean(d.zona, 10), lat: num(d.lat), lon: num(d.lon) },
    deps,
  };
}

/** GET /api/unir?stop=prt:190&date=2026-12-04 */
export async function handleUnir(url, ctx, { json, fetchFn = fetch, cache = globalThis.caches?.default } = {}) {
  const stop = url.searchParams.get("stop") || "";
  const date = url.searchParams.get("date") || "";
  if (!validUnirStop(stop) || !validDate(date)) return json({ error: "bad_request" }, 400);
  const key = new Request(`https://cache.internal/api/unir?stop=${encodeURIComponent(stop)}&date=${date}`);
  const hit = cache && (await cache.match(key));
  if (hit) return hit;

  let parsed;
  try {
    const r = await fetchFn(`${UNIR_HORARIOS}?dia=${date}&id=${encodeURIComponent(stop)}`, {
      headers: { Accept: "application/json", "User-Agent": "porto-travel/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return json({ error: `Upstream ${r.status}` }, 502);
    parsed = parseUnirDepartures(await r.text());
  } catch (e) {
    return json({ error: e?.name === "TimeoutError" ? "Upstream timeout" : "Upstream error" }, 502);
  }
  const res = json({ date, ...parsed }, 200, { "Cache-Control": `public, max-age=${UNIR_TTL}` });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
