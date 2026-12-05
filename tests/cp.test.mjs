import { test } from "node:test";
import assert from "node:assert/strict";
import { fixName, lineFor, prepareCpFeed } from "../scripts/lib/cp.mjs";
import { buildTimetable, serviceDateFor } from "../scripts/lib/timetable.mjs";
import { buildNetwork, departuresAt } from "../public/js/planner.js";

test("fixName puts accents back", () => {
  assert.equal(fixName("Porto Sao Bento"), "Porto São Bento");
  assert.equal(fixName("Porto Campanha"), "Porto Campanhã");
  assert.equal(fixName("Hospital Sao Joao"), "Hospital São João");
  assert.equal(fixName("Espinho"), "Espinho");
});

test("lineFor: urban lines, regional corridors, no AP/IC", () => {
  assert.equal(lineFor("Linha de Braga", "109", [], []), "Braga");
  assert.equal(lineFor("U", "109", ["94_2006", "94_21071"], []), "Leixoes");
  assert.equal(lineFor("U", "109", ["94_2006", "94_38000"], []), "Aveiro");
  assert.equal(lineFor("Linha de Sintra", "109", [], []), null);
  assert.equal(lineFor("IR", "2", [], ["Porto Campanha", "Valenca"]), "Minho");
  assert.equal(lineFor("IR", "2", [], ["Marco de Canaveses", "Regua"]), "Douro");
  assert.equal(lineFor("R", "2", [], ["Espinho - Vouga", "Oliveira de Azemeis"]), "Vouga");
  assert.equal(lineFor("R", "2", [], ["Porto Campanha", "Coimbra-B"]), "Norte");
  assert.equal(lineFor("AP", "2", [], ["Porto Campanha", "Lisboa Santa Apolonia"]), null);
  assert.equal(lineFor("IC", "2", [], ["Braga", "Lisboa Santa Apolonia"]), null);
});

const stop = (id, name, lat, lon) => ({ stop_id: id, stop_code: "", stop_name: name, stop_lat: String(lat), stop_lon: String(lon) });
const feed = {
  prefix: "C", mode: "train", trainNumbers: true,
  feedInfo: {},
  routesRaw: [
    { route_id: "r-braga", route_short_name: "Linha de Braga", route_type: "109" },
    { route_id: "r-ap", route_short_name: "AP", route_type: "2" },
    { route_id: "r-sintra", route_short_name: "Linha de Sintra", route_type: "109" },
    { route_id: "r-douro", route_short_name: "IR", route_type: "2" },
    { route_id: "r-far", route_short_name: "R", route_type: "2" },
  ],
  stopsRaw: [
    stop("94_1008", "Porto Sao Bento", 41.1456, -8.6102),
    stop("94_2006", "Porto Campanha", 41.1487, -8.5848),
    stop("94_4002", "Ermesinde", 41.2170, -8.5542),
    stop("94_9001", "Marco de Canaveses", 41.1810, -8.1369),
    stop("94_10009", "Regua", 41.1586, -7.7836),
    stop("94_30007", "Lisboa Santa Apolonia", 38.7140, -9.1226),
    stop("94_66001", "Sintra", 38.7990, -9.3850),
    stop("94_66002", "Cacem", 38.7680, -9.3000),
  ],
  trips: [
    { trip_id: "out", route_id: "r-braga", service_id: "s1", trip_headsign: "Ermesinde", trip_short_name: "15201", direction_id: "" },
    { trip_id: "in", route_id: "r-braga", service_id: "s1", trip_headsign: "Porto Sao Bento", trip_short_name: "15200", direction_id: "" },
    { trip_id: "ap", route_id: "r-ap", service_id: "s1", trip_headsign: "Lisboa Santa Apolonia", trip_short_name: "120", direction_id: "" },
    { trip_id: "sintra", route_id: "r-sintra", service_id: "s1", trip_headsign: "Sintra", trip_short_name: "18000", direction_id: "" },
    { trip_id: "marco-out", route_id: "r-braga", service_id: "s1", trip_headsign: "Marco de Canaveses", trip_short_name: "15401", direction_id: "" },
    { trip_id: "douro", route_id: "r-douro", service_id: "s1", trip_headsign: "Regua", trip_short_name: "990", direction_id: "" },
    { trip_id: "far", route_id: "r-far", service_id: "s1", trip_headsign: "Lisboa Santa Apolonia", trip_short_name: "5000", direction_id: "" },
  ],
  calendar: [{ service_id: "s1", monday: "1", tuesday: "1", wednesday: "1", thursday: "1", friday: "1", saturday: "0", sunday: "0", start_date: "20261201", end_date: "20261231" }],
  calendarDates: [],
  stopTimesText: [
    "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign,pickup_type,drop_off_type,shape_dist_traveled",
    "out,08:00:00,08:00:00,94_1008,0,,0,0,", "out,08:05:00,08:05:00,94_2006,1,,0,0,", "out,08:15:00,08:15:00,94_4002,2,,0,0,",
    "in,07:00:00,07:00:00,94_4002,0,,0,0,", "in,07:10:00,07:10:00,94_2006,1,,0,0,", "in,07:15:00,07:15:00,94_1008,2,,0,0,",
    "ap,09:00:00,09:00:00,94_2006,0,,0,0,", "ap,12:00:00,12:00:00,94_30007,1,,0,0,",
    "sintra,10:00:00,10:00:00,94_66002,0,,0,0,", "sintra,10:20:00,10:20:00,94_66001,1,,0,0,",
    "marco-out,09:00:00,09:00:00,94_1008,0,,0,0,", "marco-out,09:05:00,09:05:00,94_2006,1,,0,0,", "marco-out,10:00:00,10:00:00,94_9001,2,,0,0,",
    "douro,10:10:00,10:10:00,94_9001,0,,0,0,", "douro,11:00:00,11:00:00,94_10009,1,,0,0,",
    "far,13:00:00,13:00:00,94_66002,0,,0,0,", "far,14:00:00,14:00:00,94_30007,1,,0,0,",
  ].join("\n"),
};

