// Smoke test on the real built data (skipped if `npm run gtfs` hasn't been run).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { buildNetwork, plan, pickSuggestions } from "../public/js/planner.js";

const DATA = new URL("../public/data/", import.meta.url);
const have = existsSync(new URL("tt-weekday.json", DATA));
const load = (f) => JSON.parse(readFileSync(new URL(f, DATA)));

const FEUP = { lat: 41.178, lon: -8.598 };
const ALIADOS = { lat: 41.1486, lon: -8.611 };

test("FEUP → Aliados on a weekday morning", { skip: !have && "no built data" }, () => {
  const t0 = performance.now();
  const net = buildNetwork(load("stops.json"), [{ tt: load("tt-weekday.json"), offset: 0 }]);
  const t1 = performance.now();
  const opts = plan(net, { from: FEUP, to: ALIADOS, depart: 9 * 3600 });
  const t2 = performance.now();
  console.log(`buildNetwork ${(t1 - t0).toFixed(0)} ms, plan ${(t2 - t1).toFixed(0)} ms, ${opts.length} options`);
  for (const s of pickSuggestions(opts)) {
    const o = s.option;
    console.log(`  ${s.label}: ${(o.arrive - o.depart) / 60 | 0} min, walk ${o.walkMeters} m, ` +
      o.legs.map((l) => (l.type === "walk" ? `walk ${l.meters}m` : `${l.mode} ${l.route} ${l.board}→${l.alight}`)).join(" · "));
  }
  assert.ok(opts.length >= 1);
  assert.ok(opts.every((o) => o.rides <= 3));
  assert.ok(t2 - t1 < 300, `plan took ${t2 - t1} ms`);
  assert.ok(opts.some((o) => o.legs.some((l) => l.mode === "metro")), "some option uses the Metro");
  assert.ok(opts.every((o) => o.arrive > 9 * 3600 && o.arrive < 10.5 * 3600));
});

const SAO_BENTO = { lat: 41.1456, lon: -8.6102 };
const BRAGA = { lat: 41.5480, lon: -8.4346 }; // Braga station

test("São Bento → Braga takes the train, with its number", { skip: !have && "no built data" }, () => {
  const net = buildNetwork(load("stops.json"), [{ tt: load("tt-weekday.json"), offset: 0 }]);
  const opts = plan(net, { from: SAO_BENTO, to: BRAGA, depart: 9 * 3600 });
  const ride = opts[0]?.legs.find((l) => l.type === "ride");
  assert.ok(ride, "found a trip");
  assert.equal(ride.mode, "train");
  assert.equal(ride.route, "CBraga");
  assert.match(ride.train, /^\d+$/);
  assert.ok(opts[0].arrive - opts[0].depart < 90 * 60, "about an hour by train");
});

test("CP trains are in the data with their stations", { skip: !have && "no built data" }, () => {
  const routes = load("routes.json");
  const trains = routes.routes.filter((r) => r.mode === "train").map((r) => r.short);
  for (const l of ["Braga", "Guimarães", "Marco", "Aveiro", "Leixões"]) assert.ok(trains.includes(l), `line ${l}`);
  const names = load("stops.json").filter((s) => s.mode === "train").map((s) => s.name);
  for (const n of ["Porto São Bento", "Porto Campanhã", "Ermesinde", "Espinho"]) assert.ok(names.includes(n), `station ${n}`);
  assert.ok(routes.meta.feeds.cp?.end, "cp feed validity");
});
