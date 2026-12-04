# Trip Planner (Bus + Metro) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Plan A→B trips in Porto on STCP buses + Metro do Porto (≤ 2 changes) with saved places, live first-bus correction, and a live bike/scooter layer, mobile-first.

**Architecture:** `npm run gtfs` builds per-day-type timetables (exact per-trip times) for both operators into `public/data/tt-*.json`; the browser lazily loads today's file and runs RAPTOR (`public/js/planner.js`, pure, no DOM). UI lives in a new module `public/trip.js` wired into the existing hash router in `public/app.js`. The Worker gains one proxy route `/api/sharing`.

**Tech Stack:** Plain ES modules, no frontend build; Leaflet 1.9; Cloudflare Worker (wrangler 4); Node 22 `node --test`; `playwright-core` driving the system Chrome (`/usr/bin/google-chrome`) for the mobile e2e check.

**Spec:** `docs/superpowers/specs/2026-12-03-trip-planner-design.md`

**Repo note:** the project is not a git repository, so there are no commit steps. Each task ends with its tests passing instead.

## Global Constraints

- No frontend build step; plain ES modules under `public/`.
- CSP stays `connect-src 'self'`: every live source goes through the Worker.
- Metro stop IDs are `M<gtfs stop_id>`; Metro route IDs are `M<gtfs route_id>` (`MA`, `MB`, `MBexp`, `MC`, `MD`, `ME`, `MF`); short names stay `A`, `B`, `Bx`, …; `mode: "metro"` on routes, stops, patterns. STCP entries get `mode: "bus"`.
- Day types: `weekday` | `saturday` | `sunday`. Portuguese national holidays count as `sunday`.
- Times are exact per trip, in seconds since service-day midnight (may exceed 86400). No averaging.
- Timetables load only when the Trip tab, a trip shortcut or a Metro stop page is opened; never on first load.
- Walk model (existing): meters × 1.25 at 80 m/min. Access/egress radius 1000 m; pure-walk option if ≤ 2000 m; footpaths between stops ≤ 400 m.
- Min change time: 60 s same stop; 120 s + walk time when walking between stops.
- Max 3 rides (2 changes). At most 3 suggestions: Fastest / Fewest changes / Least walking.
- Live vs scheduled must look different: green live dot only on live times.
- If a feed's end date has passed, the trip screen shows: `Timetables from <Month YYYY>; times may have changed.`
- Tap targets ≥ 44 px; inputs font-size 16 px; works at 360 px and 390 px wide; desktop (≥ 900 px) side-by-side layout keeps working.
- Saved places in localStorage `savedPlaces`; recent trips in `recentTrips` (max 5).

## Review Focus

1. **Late-night and after-midnight searches** (e.g. 00:30, 23:50): expect trips from yesterday's >24:00 runs and tomorrow's early runs → Task 3 `crosses midnight` tests + Task 5 layer loading test.
2. **Origin or destination with no stop within 1 km** (e.g. far outside Porto, or the same point twice): expect a clear "no trips found" / "you're already there" message, never a crash or empty spinner → Task 3 `no access stops` test + Task 7 e2e.
3. **Live first bus already passed / uncatchable**: the option must be dropped and re-planned, never shown → Task 4 tests.
4. **GPS denied or wrong (Lisbon IP fix) while From = My location**: planner must not run on a bad fix; show the existing geo note with "Enter an address" → Task 6 step.
5. **Holiday on a weekday and a feed past its end date**: holiday picks `sunday` timetable; stale banner shown → Task 2 `dayTypeFor` tests + Task 6 banner check.

---

## File Structure