test("prepareCpFeed keeps Porto trains, groups them into lines, adds directions and shapes", () => {
  const f = prepareCpFeed(feed);
  assert.deepEqual(f.trips.map((t) => t.trip_id).sort(), ["douro", "in", "marco-out", "out"]); // no AP, Lisbon urban or far regional
  const byId = Object.fromEntries(f.trips.map((t) => [t.trip_id, t]));
  assert.equal(byId.out.route_id, "Braga");
  assert.equal(byId.douro.route_id, "Douro"); // calls at Marco, where an urban line ends
  assert.equal(byId.out.direction_id, "0"); // away from São Bento
  assert.equal(byId.in.direction_id, "1");
  assert.equal(byId.in.trip_headsign, "Porto São Bento");
  assert.deepEqual(f.routesRaw.map((r) => r.route_short_name), ["Braga", "Douro"]);
  assert.ok(f.stopsRaw.every((s) => s.stop_id !== "94_30007" && s.stop_id !== "94_66001"));
  assert.equal(f.stopsRaw.find((s) => s.stop_id === "94_2006").stop_name, "Porto Campanhã");
  assert.ok(f.shapesRaw.some((p) => p.shape_id === byId.out.shape_id));
  assert.ok(!/(^|\n)ap,/.test(f.stopTimesText) && /(^|\n)out,/.test(f.stopTimesText));
});

test("train numbers stay with their trips in the timetable and come out of departures", () => {
  const f = prepareCpFeed(feed);
  f.stopTimes = f.stopTimesText.split("\n").slice(1).map((l) => {
    const [trip_id, arrival_time, departure_time, stop_id, stop_sequence] = l.split(",");
    return { trip_id, arrival_time, departure_time, stop_id, stop_sequence };
  });
  // a second, earlier trip on the same pattern: sorting must move its number too
  f.trips.push({ ...f.trips.find((t) => t.trip_id === "out"), trip_id: "early", trip_short_name: "15199" });
  for (const [s, t] of [["94_1008", "06:00:00"], ["94_2006", "06:05:00"], ["94_4002", "06:15:00"]]) {
    f.stopTimes.push({ trip_id: "early", arrival_time: t, departure_time: t, stop_id: s, stop_sequence: String(f.stopTimes.filter((x) => x.trip_id === "early").length) });
  }
  const pick = serviceDateFor(f, "weekday", { from: "20261204" });
  assert.equal(pick.date, "20261204"); // the coming weekday, not the last one in the feed
  const tt = buildTimetable([{ feed: f, services: pick.services }]);
  const p = tt.patterns.find((x) => x.r === "CBraga" && x.d === 0 && x.s.length === 3);
  assert.deepEqual(p.n, ["15199", "15201"]);
  assert.deepEqual(p.t.map((r) => r[0]), [6 * 3600, 8 * 3600]);

  const stops = f.stopsRaw.map((s) => ({ id: "C" + s.stop_id, name: s.stop_name, lat: +s.stop_lat, lon: +s.stop_lon, mode: "train" }));
  const net = buildNetwork(stops, [{ tt, offset: 0 }]);
  const deps = departuresAt(net, "C94_1008", 7 * 3600, 5);
  assert.equal(deps[0].train, "15201");
  assert.equal(deps[0].mode, "train");
});

test("serviceDateFor without from still picks the latest date", () => {
  assert.equal(serviceDateFor(feed, "weekday").date, "20261231");
});
