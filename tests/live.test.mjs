import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLive } from "../public/js/live.js";

const H = (h, m = 0) => h * 3600 + m * 60;
const walk = (start, end, meters, from, to) => ({ type: "walk", start, end, meters, from, to });
const ride = (route, start, end, board, alight, mode = "bus") =>
  ({ type: "ride", route, mode, dir: 0, start, end, board, alight, tripId: `${route}:1` });

// leave 08:00, walk 4 min, 205 08:04→08:20 at A→B, change at B (same stop), 300 08:25→08:40
const twoRides = () => ({
  depart: H(8), arrive: H(8, 40), rides: 2, walkMeters: 320, key: "k",
  legs: [walk(H(8), H(8, 4), 320, { lat: 0, lon: 0 }, { stopId: "A" }),
    ride("205", H(8, 4), H(8, 20), "A", "B"), ride("300", H(8, 25), H(8, 40), "B", "C")],
});
const live = (list) => (route, dir, stop) => (route === "205" && stop === "A" ? list : []);
const NOW = H(7, 59);

test("late live bus shifts the first ride; later scheduled ride still caught", () => {
  const { option, status } = applyLive(twoRides(), live([{ eta: 8 * 60, busId: "1831" }]), NOW); // 08:07 = 3 min late
  assert.equal(status, "live");
  assert.equal(option.legs[1].start, H(8, 7));
  assert.equal(option.legs[1].end, H(8, 23));
  assert.equal(option.legs[1].live, true);
  assert.equal(option.legs[1].busId, "1831");
  assert.equal(option.legs[0].start, H(8, 3)); // leave later
  assert.equal(option.depart, H(8, 3));
  assert.equal(option.arrive, H(8, 40));
});

test("live bus arriving before you can walk to the stop → missed", () => {
  const { status } = applyLive(twoRides(), live([{ eta: 2 * 60, busId: "1831" }]), NOW); // 08:01, walk takes 4 min
  assert.equal(status, "missed");
});

test("delay that breaks the next change → broken", () => {
  const { status } = applyLive(twoRides(), live([{ eta: 14 * 60, busId: "1831" }]), NOW); // 08:13, alight 08:29 > 08:25
  assert.equal(status, "broken");
});

test("only ride: arrival and final walk shift with the delay", () => {
  const o = { depart: H(8), arrive: H(8, 25), rides: 1, walkMeters: 400, key: "k",
    legs: [walk(H(8), H(8, 4), 320, {}, { stopId: "A" }), ride("205", H(8, 4), H(8, 20), "A", "B"), walk(H(8, 20), H(8, 25), 80, { stopId: "B" }, {})] };
  const { option, status } = applyLive(o, live([{ eta: 7 * 60, busId: "9" }]), NOW); // 08:06 = 2 min late
  assert.equal(status, "live");
  assert.equal(option.legs[2].start, H(8, 22));
  assert.equal(option.arrive, H(8, 27));
});

test("metro first ride stays scheduled", () => {
  const o = twoRides(); o.legs[1].mode = "metro";
  const { option, status } = applyLive(o, live([{ eta: 8 * 60, busId: "1" }]), NOW);
  assert.equal(status, "scheduled");
  assert.equal(option.legs[1].start, H(8, 4));
});

test("no live bus within 10 min of the schedule → scheduled", () => {
  const { option, status } = applyLive(twoRides(), live([{ eta: 25 * 60, busId: "1" }]), NOW);
  assert.equal(status, "scheduled");
  assert.equal(option.legs[1].live, undefined);
});

test("does not mutate the input option", () => {
  const o = twoRides();
  applyLive(o, live([{ eta: 8 * 60, busId: "1831" }]), NOW);
  assert.equal(o.legs[1].start, H(8, 4));
});