| File | Responsibility |
|---|---|
| `scripts/lib/gtfs.mjs` (create) | CSV `rows()`, `parseLine`, `toSec`, `encodePolyline`, `simplify` moved out of `build-gtfs.mjs` unchanged; `loadZipFromPortal(datasetId)` |
| `scripts/lib/timetable.mjs` (create) | Pure: `serviceDateFor(feed, dayType)`, `buildTimetable(feeds, dates, stopIndex)` |
| `scripts/build-gtfs.mjs` (modify) | Orchestrates STCP + Metro → `routes/stops/patterns.json` + `tt-weekday/saturday/sunday.json` |
| `public/js/calendar.js` (create) | Pure: `dayTypeFor(date)`, `ptHolidays(year)`, `serviceDayLayers(date)` |
| `public/js/planner.js` (create) | Pure: `buildNetwork`, `plan`, `planArriveBy`, `pickSuggestions` |
| `public/js/live.js` (create) | Pure: `applyLive(option, liveArrivalsFn, nowSec)` |
| `public/js/places.js` (create) | Saved places / recent trips / place-ref encoding (localStorage via injected store) |
| `public/trip.js` (create) | Trip views (`trip`, `tripPick`, `tripDetail`), timetable loading, map drawing of a trip |
| `public/app.js` (modify) | Router + tabs + shortcuts + metro-aware stop/Nearby/Lines + sharing layer |
| `public/index.html`, `public/style.css`, `public/sw.js` (modify) | Trip tab, styles, cache list |
| `src/sharing.js` (create), `src/worker.js` (modify) | `/api/sharing` |
| `tests/*.test.mjs` (create) | Unit tests (`npm test`) |
| `tests/e2e/mobile.e2e.mjs` (create) | Playwright mobile flows (`npm run e2e`) |

---

### Task 1: Worker `/api/sharing`

**Files:** Create `src/sharing.js`, `tests/sharing.test.mjs`; Modify `src/worker.js`, `package.json`.

**Interfaces:**
- Produces: `slimSpot(entity) -> {id, name, lat, lon, vehicles, capacity}`; `GET /api/sharing -> {updatedAt, spots: Spot[]}` cached 60 s (`Cache-Control: public, max-age=60`), same cache pattern as `fetchBuses`.

- [ ] **Step 1:** Add `"test": "node --test tests/"` to `package.json` scripts. Write `tests/sharing.test.mjs`:
```js
test("slimSpot maps broker entity", () => {
  const e = { id: "urn:ngsi-ld:OnStreetParking:porto:cmp:7cfe", description: { value: "Praça de Mouzinho de Albuquerque" },
    address: { value: { streetAddress: "Pc Mouzinho De Albuquerque 56" } },
    location: { value: { coordinates: [-8.628672688, 41.158897893] } },
    occupiedSpotNumber: { value: 3 }, totalSpotNumber: { value: 12 } };
  assert.deepEqual(slimSpot(e), { id: "7cfe", name: "Praça de Mouzinho de Albuquerque", lat: 41.158898, lon: -8.628673, vehicles: 3, capacity: 12 });
});
test("slimSpot falls back to street address and drops spots without coordinates", ...)  // name = streetAddress when no description; returns null without coordinates
```
- [ ] **Step 2:** `npm test` → FAIL (module missing).
- [ ] **Step 3:** Implement `slimSpot` in `src/sharing.js`; add `fetchSharing(ctx)` in `worker.js` using `${BROKER}?q=allowedVehicleType==twoWheeledVehicle&type=OnStreetParking&limit=1000`, filtering nulls; route `/api/sharing`.
- [ ] **Step 4:** `npm test` → PASS. With `npm run dev` running: `curl -s localhost:8787/api/sharing | head -c 300` shows `{"updatedAt":…,"spots":[{"id":…,"vehicles":…`.

### Task 2: Service-day calendar

**Files:** Create `public/js/calendar.js`, `tests/calendar.test.mjs`.

**Interfaces:**
- Produces:
  - `ptHolidays(year:number) -> Set<"YYYY-MM-DD">`: fixed (01-01, 04-25, 05-01, 06-10, 08-15, 10-05, 11-01, 12-01, 12-08, 12-25) + Good Friday, Easter Sunday, Corpus Christi (Easter + 60). Also Porto's municipal holiday 06-24 (São João).
  - `dayTypeFor(date:Date) -> "weekday"|"saturday"|"sunday"` (local date; holidays → `sunday`).
  - `serviceDayLayers(date:Date) -> [{dayType, offset}]`: always `{dayTypeFor(date), 0}`; plus `{dayTypeFor(yesterday), -86400}` if local time < 04:00; plus `{dayTypeFor(tomorrow), +86400}` if local time ≥ 20:00.

- [ ] **Step 1:** Tests: `dayTypeFor(new Date(2026,11,3))` → `weekday`; 2026-12-05 → `saturday`; 2026-12-06 → `sunday`; 2026-12-08 (Tue, holiday) → `sunday`; 2026-06-24 → `sunday`; `ptHolidays(2027)` has `2027-03-26` (Good Friday) and `2027-05-27` (Corpus Christi); `serviceDayLayers(new Date(2026,11,4,0,30))` → `[{weekday,0},{weekday,-86400}]`; at 21:00 on Fri 2026-12-04 → `[{weekday,0},{saturday,86400}]`; at 12:00 → one layer.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement (Easter via the anonymous Gregorian algorithm).
- [ ] **Step 4:** `npm test` → PASS.

