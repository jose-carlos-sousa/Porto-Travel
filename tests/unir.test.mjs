import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLines, slimUnirStops } from "../scripts/lib/unir.mjs";
import { parseUnirDepartures, handleUnir, validUnirStop, validDate } from "../src/unir.js";

test("parseLines: AMP line lists", () => {
  assert.deepEqual(parseLines(" 6001_ 1| 6016_ 2"), ["6001", "6016"]);
  assert.deepEqual(parseLines(" 6001_ 1| 6001_ 2"), ["6001"]);
  assert.deepEqual(parseLines("«»"), []);
  assert.deepEqual(parseLines(null), []);
});

test("slimUnirStops: keeps served stops once, sorted, rounded", () => {
  const f = (code, lines, lon = -8.61348255, lat = 41.23119672, name = "Macau") => ({
    type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
    properties: { codparagem: code, designacao: name, zona_andante: "MAI1", linhas: lines },
  });
  const out = slimUnirStops({ features: [f("mai:6", " 6001_ 1| 6016_ 2"), f("mai:6", " 6001_ 1"), f("mai:7", "«»"), f("bad:1", " 1_ 1", NaN), f("aaa:1", " 1_ 1", -8.5, 41.1, "")] });
  assert.deepEqual(out, [["mai:6", "Macau", 41.2312, -8.61348, "MAI1", "6001 6016"]]);
});

const sample = JSON.stringify(JSON.stringify({
  prg: "prt:190", designa: "Polo Universitário", zona: "PRT3", lat: 41.17513761989619, lon: -8.603771266459143,
  horarios: [
    { trip_id: "4:7322:0:2:0640", chegada: "06:40:00", linha: "7322", hora: 6, minuto: 40, destino: "Paredes pela A4" },
    { trip_id: "A-U:5002:0:2:0600", chegada: "06:00:00", linha: "5002", hora: 6, minuto: 0, destino: "Leça (Zona Comerical)" },
    { trip_id: "A-U:5002:0:2:0600", chegada: "06:00:00", linha: "5002", hora: 6, minuto: 0, destino: "Leça (Zona Comerical)" },
    { trip_id: "x", chegada: "24:10:00", linha: "5002", destino: "Leça" },
    { trip_id: "y", chegada: "", hora: 7, minuto: 5, linha: "5002", destino: "Leça" },
    { trip_id: "z", chegada: "bad", linha: "" },
  ],
}));

test("parseUnirDepartures: double-encoded JSON, dedupe, sort, after midnight", () => {
  const r = parseUnirDepartures(sample);
  assert.deepEqual(r.stop, { code: "prt:190", name: "Polo Universitário", zone: "PRT3", lat: 41.175138, lon: -8.603771 });
  assert.deepEqual(r.deps, [
    { t: 6 * 3600, line: "5002", head: "Leça (Zona Comerical)" },
    { t: 6 * 3600 + 40 * 60, line: "7322", head: "Paredes pela A4" },
    { t: 7 * 3600 + 5 * 60, line: "5002", head: "Leça" },
    { t: 24 * 3600 + 600, line: "5002", head: "Leça" },
  ]);
  assert.deepEqual(parseUnirDepartures("{}").deps, []);
  assert.throws(() => parseUnirDepartures("[1]"));
});

test("validators", () => {
  assert.ok(validUnirStop("prt:190"));
  assert.ok(!validUnirStop("prt:190&x=1"));
  assert.ok(!validUnirStop("../x"));
  assert.ok(validDate("2026-12-04"));
  assert.ok(!validDate("2026-02-30"));
  assert.ok(!validDate("2026-12-4"));
});

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...extra } });
const memCache = () => { const m = new Map(); return { match: async (k) => m.get(k.url)?.clone(), put: async (k, v) => { m.set(k.url, v); } }; };
const ctx = { waitUntil: (p) => p };

test("handleUnir: validates, proxies, caches", async () => {
  let calls = 0, asked;
  const fetchFn = async (u) => { calls++; asked = u; return new Response(sample, { status: 200 }); };
  const cache = memCache();
  const bad = await handleUnir(new URL("https://x/api/unir?stop=prt:190&date=nope"), ctx, { json, fetchFn, cache });
  assert.equal(bad.status, 400);
  const u = new URL("https://x/api/unir?stop=prt:190&date=2026-12-04");
  const r = await handleUnir(u, ctx, { json, fetchFn, cache });
  assert.equal(r.status, 200);
  assert.match(asked, /get_horarios_prg\?dia=2026-12-04&id=prt%3A190$/);
  const body = await r.json();
  assert.equal(body.date, "2026-12-04");
  assert.equal(body.deps.length, 4);
  await handleUnir(u, ctx, { json, fetchFn, cache });
  assert.equal(calls, 1, "second ask comes from the cache");
});

test("handleUnir: upstream trouble is a 502", async () => {
  const r1 = await handleUnir(new URL("https://x/api/unir?stop=prt:1&date=2026-12-04"), ctx, { json, fetchFn: async () => new Response("x", { status: 500 }), cache: memCache() });
  assert.equal(r1.status, 502);
  const r2 = await handleUnir(new URL("https://x/api/unir?stop=prt:1&date=2026-12-04"), ctx, { json, fetchFn: async () => new Response("<html>", { status: 200 }), cache: memCache() });
  assert.equal(r2.status, 502);
});

test("orderUnirLines: stop order per line and direction from the main pattern", async () => {
  const { orderUnirLines } = await import("../scripts/lib/unir.mjs");
  const d = (linha, sentido, padrao, ordem, destino = "Fim") => ({ linha, sentido, padrao, "ordem:": ordem, destino });
  const out = orderUnirLines([
    { code: "b", horarios: [d("5002", "1", "A", 2), d("5002", "1", "A", 2), d("5002", "2", "A", 1, "Início")] },
    { code: "a", horarios: [d("5002", "1", "A", 1), d("5002", "1", "S", 1)] },
    { code: "c", horarios: [d("5002", "1", "A", 3), d("5002", "2", "A", 0, "Início"), { linha: "5002", sentido: "1" }] },
    { code: "z", horarios: [d("5002", "1", "S", 2)] },
  ]);
  assert.deepEqual(out, { "5002": [
    { dir: "1", head: "Fim", stops: ["a", "b", "c"] },
    { dir: "2", head: "Início", stops: ["c", "b"] },
  ] });
});
