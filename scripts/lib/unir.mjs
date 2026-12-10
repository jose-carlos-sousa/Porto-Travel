// Unir (the Área Metropolitana do Porto bus network) stops, from the AMP stop map
// (paragens.amp.pt, the GeoServer behind "Q.Horas UNIR"). Unir publishes no GTFS,
// so the app gets stops from here and each stop's timetable on demand (src/unir.js).

export const UNIR_WFS = "https://paragens.amp.pt/geoserver/paragens/ows?service=WFS&version=1.0.0"
  + "&request=GetFeature&typeName=paragens:paragens_geoserver&outputFormat=application/json&srsName=EPSG:4326";

/** " 6001_ 1| 6016_ 2" -> ["6001", "6016"] ("«»" = no lines) */
export function parseLines(s) {
  const out = new Set();
  for (const part of String(s || "").split("|")) {
    const m = /^\s*([0-9A-Za-z]+)_/.exec(part);
    if (m) out.add(m[1]);
  }
  return [...out].sort();
}

/**
 * GeoJSON FeatureCollection (EPSG:4326) -> [[code, name, lat, lon, zone, "6001 6016"], ...]
 * Stops without lines are left out; one row per stop code.
 */
export function slimUnirStops(geo) {
  const seen = new Set();
  const out = [];
  for (const f of geo?.features || []) {
    const p = f.properties || {};
    const [lon, lat] = f.geometry?.coordinates || [];
    const code = String(p.codparagem || "").trim();
    const name = String(p.designacao || p.nome_abrev || "").trim();
    if (!code || !name || seen.has(code)) continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const lines = parseLines(p.linhas);
    if (!lines.length) continue;
    seen.add(code);
    out.push([code, name, +lat.toFixed(5), +lon.toFixed(5), String(p.zona_andante || "").trim(), lines.join(" ")]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

/**
 * Each line's stops in travel order, from the stop timetables (get_horarios_prg).
 * Every departure carries its line, direction (sentido), pattern (padrao) and the
 * stop's position in that pattern ("ordem:"). Per line and direction we keep the
 * pattern with the most stops (ties: the one with most departures).
 *
 * timetables: [{ code: "mat:114", horarios: [...] }]
 * -> { "5002": [{ dir: "1", head: "Polo Univ. v/Custóias", stops: ["mat:114", …] }, …] }
 */
export function orderUnirLines(timetables) {
  const pats = new Map(); // line|dir|padrao -> { line, dir, at: Map(code -> ordem), heads: Map, n }
  for (const { code, horarios } of timetables) {
    for (const h of horarios || []) {
      const line = String(h?.linha ?? "").trim();
      const dir = String(h?.sentido ?? "").trim();
      const ordem = Number(h?.["ordem:"] ?? h?.ordem);
      if (!line || !dir || !Number.isFinite(ordem)) continue;
      const key = `${line}|${dir}|${String(h?.padrao ?? "").trim()}`;
      let p = pats.get(key);
      if (!p) pats.set(key, (p = { line, dir, at: new Map(), heads: new Map(), n: 0 }));
      p.n++;
      if (!p.at.has(code) || ordem < p.at.get(code)) p.at.set(code, ordem);
      const head = String(h?.destino || h?.abrev || "").trim();
      if (head) p.heads.set(head, (p.heads.get(head) || 0) + 1);
    }
  }
  const best = new Map(); // line|dir -> pattern
  for (const p of pats.values()) {
    const k = `${p.line}|${p.dir}`, b = best.get(k);
    if (!b || p.at.size > b.at.size || (p.at.size === b.at.size && p.n > b.n)) best.set(k, p);
  }
  const out = {};
  for (const p of [...best.values()].sort((a, b) => a.dir.localeCompare(b.dir))) {
    const head = [...p.heads].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    const stops = [...p.at].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([c]) => c);
    (out[p.line] ||= []).push({ dir: p.dir, head, stops });
  }
  return out;
}