### Task 3: Timetable build (STCP + Metro)

**Files:** Create `scripts/lib/gtfs.mjs`, `scripts/lib/timetable.mjs`, `tests/timetable.test.mjs`, `tests/fixtures/` (tiny synthetic feeds as JS objects in the test, no zips); Modify `scripts/build-gtfs.mjs`, `README.md`.

**Interfaces:**
- Consumes: `dayTypeFor`, `ptHolidays` from `public/js/calendar.js` (import works from Node).
- Produces:
  - `feed` object shape (parsed GTFS): `{ prefix: ""|"M", mode: "bus"|"metro", calendar: Row[], calendarDates: Row[], trips: Row[], stopTimes: Iterable<Row> }`.
  - `serviceDateFor(feed, dayType) -> {date:"YYYYMMDD", services:Set<string>}`: the latest date covered by the feed (calendar ranges ∪ calendar_dates additions, minus removals) whose `dayTypeFor` equals `dayType` and that has ≥ 1 active service.
  - Timetable file `public/data/tt-<dayType>.json`:
    ```
    { dayType, dates: {stcp:"YYYYMMDD", metro:"YYYYMMDD"},
      stops: ["AANT5", "M5697", …],               // index → stop id
      patterns: [{ r: routeId, h: headsign, d: dir, p: patternsJsonId|null,
                   s: [stopIdx, …],                   // exact stop sequence
                   t: [[dep0, Δ1, Δ2, …], …] }] }      // per trip, sorted by dep0; seconds; Δi = time(i) − time(i−1)
    ```
    Trips grouped by identical (route, dir, headsign, stop sequence). `p` = the `patterns.json` id of the shape, for map drawing.
  - `routes.json` meta gains `feeds: {stcp:{start,end}, metro:{start,end}}`; routes/stops/patterns gain `mode`.

- [ ] **Step 1:** Tests on a synthetic 2-route feed: `serviceDateFor` picks the latest Saturday among calendar_dates; Metro-style `calendar` with exception_type 2 removing a date is respected; `buildTimetable` keeps exact seconds (`[["07:00:00","07:02:13","07:05:00"]]` → `t:[[25200,133,167]]`); times `25:10:00` → 90600; Metro stop `5697` appears as `M5697`; two trips with the same sequence share one pattern and are sorted by dep.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Move CSV/geometry helpers to `scripts/lib/gtfs.mjs` verbatim; add `loadZipFromPortal(datasetId)` (generalise current `loadZip`, newest resource by `created`). Implement `timetable.mjs`. Extend `build-gtfs.mjs`: load `horarios-paragens-e-rotas-stcp` and `horarios-paragens-e-rotas-metro-porto`; local overrides `npm run gtfs -- stcp.zip metro.zip`; emit existing files with Metro merged and `tt-*.json`. Note: STCP `stop_times.txt` column order differs from Metro's; use header names (already the case in `rows()`). Log each tt file's raw and gzip size.
- [ ] **Step 4:** `npm test` → PASS. Run `npm run gtfs`; expect log lines like `tt-weekday.json … KB (gzip … KB)` and `Metro: 7 routes, 85 stops`. If any gzip size > 300 KB, accept it (per spec) and note it in the final report.
- [ ] **Step 5:** Update README "How it works" table for Metro + timetables + `/api/sharing`.

### Task 4: Planner (RAPTOR) + live correction

**Files:** Create `public/js/planner.js`, `public/js/live.js`, `tests/planner.test.mjs`, `tests/live.test.mjs`, `tests/real-data.test.mjs`.

