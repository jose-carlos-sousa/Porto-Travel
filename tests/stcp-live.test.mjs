import { test } from "node:test";
import assert from "node:assert/strict";
import { slimStcpVehicle, fetchStcpBuses } from "../src/stcp-live.js";

const V = { vehicle_id: "200_0_1|347|D1|T12|N10", route_id: "200", direction_id: 0, latitude: 41.1545, longitude: -8.6439, bearing: 276, timestamp: null };

test("slimStcpVehicle: STCP vehicle -> app bus, timestamped when fetched", () => {
  assert.deepEqual(slimStcpVehicle(V, "2026-12-04T15:00:00.000Z"), {
    id: "200_0_1|347|D1|T12|N10", route: "200", dir: 0, trip: "200_0_1|347|D1|T12|N10",
    lat: 41.1545, lon: -8.6439, bearing: 276, speed: null, ts: "2026-12-04T15:00:00.000Z",
  });
  assert.equal(slimStcpVehicle({ ...V, latitude: null }, "x"), null);
  assert.equal(slimStcpVehicle({ ...V, timestamp: 1764860400 }, "x").ts, "2025-12-04T15:00:00.000Z");
});

test("fetchStcpBuses: throws on errors and empty answers so the broker fallback runs", async () => {
  const ok = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  assert.equal((await fetchStcpBuses(ok({ success: true, vehicles: [V] }))).length, 1);
  await assert.rejects(fetchStcpBuses(ok({}, 503)));
  await assert.rejects(fetchStcpBuses(ok({ success: false })));
  await assert.rejects(fetchStcpBuses(ok({ success: true, vehicles: [] })));
});
