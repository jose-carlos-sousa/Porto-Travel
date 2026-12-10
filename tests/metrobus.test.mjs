import { test } from "node:test";
import assert from "node:assert/strict";
import { rows } from "../scripts/lib/gtfs.mjs";
import { buildMetrobusFiles, METROBUS_STATIONS } from "../scripts/lib/metrobus.mjs";

const f = buildMetrobusFiles();
const table = (name) => [...rows(f[name])];
const H = (h, m = 0) => h * 3600 + m * 60;
const sec = (s) => { const [h, m, x] = s.split(":").map(Number); return h * 3600 + m * 60 + x; };

test("metrobus: 7 stations, Casa da Música to Império", () => {
  assert.equal(METROBUS_STATIONS.length, 7);
  assert.equal(METROBUS_STATIONS[0].name, "Casa da Música");
  assert.equal(METROBUS_STATIONS[6].name, "Império");
  assert.equal(table("stops.txt").length, 7);
  const [r] = table("routes.txt");
  assert.equal(r.route_short_name, "MB");
  assert.equal(r.route_type, "3");
});

const trips = table("trips.txt"), st = table("stop_times.txt");
const firstTimes = (service, dir) => {
  const ids = new Set(trips.filter((t) => t.service_id === service && t.direction_id === String(dir)).map((t) => t.trip_id));
  return st.filter((s) => ids.has(s.trip_id) && s.stop_sequence === "1").map((s) => sec(s.departure_time)).sort((a, b) => a - b);
};

test("metrobus: 06:30 to 22:00, both directions, weekdays and weekends", () => {
  for (const service of ["WD", "WE"]) for (const dir of [0, 1]) {
    const t = firstTimes(service, dir);
    assert.equal(t[0], H(6, 30));
    assert.ok(t.at(-1) <= H(22) && t.at(-1) > H(21, 30));
  }
});

test("metrobus: every 10 min at weekday peaks, 15 min otherwise", () => {
  const inHour = (t, h) => t.filter((x) => x >= H(h) && x < H(h + 1)).length;
  assert.equal(inHour(firstTimes("WD", 0), 8), 6);
  assert.equal(inHour(firstTimes("WD", 1), 18), 6);
  assert.equal(inHour(firstTimes("WD", 0), 12), 4);
  assert.equal(inHour(firstTimes("WE", 0), 8), 4);
});

test("metrobus: 2 minutes between stations, stops in order per direction", () => {
  const trip = trips.find((t) => t.direction_id === "1").trip_id;
  const s = st.filter((x) => x.trip_id === trip).sort((a, b) => a.stop_sequence - b.stop_sequence);
  assert.equal(s.length, 7);
  for (let i = 1; i < s.length; i++) assert.equal(sec(s[i].arrival_time) - sec(s[i - 1].arrival_time), 120);
  assert.equal(s[0].stop_id, table("stops.txt").find((x) => x.stop_name === "Império").stop_id);
});

test("metrobus: calendar weekdays vs weekends, valid for a year", () => {
  const c = table("calendar.txt");
  const wd = c.find((x) => x.service_id === "WD"), we = c.find((x) => x.service_id === "WE");
  assert.equal(wd.monday + wd.friday + wd.saturday, "110");
  assert.equal(we.saturday + we.sunday + we.monday, "110");
  assert.ok(Number(wd.end_date) - Number(wd.start_date) >= 10000);
  assert.ok(table("shapes.txt").length >= 14);
});