**Interfaces:**
- Consumes: tt file shape (Task 3); `haversine` from `public/js/transit.js`; stops from `stops.json`.
- Produces:
  - `buildNetwork(stops, layers:[{tt, offset}]) -> Network` (merges layers, adds `offset` to all times, builds stop→patterns index and footpaths ≤ 400 m via a 0.005° grid).
  - `plan(net, {from:{lat,lon}, to:{lat,lon}, depart:number /*sec since today 00:00*/, maxRides=3, walkFactor=1, excludeTrips?:Set<string>}) -> Option[]`
  - `Option = { depart, arrive, rides, walkMeters, legs: Leg[], key }` where
    `Leg = {type:"walk", from, to, meters, start, end} | {type:"ride", route, mode, head, pattern:p, tripId:"<patternIdx>:<tripIdx>", board:stopId, alight:stopId, boardIdx, alightIdx, start, end, stops:n}` and `from`/`to` are `{stopId}|{lat,lon}`; `key` = joined ride signature `route@board>alight|…`.
  - `planArriveBy(net, {from,to,arriveBy}) -> Option[]`: runs `plan` at `arriveBy − {120,90,75,60,50,40,30,20,10} min`, keeps arrive ≤ arriveBy, per `key` the latest depart.
  - `pickSuggestions(options) -> [{label:"Fastest"|"Fewest changes"|"Least walking", option}]` (≤ 3, deduped by `key`).
  - `applyLive(option, liveFn, now) -> {option, status:"live"|"scheduled"|"missed"|"broken"}`; `liveFn(routeId, dir, stopId) -> [{eta:sec, busId}]` (wraps `arrivalsFor`).

- [ ] **Step 1:** Planner tests on a synthetic network (hand-built tt objects, stops on a line ~300 m apart):
  - `direct ride`: one route A→B, query at 07:55 → first option board 08:00, 1 ride, arrive matches tt.
  - `one change`: R1 S1→S3, R2 S3→S5; arrive via change; change waits ≥ 60 s (a 30 s connection is not taken).
  - `walking change`: R1 ends at S3, R2 starts at S3b 250 m away → leg sequence ride/walk/ride, walk honours 120 s + walk time.
  - `max 3 rides`: a network that needs 4 rides returns nothing (`[]`).
  - `crosses midnight`: layer offset −86400 with a trip at 24:20 is found by a query at 00:10.
  - `pure walk`: origin/destination 800 m apart with no service → single walk option.
  - `no access stops`: from 5 km away from all stops and > 2 km from destination → `[]`.
  - `arrive by`: `planArriveBy` returns the latest departure arriving ≤ deadline.
  - `pickSuggestions`: Fewest changes / Least walking only kept if arrive ≤ fastest.arrive + 20 min; duplicates collapse.
  - `excludeTrips` skips the named trip and takes the next one.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement RAPTOR: rounds k = 1..maxRides; per round scan patterns touching marked stops; board earliest trip with dep ≥ label + change time (binary search on `t[i][0]`-derived stop time — compute stop time by prefix-sum of Δ, cache per pattern on first use); then relax footpaths. Keep parent pointers per (round, stop) to rebuild legs. Collect egress per round → one candidate per round. Run twice (walkFactor 1 and 2) to surface less-walking options; real `walkMeters` is always the true distance. Return options sorted by arrive.
