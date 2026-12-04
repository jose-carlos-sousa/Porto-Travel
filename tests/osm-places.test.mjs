import { test } from "node:test";
import assert from "node:assert/strict";
import { categoryFor, placesFromPhoton, handlePlaces } from "../src/places.js";

test("categoryFor: types in English and Portuguese, names are not types", () => {
  assert.deepEqual(categoryFor("pharmacy"), ["amenity:pharmacy"]);
  assert.deepEqual(categoryFor("Farmácia"), ["amenity:pharmacy"]);
  assert.deepEqual(categoryFor("the nearest pharmacy"), ["amenity:pharmacy"]);
  assert.deepEqual(categoryFor("supermercado mais próximo"), ["shop:supermarket", "shop:convenience"]);
  assert.ok(categoryFor("restaurante"));
  assert.ok(categoryFor("multibanco"));
  assert.equal(categoryFor("McDonald's"), null);
  assert.equal(categoryFor("Pingo Doce"), null);
  assert.equal(categoryFor("Farmácia Avenida"), null);
});

test("placesFromPhoton: sorted by distance, far ones dropped", () => {
  const f = (name, lon, lat, street) => ({ geometry: { coordinates: [lon, lat] }, properties: { name, osm_value: "fast_food", street, city: "Porto" } });
  const r = placesFromPhoton([f("McDonald's", -8.6051, 41.1490, "Rua de Santa Catarina"), f("McDonald's", -8.6047, 41.1804, "Rua Doutor Plácido da Costa"), f("McDonald's", -9.14, 38.72, "Lisboa")], 41.178, -8.596);
  assert.equal(r.length, 2);
  assert.equal(r[0].address, "Rua Doutor Plácido da Costa, Porto");
  assert.ok(r[0].meters < r[1].meters);
});

const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...extra } });
const memCache = () => { const m = new Map(); return { match: async (k) => m.get(k.url)?.clone(), put: async (k, v) => { m.set(k.url, v); } }; };
const ctx = { waitUntil: (p) => p };

test("handlePlaces: a type is a nearby search by tag, a name a text search; bad input is 400", async () => {
  const seen = [];
  const fetchFn = async (u) => {
    seen.push(String(u));
    if (String(u).includes("/reverse")) {
      return new Response(JSON.stringify({ features: [1, 2, 3].map((i) => ({ geometry: { coordinates: [-8.596, 41.178 + i / 1000] }, properties: { name: `P${i}`, osm_value: "pharmacy" } })) }));
    }
    return new Response(JSON.stringify({ features: [{ geometry: { coordinates: [-8.6047, 41.1804] }, properties: { name: "McDonald's" } }] }));
  };
  const cache = memCache();
  const a = await (await handlePlaces(new URL("https://x/api/places?q=farmácia&lat=41.178&lon=-8.596"), ctx, { json, fetchFn, cache })).json();
  assert.equal(a.type, "category");
  assert.deepEqual(a.results.map((p) => p.name), ["P1", "P2", "P3"]);
  assert.match(seen[0], /\/reverse\?lat=41\.178&lon=-8\.596&radius=1\.5&limit=20&osm_tag=amenity%3Apharmacy$/);
  const b = await (await handlePlaces(new URL("https://x/api/places?q=McDonald's&lat=41.178&lon=-8.596"), ctx, { json, fetchFn, cache })).json();
  assert.equal(b.type, "name");
  assert.equal(b.results[0].name, "McDonald's");
  assert.ok(seen[1].includes("/api/?q=McDonald"));
  await handlePlaces(new URL("https://x/api/places?q=farmácia&lat=41.178&lon=-8.596"), ctx, { json, fetchFn, cache });
  assert.equal(seen.length, 2, "cached");
  assert.equal((await handlePlaces(new URL("https://x/api/places?q=x&lat=41.1&lon=-8.6"), ctx, { json, fetchFn, cache })).status, 400);
  assert.equal((await handlePlaces(new URL("https://x/api/places?q=cafe&lat=38.7&lon=-9.1"), ctx, { json, fetchFn, cache })).status, 400);
});

test("handlePlaces: widens the nearby search when little is close; down is 502", async () => {
  const radii = [];
  const fetchFn = async (u) => {
    radii.push(/radius=([\d.]+)/.exec(String(u))[1]);
    return new Response(JSON.stringify({ features: [{ geometry: { coordinates: [-8.6, 41.2] }, properties: { name: "Far ATM" } }] }));
  };
  const r = await (await handlePlaces(new URL("https://x/api/places?q=multibanco&lat=41.178&lon=-8.596"), ctx, { json, fetchFn, cache: memCache() })).json();
  assert.deepEqual(radii, ["1.5", "4"]);
  assert.equal(r.results[0].name, "Far ATM");
  const down = await handlePlaces(new URL("https://x/api/places?q=pharmacy&lat=41.178&lon=-8.596"), ctx, { json, fetchFn: async () => { throw new Error("x"); }, cache: memCache() });
  assert.equal(down.status, 502);
});
