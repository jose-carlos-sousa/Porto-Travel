import { test } from "node:test";
import assert from "node:assert/strict";
import { dayTypeFor, ptHolidays, serviceDayLayers } from "../public/js/calendar.js";

test("dayTypeFor: weekday, saturday, sunday", () => {
  assert.equal(dayTypeFor(new Date(2026, 11, 3)), "weekday");
  assert.equal(dayTypeFor(new Date(2026, 11, 5)), "saturday");
  assert.equal(dayTypeFor(new Date(2026, 11, 6)), "sunday");
});

test("dayTypeFor: national and Porto holidays count as sunday", () => {
  assert.equal(dayTypeFor(new Date(2026, 11, 8)), "sunday");  // Imaculada Conceição (Tue)
  assert.equal(dayTypeFor(new Date(2026, 5, 24)), "sunday");  // São João (Porto)
});

test("ptHolidays includes Easter-based holidays", () => {
  const h = ptHolidays(2027);
  assert.ok(h.has("2027-03-26"), "Good Friday");
  assert.ok(h.has("2027-03-28"), "Easter");
  assert.ok(h.has("2027-05-27"), "Corpus Christi");
  assert.ok(h.has("2027-12-25"));
});

test("serviceDayLayers: midday is one layer", () => {
  assert.deepEqual(serviceDayLayers(new Date(2026, 11, 3, 12, 0)), [{ dayType: "weekday", offset: 0 }]);
});

test("serviceDayLayers: after midnight adds yesterday", () => {
  assert.deepEqual(serviceDayLayers(new Date(2026, 11, 4, 0, 30)),
    [{ dayType: "weekday", offset: 0 }, { dayType: "weekday", offset: -86400 }]);
  assert.deepEqual(serviceDayLayers(new Date(2026, 11, 7, 1, 0)), // Monday 01:00 → yesterday Sunday
    [{ dayType: "weekday", offset: 0 }, { dayType: "sunday", offset: -86400 }]);
});

test("serviceDayLayers: evening adds tomorrow", () => {
  assert.deepEqual(serviceDayLayers(new Date(2026, 11, 4, 21, 0)),
    [{ dayType: "weekday", offset: 0 }, { dayType: "saturday", offset: 86400 }]);
});