- [ ] **Step 4:** `npm test` → PASS.
- [ ] **Step 5:** Live tests (`tests/live.test.mjs`): live bus 3 min late → board/alight of first ride shifted +180 s, status `live`, later scheduled ride still catchable → arrive unchanged; live bus ETA < walk time to stop → status `missed`; delay makes the next change impossible → status `broken`; metro first ride → `scheduled`, untouched; no live bus within ±10 min → `scheduled`.
- [ ] **Step 6:** Implement `applyLive` (matches the live bus with the smallest |eta − scheduled| within 600 s on same route; shifts only the first ride; re-checks the following leg's boarding ≥ alight + change time; if the only ride, shifts `arrive`).
- [ ] **Step 7:** `tests/real-data.test.mjs` (skips if `public/data/tt-weekday.json` missing): FEUP (41.1780, −8.5980) → Aliados (41.1486, −8.6110) at 09:00 weekday returns ≥ 1 option with ≤ 3 rides in < 300 ms (`performance.now()`), and at least one option uses a Metro route (`mode === "metro"`, line D runs Pólo Universitário ↔ Aliados).
- [ ] **Step 8:** `npm test` → all PASS.

### Task 5: Places, timetable loading and the Trip views

**Files:** Create `public/js/places.js`, `tests/places.test.mjs`, `public/trip.js`; Modify `public/app.js`, `public/index.html`, `public/style.css`, `public/sw.js`.

**Interfaces:**
- Consumes: `serviceDayLayers` (Task 2), `buildNetwork/plan/planArriveBy/pickSuggestions` + `applyLive` (Task 4), `geocode`, `arrivalsFor`, `badge`, `esc`, `state`, `store`, `locate` from `app.js` (passed in a context object).
- Produces:
  - `places.js`: `encodePlace(p) -> "me"|"stop:<id>"|"ll:<lat>,<lon>,<label>"`, `decodePlace(str, stopById) -> {kind, lat?, lon?, label, stopId?}`; `createPlaces(store)` → `{saved(), save({name, icon:"home"|"work"|"star", place}), remove(id), recents(), pushRecent(from, to)}` (`recentTrips` max 5, newest first, deduped).
  - `trip.js`: `export function createTrip(ctx)` returning `{ views: { trip(params), tripPick(which, params), tripDetail(n, params) }, ensureNetwork(date) -> Promise<Network>, drawOnMap(map, layer, option) }`.
  - Routes: `#/trip?from=…&to=…&when=now|dep:<YYYY-MM-DDTHH:MM>|arr:<…>`; `#/trip/pick/from|to|save?…`; `#/trip/<n>?…` (n = suggestion index); map: `#/map?trip=<n>&…same query`.
  - Element ids used by e2e: `#trip-from`, `#trip-to`, `#trip-swap`, `#trip-when`, `#pick-q`, `.suggestion` cards, `#trip-later`, `.saved-chip`, `[data-act=save-dest]`, `[data-act=reverse]`, `.stale-banner`.

- [ ] **Step 1:** `tests/places.test.mjs`: encode/decode round-trip for all three kinds (label with commas survives); `save` then `saved()` contains it; `remove`; recents dedupe the same from→to and cap at 5.
- [ ] **Step 2:** `npm test` → FAIL; implement `places.js`; `npm test` → PASS.
- [ ] **Step 3:** Build the views in `trip.js`:
  - **Trip** (`#/trip`): From/To buttons (From defaults to `me`), ⇅ swap, `when` select (Leave now / Depart at / Arrive by + `datetime-local`), saved chips (Home/Work/custom + "＋ Add"), recent trips list, then results: loading skeleton → suggestion cards (label, `HH:MM → HH:MM · N min`, leg chips: 🚶n, line badges with route colour, live dot when `applyLive` status `live`, total walk) → `#trip-later` button. Empty states: "No trip found within 2 changes. Try a later time." / "You're already there." / bad GPS → existing `state.geoNote` + "Enter an address" pick link. Stale banner when `routes.json` meta feed end < today.
  - **Pick** (`#/trip/pick/from|to|save`): `#pick-q` search with rows: Use my location, Pick on map (`#/map?pick=trip-from|trip-to`), saved places (with ✕ remove), recents, stops & Metro stations (local match, Metro shows "Metro · A B E"), addresses (`geocode`). For `save`: after choosing, ask name via a small inline form with icon choice Home/Work/★.
  - **Detail** (`#/trip/<n>`): vertical timeline: walk legs (`Walk 4 min (320 m) to <stop>`), ride legs (badge, `→ head`, board time (live dot if live), `N stops` expandable list from `pattern.s`, alight stop + time), change gaps (`Change · wait 3 min`); buttons: Show on map, Save destination (`[data-act=save-dest]`), Reverse trip (`[data-act=reverse]`).
  - Planning runs: decode places → if `from=me` and no good fix, call `locate()` and show its note; `ensureNetwork(date)` fetches the needed `tt-*.json` per `serviceDayLayers` (cache by dayType); `plan`/`planArriveBy` → `applyLive` each option; drop `missed`/`broken` and re-run with their first trip in `excludeTrips` (max 3 loops) → `pickSuggestions`. Re-apply live (not re-plan) on every `refreshBuses` tick. Push to recents on first results.
- [ ] **Step 4:** Wire into `app.js`: add `trip` tab (`data-tab="trip"`, route icon) to `index.html` between Nearby and Lines; router maps `trip` → `views.trip`, `trip/pick/*` → `tripPick`, `trip/<n>` → `tripDetail`; back button visible on pick/detail; `mapParamsFor("trip", …)` → `trip=<n>` + query; `showMap` draws via `drawOnMap` (ride polylines from `pattern.p` sliced between board/alight, dashed grey walks, start/end markers). Map pick mode `pick=trip-from|trip-to` sets the place and returns to `#/trip`.
- [ ] **Step 5:** Styles in `style.css`: `.tripform`, `.suggestion`, `.legs` chips, `.timeline`, `.saved-chip`, `.stale-banner`; tabs fit 4 at 360 px (`font-size:11px`, icon 22px if needed). Bump `sw.js` VERSION to `v3`, add `/trip.js`, `/js/planner.js`, `/js/live.js`, `/js/places.js`, `/js/calendar.js` to SHELL.
- [ ] **Step 6:** Manual smoke with `npm run dev`: open `#/trip?from=ll:41.178,-8.598,FEUP&to=ll:41.1486,-8.611,Aliados` in a phone-sized Playwright page; the page shows ≥ 1 `.suggestion`.

### Task 6: Shortcuts, Metro-aware screens, sharing layer

**Files:** Modify `public/app.js`, `public/style.css`.

**Interfaces:**
- Consumes: `createTrip` (Task 5), `/api/sharing` (Task 1), `places` (Task 5).

- [ ] **Step 1:** Stop page: button "Directions to here" → `#/trip?from=me&to=stop:<id>`. For Metro stations (`mode === "metro"`): replace "Live arrivals" with "Next departures (timetable)" from the network (per pattern through this stop, next 8 departures with head and time); no live dot.
- [ ] **Step 2:** Nearby: if a saved place with icon `home` exists, a "Go home" button under the location bar → `#/trip?from=me&to=ll:…`. Metro stations in "Closest stops" show `Metro · lines A B E` instead of live chips. Departure board ignores Metro.
- [ ] **Step 3:** Lines tab: Metro lines in their own "Metro" section at the top (never in the live/idle bus lists); line page for a Metro line shows the station strip without live buses and "Timetable only" meta.
- [ ] **Step 4:** Map: tap on empty map (not in pick mode) opens a Leaflet popup with two buttons "Directions from here" / "Directions to here" (`ll:<lat>,<lon>,Dropped pin`). Metro stations drawn as larger white-ringed dots in line colour, shown at all zooms ≥ 12.
- [ ] **Step 5:** Sharing layer: Leaflet control button (bottom-right, above zoom; 44 px; scooter icon; `aria-pressed`) toggles `/api/sharing` markers (circle with vehicle count; grey when 0; tooltip name + "N bikes/scooters"); refresh every 60 s while on; remember on/off in localStorage `sharingOn`.
- [ ] **Step 6:** Bad-GPS check from Review Focus 4: with `From = My location` and `state.geoNote` set by a far-away fix, Trip shows the note and the "Enter an address" pick link and does not plan.

### Task 7: Mobile e2e check

**Files:** Create `tests/e2e/mobile.e2e.mjs`; Modify `package.json` (devDependency `playwright-core`, script `"e2e": "node tests/e2e/mobile.e2e.mjs"`).

**Interfaces:**
- Consumes: running `npm run dev` on `http://localhost:8787`; element ids from Task 5.

- [ ] **Step 1:** Write the e2e script (system Chrome via `executablePath: "/usr/bin/google-chrome"`, geolocation FEUP granted). For widths 360 and 390 (isMobile, hasTouch), assert and screenshot to `$E2E_OUT` (default `./e2e-out`, add to `.gitignore`):
  - every main screen (`#/`, `#/trip`, `#/lines`, `#/map`, a stop, a Metro station) has `scrollWidth − innerWidth === 0` and no `pageerror`;
  - bottom bar shows 4 tabs fully inside the viewport;
  - plan FEUP → Aliados via the UI (tap `#trip-to`, type "Aliados" in `#pick-q`, choose the Metro station) → ≥ 1 `.suggestion` within 5 s;
  - open the first suggestion → timeline visible; "Show on map" → map with ≥ 1 polyline;
  - save destination as "Home" → `.saved-chip` "Home" appears on `#/trip`; Nearby shows "Go home";
  - ⇅ swaps the labels; `#trip-when` → Arrive by 18:00 gives suggestions arriving ≤ 18:00;
  - map sharing toggle shows ≥ 1 sharing marker;
  - far-away destination (`ll:38.72,-9.14,Lisboa`) shows "No trip found…".
- [ ] **Step 2:** `npm run e2e` → all checks print `ok`; open and look at the screenshots at 360 px (no clipped text on cards, tabs, timeline).
- [ ] **Step 3:** Fix anything found; rerun `npm test && npm run e2e` → all pass.
