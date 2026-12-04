// Cloudflare Worker: serves the static app (public/) and a small JSON API
// that proxies Porto's FIWARE broker, slims the payload and caches it briefly.
// The API is CORS-enabled so a future mobile app can call it directly.

const BROKER = "https://broker.fiware.urbanplatform.portodigital.pt/v2/entities";
import { slimSpot } from "./sharing.js";
import { handleAgent } from "./agent/handler.js";
import { handleUnir } from "./unir.js";
import { handlePlaces } from "./places.js";
import { fetchStcpBuses } from "./stcp-live.js";
export { AgentQuota } from "./agent/quota.js";

const BUS_TTL = 15; // seconds; vehicles report roughly every 15–30 s, and STCP asks for light use
const SHARING_TTL = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra },
  });

// "stcp:route:200" -> { route: "200" }
function parseAnnotations(list = []) {
  const out = {};
  for (const a of list) {
    const [, key, ...rest] = String(a).split(":");
    out[key] = rest.join(":");
  }
  return out;
}

function slimBus(e) {
  const ann = parseAnnotations(e.annotations?.value);
  const [lon, lat] = e.location?.value?.coordinates || [];
  return {
    id: e.fleetVehicleId?.value ?? e.id.split(":").pop(),
    route: ann.route ?? null,
    dir: ann.sentido != null ? Number(ann.sentido) : null,
    trip: ann.nr_viagem ?? null,
    lat,
    lon,
    bearing: e.bearing?.value ?? e.heading?.value ?? null,
    speed: e.speed?.value ?? null, // km/h as reported
    ts: e.observationDateTime?.value ?? null,
  };
}

// The broker drops connections now and then: try twice.
async function brokerFetch(url) {
  let r;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      r = await fetch(url, { headers: { Accept: "application/json" } });
      if (r.ok) return r;
    } catch (err) {
      if (attempt) throw err;
    }
  }
  return r;
}

async function fetchBuses(ctx) {
  const cache = caches.default;
  const key = new Request("https://cache.internal/api/buses");
  const hit = await cache.match(key);
  if (hit) return hit;

  // STCP's own feed first (it's what stcp.pt's map uses); the city's broker if that fails
  let buses, source;
  try {
    buses = await fetchStcpBuses();
    source = "stcp";
  } catch {
    const r = await brokerFetch(`${BROKER}?q=vehicleType==bus&limit=1000`);
    if (!r.ok) return json({ error: `Upstream ${r.status}` }, 502);
    buses = (await r.json()).map(slimBus).filter((b) => Number.isFinite(b.lat) && Number.isFinite(b.lon));
    source = "fiware";
  }

  const res = json(
    { updatedAt: new Date().toISOString(), source, count: buses.length, buses },
    200,
    { "Cache-Control": `public, max-age=${BUS_TTL}` }
  );
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function fetchSharing(ctx) {
  const cache = caches.default;
  const key = new Request("https://cache.internal/api/sharing");
  const hit = await cache.match(key);
  if (hit) return hit;

  const url = `${BROKER}?q=allowedVehicleType==twoWheeledVehicle&type=OnStreetParking&limit=1000`;
  const r = await brokerFetch(url);
  if (!r.ok) return json({ error: `Upstream ${r.status}` }, 502);
  const spots = (await r.json()).map(slimSpot).filter(Boolean);
  const res = json({ updatedAt: new Date().toISOString(), spots }, 200, { "Cache-Control": `public, max-age=${SHARING_TTL}` });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

// ---------- geocoding (address search) ----------
// Photon (komoot, OpenStreetMap data) allows search-as-you-type, unlike Nominatim.
// Results are limited to the area STCP serves and cached for a day.
const PHOTON = "https://photon.komoot.io/api/";
const BBOX = "-8.76,41.03,-8.45,41.31"; // Porto, Matosinhos, Maia, Gondomar, Valongo, Gaia
const GEO_TTL = 86400;

function photonLabel(p) {
  const street = p.street ? `${p.street}${p.housenumber ? " " + p.housenumber : ""}` : "";
  const name = p.name || street || p.city || "";
  const parts = [];
  if (street && street !== name) parts.push(street);
  if (p.district && p.district !== name) parts.push(p.district);
  if (p.city && p.city !== name) parts.push(p.city);
  return { name, sub: parts.join(", ") };
}

async function geocode(q, ctx) {
  q = q.trim().slice(0, 100);
  if (q.length < 3) return json({ results: [] });
  const cache = caches.default;
  const key = new Request(`https://cache.internal/geocode?q=${encodeURIComponent(q.toLowerCase())}`);
  const hit = await cache.match(key);
  if (hit) return hit;

  const url = `${PHOTON}?q=${encodeURIComponent(q)}&limit=12&bbox=${BBOX}&lat=41.15&lon=-8.61`;
  const r = await fetch(url, { headers: { "User-Agent": "porto-bus-live/1.0", Accept: "application/json" } });
  if (!r.ok) return json({ error: `Geocoder ${r.status}` }, 502);
  const data = await r.json();

  const seen = new Set();
  const results = [];
  for (const f of data.features || []) {
    const [lon, lat] = f.geometry?.coordinates || [];
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const { name, sub } = photonLabel(f.properties || {});
    const dedupe = `${name}|${f.properties?.city || ""}`.toLowerCase(); // streets come in many segments
    if (!name || seen.has(dedupe)) continue;
    seen.add(dedupe);
    results.push({ name, sub, lat: +lat.toFixed(6), lon: +lon.toFixed(6), kind: f.properties?.osm_value || f.properties?.type });
    if (results.length >= 6) break;
  }
  const res = json({ results }, 200, { "Cache-Control": `public, max-age=${GEO_TTL}` });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // The assistant has its own origin and CORS rules (not "*"): see src/agent/handler.js.
    if (url.pathname === "/api/agent") return handleAgent(request, env);

    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (url.pathname === "/api/buses") {
      try {
        return await fetchBuses(ctx);
      } catch (err) {
        return json({ error: String(err?.message || err) }, 502);
      }
    }

    if (url.pathname === "/api/sharing") {
      try {
        return await fetchSharing(ctx);
      } catch (err) {
        return json({ error: String(err?.message || err) }, 502);
      }
    }

    if (url.pathname === "/api/geocode") {
      try {
        return await geocode(url.searchParams.get("q") || "", ctx);
      } catch (err) {
        return json({ error: String(err?.message || err) }, 502);
      }
    }

    if (url.pathname === "/api/unir") return handleUnir(url, ctx, { json });
    if (url.pathname === "/api/places") return handlePlaces(url, ctx, { json });

    if (url.pathname === "/api/health") return json({ ok: true });

    if (url.pathname.startsWith("/api/")) return json({ error: "Not found" }, 404);

    return env.ASSETS.fetch(request);
  },
};
