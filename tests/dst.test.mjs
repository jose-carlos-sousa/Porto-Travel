// Wall-clock seconds on daylight-saving days (GTFS times are wall-clock).
process.env.TZ = "Europe/Lisbon";
const { test } = await import("node:test");
const assert = (await import("node:assert/strict")).default;
const { secondsOfDay } = await import("../public/js/calendar.js");

test("secondsOfDay uses the wall clock on the day clocks go forward", () => {
  assert.equal(secondsOfDay(new Date(2027, 2, 28, 10, 0)), 36000);
});
test("secondsOfDay uses the wall clock on the day clocks go back", () => {
  assert.equal(secondsOfDay(new Date(2026, 9, 25, 10, 0)), 36000);
});
