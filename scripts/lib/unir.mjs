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
