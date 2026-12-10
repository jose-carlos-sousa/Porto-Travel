// Builds public/data/unir-stops.json: every Unir stop with its lines, from the
// AMP stop map (see scripts/lib/unir.mjs), and each line's stops in travel order
// per direction, from one weekday's stop timetables (AMP's "Q.Horas UNIR"; every
// departure there says its position in the trip). Unir timetables are fetched
// per stop at run time by the Worker (/api/unir), since Unir publishes no GTFS.
//
//   npm run unir                     -> stops + stop order (≈11.5k timetable requests, ~30 min)
//   npm run unir -- --no-order       -> stops only, keeping the last stop order
//   npm run unir -- --date=2027-01-13  -> order from that day (default: a Wednesday ahead)
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { UNIR_WFS, slimUnirStops, orderUnirLines } from "./lib/unir.mjs";
import { UNIR_HORARIOS } from "../src/unir.js";

const OUT = "public/data/unir-stops.json";
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}`))?.split("=")[1] ?? (process.argv.includes(`--${k}`) ? true : undefined);

const r = await fetch(UNIR_WFS, { headers: { Accept: "application/json" } });
if (!r.ok) throw new Error(`AMP stop map: HTTP ${r.status}`);
const stops = slimUnirStops(await r.json());
if (stops.length < 1000) throw new Error(`Only ${stops.length} Unir stops: the source looks broken, keeping the old file`);
const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};

const iso = (d) => d.toISOString().slice(0, 10);
function nextWeekday(dow, from = new Date()) { // a regular week, at least 3 days ahead
  const d = new Date(Date.UTC(from.getFullYear(), from.getMonth(), from.getDate() + 3));
  while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}
const plus = (d, n) => new Date(d.getTime() + n * 86400000);

async function timetable(code, date) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${UNIR_HORARIOS}?dia=${date}&id=${encodeURIComponent(code)}`, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let d = await res.json();
      if (typeof d === "string") d = JSON.parse(d);
      // keep only what the ordering needs
      return (d?.horarios || []).map((h) => ({ linha: h.linha, sentido: h.sentido, padrao: h.padrao, "ordem:": h["ordem:"] ?? h.ordem, destino: h.destino }));
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((ok) => setTimeout(ok, 1000 * (attempt + 1)));
    }
  }
}

async function pool(items, n, fn) {
  let i = 0, done = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
      if (++done % 500 === 0) console.log(`  ${done}/${items.length}`);
    }
  }));
}

let lines = old.lines || null, orderMeta = old.meta?.order || null;
if (!arg("no-order")) {
  const wed = arg("date") ? new Date(`${arg("date")}T00:00:00Z`) : nextWeekday(3);
  const days = [iso(wed), iso(plus(wed, 3)), iso(plus(wed, 4))]; // Wednesday, then Saturday, Sunday for stops with no weekday service
  console.log(`Stop order from the timetables of ${days.join(", ")}`);
  const got = new Map();
  let failed = 0;
  for (const day of days) {
    const todo = stops.map((s) => s[0]).filter((c) => !got.get(c)?.length);
    if (!todo.length) break;
    console.log(`${day}: ${todo.length} stops`);
    await pool(todo, 6, async (code) => {
      try { got.set(code, await timetable(code, day)); } catch { failed++; }
    });
  }
  if (failed > stops.length * 0.05) throw new Error(`${failed} timetable requests failed: keeping the old file`);
  lines = orderUnirLines([...got].map(([code, horarios]) => ({ code, horarios })));
  orderMeta = { date: days[0], lines: Object.keys(lines).length, failed };
  console.log(`order: ${orderMeta.lines} lines, ${failed} failed requests`);
}

const out = { meta: { source: "paragens.amp.pt", fetched: iso(new Date()), count: stops.length, ...(orderMeta ? { order: orderMeta } : {}) }, stops, ...(lines ? { lines } : {}) };
writeFileSync(OUT, JSON.stringify(out));
console.log(`unir-stops.json: ${stops.length} stops`);
