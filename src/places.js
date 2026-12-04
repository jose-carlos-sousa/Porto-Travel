// Places near a point (restaurants, pharmacies, McDonald's, …) from OpenStreetMap
// via Photon (komoot): a type ("pharmacy", "farmácia", "restaurante") is a nearby
// search filtered by OSM tag (/reverse with osm_tag); anything else (a name or a
// brand) is a text search biased to the point. (Public Overpass servers were too
// often overloaded to rely on.)

export const PHOTON = "https://photon.komoot.io/api/";
export const PHOTON_NEAR = "https://photon.komoot.io/reverse";
export const PLACES_TTL = 86400;
const UA = "porto-travel/1.0 (travel app; place search)";

// words (normalized: lower case, no accents) -> OSM tag filters
const CATS = [
  [["pharmacy", "pharmacies", "chemist", "farmacia", "farmacias"], ['amenity:pharmacy']],
  [["restaurant", "restaurants", "restaurante", "restaurantes", "place to eat", "somewhere to eat", "comer", "food", "comida"], ['amenity:restaurant']],
  [["fast food", "fast-food", "burger", "burgers", "hamburguer", "hamburgueres"], ['amenity:fast_food']],
  [["cafe", "cafes", "coffee", "cafetaria", "pastelaria", "pastelarias", "bakery", "padaria", "padarias"], ['amenity:cafe', 'shop:bakery', 'shop:pastry']],
  [["bar", "bars", "pub", "pubs", "bares"], ['amenity:bar', 'amenity:pub']],
  [["supermarket", "supermarkets", "supermercado", "supermercados", "grocery", "groceries", "mercearia", "minimercado"], ['shop:supermarket', 'shop:convenience']],
  [["atm", "atms", "cash machine", "multibanco", "cash"], ['amenity:atm']],
  [["bank", "banks", "banco", "bancos"], ['amenity:bank']],
  [["hospital", "hospitals", "hospitais", "emergency", "urgencias", "urgencia"], ['amenity:hospital']],
  [["clinic", "health centre", "health center", "centro de saude", "clinica"], ['amenity:clinic', 'amenity:doctors']],
  [["toilet", "toilets", "wc", "restroom", "bathroom", "casa de banho", "sanitarios"], ['amenity:toilets']],
  [["hotel", "hotels", "hoteis", "hostel", "hostels", "alojamento"], ['tourism:hotel', 'tourism:hostel', 'tourism:guest_house']],
  [["museum", "museums", "museu", "museus"], ['tourism:museum']],
  [["park", "parks", "parque", "parques", "jardim", "garden"], ['leisure:park']],
  [["post office", "correios", "ctt"], ['amenity:post_office']],
  [["petrol station", "gas station", "fuel", "bomba de gasolina", "posto de combustivel"], ['amenity:fuel']],
  [["police", "policia", "psp"], ['amenity:police']],
  [["shopping centre", "shopping center", "mall", "centro comercial", "shopping"], ['shop:mall']],
  [["ice cream", "gelado", "gelados", "gelataria"], ['amenity:ice_cream']],
  [["viewpoint", "miradouro", "view"], ['tourism:viewpoint']],
  [["church", "igreja", "igrejas"], ['amenity:place_of_worship']],
  [["laundry", "lavandaria"], ['shop:laundry']],
  [["parking", "estacionamento", "car park"], ['amenity:parking']],
];
const FILLER = /^(?:the |a |an |o |a |os |as |um |uma |nearest |closest |near(?:by)? |mais proxim[oa]s? |proxim[oa]s? )+|(?: near(?:by)?| perto| proxim[oa]s?| mais proxim[oa]s?)$/g;
export const normText = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** "the nearest farmácia" -> ['amenity:pharmacy'] | null (a name, not a type) */
export function categoryFor(what) {
  const n = normText(what).replace(FILLER, "").trim();
  for (const [words, tags] of CATS) if (words.includes(n)) return tags;
  return null;
}

const R = 6371000, rad = (d) => (d * Math.PI) / 180;
export function meters(lat1, lon1, lat2, lon2) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}
const clean = (v, max = 100) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Photon features -> places sorted by distance (within maxM) */
export function placesFromPhoton(features, lat, lon, maxM = 15000) {
  const out = [];
  const seen = new Set();
  for (const f of features || []) {
    const p = f.properties || {};
    const [plon, plat] = f.geometry?.coordinates || [];
    if (!Number.isFinite(plat) || !Number.isFinite(plon)) continue;
    const name = clean(p.name || "");
    if (!name) continue;
    const m = meters(lat, lon, plat, plon);
    if (m > maxM) continue;
    const key = `${normText(name)}|${Math.round(plat * 2000)}|${Math.round(plon * 2000)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const street = clean([p.street, p.housenumber].filter(Boolean).join(" "));
    out.push({ name, kind: clean(p.osm_value || p.type || "", 30), address: [street, clean(p.city || "")].filter(Boolean).join(", "), lat: +plat.toFixed(6), lon: +plon.toFixed(6), meters: m });
  }
  return out.sort((a, b) => a.meters - b.meters);
}

async function photonNear(tags, lat, lon, fetchFn) {
  let list = [];
  for (const radius of [1.5, 4]) {
    const url = `${PHOTON_NEAR}?lat=${lat}&lon=${lon}&radius=${radius}&limit=20&${tags.map((t) => `osm_tag=${encodeURIComponent(t)}`).join("&")}`;
    const r = await fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`Photon ${r.status}`);
    list = placesFromPhoton((await r.json()).features, lat, lon);
    if (list.length >= 3) break;
  }
  return list;
}

async function photon(q, lat, lon, fetchFn) {
  const url = `${PHOTON}?q=${encodeURIComponent(q)}&lat=${lat}&lon=${lon}&limit=20&location_bias_scale=0.1&zoom=16&bbox=-8.95,40.85,-8.1,41.45`;
  const r = await fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Photon ${r.status}`);
  return placesFromPhoton((await r.json()).features, lat, lon);
}

/** GET /api/places?q=pharmacy&lat=41.17&lon=-8.6 */
export async function handlePlaces(url, ctx, { json, fetchFn = fetch, cache = globalThis.caches?.default } = {}) {
  const q = clean(url.searchParams.get("q"), 80);
  const lat = +url.searchParams.get("lat"), lon = +url.searchParams.get("lon");
  // the Porto metropolitan area, roughly
  if (q.length < 2 || !Number.isFinite(lat) || !Number.isFinite(lon) || lat < 40.7 || lat > 41.6 || lon < -9.1 || lon > -7.9) {
    return json({ error: "bad_request" }, 400);
  }
  const rl = +lat.toFixed(3), rn = +lon.toFixed(3); // ~100 m: nearby asks share the cache
  const key = new Request(`https://cache.internal/api/places?v=2&q=${encodeURIComponent(normText(q))}&lat=${rl}&lon=${rn}`);
  const hit = cache && (await cache.match(key));
  if (hit) return hit;

  const tags = categoryFor(q);
  let results, source;
  try {
    if (tags) {
      results = await photonNear(tags, rl, rn, fetchFn);
      source = "osm-nearby";
    } else {
      results = await photon(q, rl, rn, fetchFn);
      source = "osm-photon";
    }
  } catch {
    return json({ error: "Place search unavailable" }, 502);
  }
  const res = json({ q, type: tags ? "category" : "name", source, results: results.slice(0, 8) }, 200, { "Cache-Control": `public, max-age=${PLACES_TTL}` });
  if (cache) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
