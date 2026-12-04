import { test } from "node:test";
import assert from "node:assert/strict";
import { slimSpot } from "../src/sharing.js";

const base = {
  id: "urn:ngsi-ld:OnStreetParking:porto:cmp:7cfe",
  description: { value: "Praça de Mouzinho de Albuquerque" },
  address: { value: { streetAddress: "Pc Mouzinho De Albuquerque 56" } },
  location: { value: { coordinates: [-8.628672688, 41.158897893] } },
  occupiedSpotNumber: { value: 3 },
  totalSpotNumber: { value: 12 },
};

test("slimSpot maps broker entity", () => {
  assert.deepEqual(slimSpot(base), {
    id: "7cfe", name: "Praça de Mouzinho de Albuquerque", lat: 41.158898, lon: -8.628673, vehicles: 3, capacity: 12,
  });
});

test("slimSpot falls back to street address when there is no description", () => {
  const { description, ...e } = base;
  assert.equal(slimSpot(e).name, "Pc Mouzinho De Albuquerque 56");
});

test("slimSpot drops spots without coordinates", () => {
  assert.equal(slimSpot({ ...base, location: {} }), null);
});
