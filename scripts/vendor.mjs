// Copies Leaflet into public/vendor so the app works without a CDN
// (useful later when wrapping it as a mobile app).
import { cpSync, existsSync, mkdirSync } from "node:fs";

const src = "node_modules/leaflet/dist";
const dst = "public/vendor/leaflet";
if (!existsSync(src)) {
  console.warn("leaflet not installed yet, skipping vendor copy");
  process.exit(0);
}
mkdirSync(dst, { recursive: true });
for (const f of ["leaflet.js", "leaflet.css", "images"]) {
  cpSync(`${src}/${f}`, `${dst}/${f}`, { recursive: true });
}
console.log("Leaflet copied to", dst);
