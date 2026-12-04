import { test } from "node:test";
import assert from "node:assert/strict";
import { encodePlace, decodePlace, createPlaces } from "../public/js/places.js";

const stopById = new Map([["0AAL2", { id: "0AAL2", name: "AV. ALIADOS", lat: 41.14823, lon: -8.61076, mode: "bus" }],
  ["M5766", { id: "M5766", name: "Aliados", lat: 41.14858, lon: -8.610945, mode: "metro" }]]);

const memStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? structuredClone(m.get(k)) : d), set: (k, v) => m.set(k, structuredClone(v)) }; };

test("encode/decode: my location", () => {
  assert.equal(encodePlace({ kind: "me" }), "me");
  assert.deepEqual(decodePlace("me", stopById), { kind: "me", label: "My location" });
});

test("encode/decode: stop", () => {
  assert.equal(encodePlace({ kind: "stop", stopId: "M5766" }), "stop:M5766");
  assert.deepEqual(decodePlace("stop:M5766", stopById),
    { kind: "stop", stopId: "M5766", label: "Aliados", lat: 41.14858, lon: -8.610945, mode: "metro" });
  assert.equal(decodePlace("stop:NOPE", stopById), null);
});

test("encode/decode: point with a label containing commas", () => {
  const p = { kind: "ll", lat: 41.178, lon: -8.598, label: "FEUP, Rua Dr. Roberto Frias" };
  const s = encodePlace(p);
  assert.equal(s, "ll:41.178,-8.598,FEUP, Rua Dr. Roberto Frias");
  assert.deepEqual(decodePlace(s, stopById), p);
  assert.equal(decodePlace("ll:abc,1,x", stopById), null);
});

test("saved places: save, list, remove", () => {
  const places = createPlaces(memStore());
  const home = places.save({ name: "Home", icon: "home", place: { kind: "ll", lat: 41.16, lon: -8.62, label: "Rua X" } });
  assert.equal(places.saved().length, 1);
  assert.equal(places.saved()[0].name, "Home");
  assert.equal(places.saved()[0].icon, "home");
  // saving another "home" replaces the old one
  places.save({ name: "Home", icon: "home", place: { kind: "ll", lat: 41.17, lon: -8.63, label: "Rua Y" } });
  assert.equal(places.saved().length, 1);
  assert.equal(places.saved()[0].place.label, "Rua Y");
  places.remove(places.saved()[0].id);
  assert.equal(places.saved().length, 0);
  assert.ok(home.id);
});

test("recent trips: newest first, deduped, max 5", () => {
  const places = createPlaces(memStore());
  for (let i = 0; i < 7; i++) places.pushRecent("me", `stop:S${i}`);
  places.pushRecent("me", "stop:S3");
  const r = places.recents();
  assert.equal(r.length, 5);
  assert.deepEqual(r[0], { from: "me", to: "stop:S3" });
  assert.equal(r.filter((x) => x.to === "stop:S3").length, 1);
});
