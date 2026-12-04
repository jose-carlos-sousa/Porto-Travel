// Which timetable applies on a given date: weekday, saturday or sunday.
// Portuguese national holidays and Porto's São João run the Sunday service.
// Pure (no DOM) so the GTFS build script can use it too.

const pad = (n) => String(n).padStart(2, "0");
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function easter(year) { // anonymous Gregorian algorithm
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const cache = new Map();
export function ptHolidays(year) {
  if (cache.has(year)) return cache.get(year);
  const fixed = ["01-01", "04-25", "05-01", "06-10", "06-24", "08-15", "10-05", "11-01", "12-01", "12-08", "12-25"];
  const set = new Set(fixed.map((md) => `${year}-${md}`));
  const e = easter(year);
  for (const delta of [-2, 0, 60]) set.add(isoDate(new Date(year, e.getMonth(), e.getDate() + delta)));
  cache.set(year, set);
  return set;
}

export function dayTypeFor(date) {
  if (ptHolidays(date.getFullYear()).has(isoDate(date))) return "sunday";
  const wd = date.getDay();
  return wd === 0 ? "sunday" : wd === 6 ? "saturday" : "weekday";
}

const shiftDays = (date, n) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);

/** Timetable layers needed to plan from `date`: today, plus yesterday's after-midnight runs or tomorrow's early runs. */
export function serviceDayLayers(date) {
  const layers = [{ dayType: dayTypeFor(date), offset: 0 }];
  const h = date.getHours();
  if (h < 4) layers.push({ dayType: dayTypeFor(shiftDays(date, -1)), offset: -86400 });
  if (h >= 20) layers.push({ dayType: dayTypeFor(shiftDays(date, 1)), offset: 86400 });
  return layers;
}

/** Wall-clock seconds since midnight (GTFS times are wall-clock, also on daylight-saving days). */
export const secondsOfDay = (d) => d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
