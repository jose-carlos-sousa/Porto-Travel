import { test } from "node:test";
import assert from "node:assert/strict";
import { vehicleIcon, bearingBetween, shortestAngle, lerpLatLng } from "../public/js/markers.js";

test("vehicleIcon: a pill with the line number when zoomed in", () => {
  const i = vehicleIcon({ label: "205", color: "#187EC2", zoom: 15 });
  assert.match(i.html, /veh-pill/);
  assert.match(i.html, />205</);
  assert.match(i.html, /background:#187EC2/);
  assert.equal(i.anchor[0], i.size[0] / 2);
  assert.equal(i.anchor[1], i.size[1] / 2);
});

test("vehicleIcon: a dot without text when zoomed out", () => {
  const i = vehicleIcon({ label: "205", color: "#187EC2", zoom: 12 });
  assert.match(i.html, /veh-dot/);
  assert.doesNotMatch(i.html, /205/);
});

test("vehicleIcon: heading arrow only with a bearing", () => {
  assert.doesNotMatch(vehicleIcon({ label: "1", color: "#000", zoom: 15 }).html, /veh-arrow/);
  assert.doesNotMatch(vehicleIcon({ label: "1", color: "#000", zoom: 15, bearing: NaN }).html, /veh-arrow/);
  assert.match(vehicleIcon({ label: "1", color: "#000", zoom: 15, bearing: 90 }).html, /--b:90deg/);
  assert.match(vehicleIcon({ label: "1", color: "#000", zoom: 12, bearing: 90 }).html, /veh-arrow/);
});

test("vehicleIcon: escapes text, train glyph, stale and selected classes", () => {
  const i = vehicleIcon({ label: "<b>", color: "#000\" onload=\"x", zoom: 15, glyph: "train", stale: true, selected: true });
  assert.doesNotMatch(i.html, /<b>/);
  assert.doesNotMatch(i.html, /onload="x/);
  assert.match(i.html, /veh-train/);
  assert.match(i.html, /class="veh[^"]*stale/);
  assert.match(i.html, /class="veh[^"]*sel/);
});

test("vehicleIcon: wider pill for longer labels", () => {
  assert.ok(vehicleIcon({ label: "5002", color: "#000", zoom: 15 }).size[0] > vehicleIcon({ label: "D", color: "#000", zoom: 15 }).size[0]);
});

test("shortestAngle: turns the short way round", () => {
  assert.equal(shortestAngle(350, 10), 370);
  assert.equal(shortestAngle(10, 350), -10);
  assert.equal(shortestAngle(720 + 90, 100), 820);
  assert.equal(shortestAngle(0, 180), 180);
});

test("bearingBetween: compass bearing, null for tiny moves", () => {
  const a = { lat: 41.15, lon: -8.61 };
  assert.ok(Math.abs(bearingBetween(a, { lat: 41.151, lon: -8.61 }) - 0) < 1);
  assert.ok(Math.abs(bearingBetween(a, { lat: 41.15, lon: -8.608 }) - 90) < 1);
  assert.ok(Math.abs(bearingBetween(a, { lat: 41.149, lon: -8.61 }) - 180) < 1);
  assert.ok(Math.abs(bearingBetween(a, { lat: 41.15, lon: -8.612 }) - 270) < 1);
  assert.equal(bearingBetween(a, { lat: 41.15003, lon: -8.61 }), null);
  assert.equal(bearingBetween(null, a), null);
});

test("lerpLatLng: interpolates", () => {
  assert.deepEqual(lerpLatLng([0, 0], [10, 20], 0.5), [5, 10]);
  assert.deepEqual(lerpLatLng([0, 0], [10, 20], 1), [10, 20]);
});

test("arrowRadius: the arrow sits just outside the pill's edge in any direction", async () => {
  const { arrowRadius } = await import("../public/js/markers.js");
  assert.equal(arrowRadius(60, 24, 0), 12 + 3);
  assert.equal(arrowRadius(60, 24, 180), 12 + 3);
  assert.equal(arrowRadius(60, 24, 90), 30 + 3);
  assert.equal(arrowRadius(60, 24, 270), 30 + 3);
  const diag = arrowRadius(60, 24, 45);
  assert.ok(diag > 15 && diag < 33);
});

test("vehicleIcon: pill arrows carry their edge distance", () => {
  assert.match(vehicleIcon({ label: "205", color: "#000", zoom: 15, bearing: 90 }).html, /--r:\d+px/);
});
