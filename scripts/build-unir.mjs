// Builds public/data/unir-stops.json: every Unir stop with its lines, from the
// AMP stop map (see scripts/lib/unir.mjs). Unir timetables are fetched per stop
// at run time by the Worker (/api/unir), since Unir publishes no GTFS.
//
//   npm run unir
import { writeFileSync } from "node:fs";
import { UNIR_WFS, slimUnirStops } from "./lib/unir.mjs";

const r = await fetch(UNIR_WFS, { headers: { Accept: "application/json" } });
if (!r.ok) throw new Error(`AMP stop map: HTTP ${r.status}`);
const stops = slimUnirStops(await r.json());
if (stops.length < 1000) throw new Error(`Only ${stops.length} Unir stops: the source looks broken, keeping the old file`);
const out = { meta: { source: "paragens.amp.pt", fetched: new Date().toISOString().slice(0, 10), count: stops.length }, stops };
writeFileSync("public/data/unir-stops.json", JSON.stringify(out));
console.log(`unir-stops.json: ${stops.length} stops`);
