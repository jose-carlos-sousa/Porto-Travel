# Trip planner (Bus + Metro) — design

Date: 2026-12-03 · Status: draft for approval

## Intent

The user wants to type where they are and where they want to go (e.g. "FEUP → home")
and get told which bus(es) and/or metro to take, including trips with changes.
They asked for it to be "as user friendly and intuitive as possible", to use the
useful data from Porto's open data portal (dadosabertos.cm-porto.pt), and for the
whole app to work well on phones.

Success: on a phone, a person can get from "I want to go home" to "walk 4 min to
Bolhão, take the 205 in 3 min, get off at X, walk 2 min, arrive 15:42" in a couple
of taps, and trust the times.

## Goals

- Plan trips from A to B using **STCP buses and Metro do Porto**, with up to **2 changes**
  (3 rides), plus walking at the start, at the end and between nearby stops.
- **From** and **To** accept: my location (GPS), an address/place (existing Photon
  geocoder), a stop or metro station, a saved place, a recent place, or a point picked on the map.
- **Saved places** (Home, Work, plus custom names like "FEUP"): save once, one tap after.
  Stored in localStorage, like favourite stops are today.
- **Up to 3 suggestions**, labelled when they differ: *Fastest*, *Fewest changes*,
  *Least walking*. Each shows depart/arrive times, total minutes, and a compact leg
  summary (🚶4 → 🚌 205 → 🚇 D → 🚶2).
- **Trip details** page: step by step (walk to stop X, board line L towards H at hh:mm,
  ride N stops, get off at Y, change, …) and **show on map** (route lines, walk legs,
  boarding/alighting stops).
- **Leave now / Depart at / Arrive by** time choice; "now" is the default.
- **Live where possible:** for bus legs, if a tracked bus on that line is heading to the
  boarding stop, show its live ETA (green live dot) instead of the timetable time.
- **Trip tab** in the bottom bar (Nearby · Trip · Lines · Map).
- Metro stations appear in stop search and on the map, with their own look (M badge,
  line colours A–F).
- **Bike/scooter sharing spots** (live, 230 spots) as a toggleable layer on the map, showing how many
  vehicles are parked at each.
- Works on phones from 360 px wide up; the desktop layout (list + map side by side) keeps working.

## Non-goals

- No live Metro positions (no open data for them).
- No fares or ticket purchase (Andante zones are in the data, but out of scope).
- No turn-by-turn walking directions; walks are straight-line distance × 1.25 at 80 m/min,
  which is what the app already does.
- No CP trains or other operators.
- No server-side routing or database; the Worker stays a thin proxy.
- No accounts/sync of saved places.

## Anti-goals (would make this a failure even if it "works")

- Suggesting a trip the user can't actually catch (bus leaves before they can walk there).
- Presenting timetable guesses as live; live and scheduled must look different.
- A slow first load on mobile data: today's timetable must stay small (target < 300 KB gzip).
- Burying the existing "what's leaving near me" view; Nearby stays the default tab.

## Constraints and data facts

- **STCP GTFS** (CC0), already used by `scripts/build-gtfs.mjs`. Newest on the portal is dated 16-11-2026,
  valid 2026-10-26 → 2026-11-26. Service IDs are typed: `UTIL…` (weekday), `SABADO…`,
  `DOM|FERIADO…` (Sunday/holiday). ~5.6k trips / ~204k stop events on a weekday.
- **Metro do Porto GTFS** (portal, `horarios-paragens-e-rotas-metro-porto`), newest dated
  07-09-2026, valid 2026-09-07 → 2026-10-25. Service IDs end in `U` (weekday), `S` (Saturday),
  `DF` (Sunday/holiday). 85 stations, 7 routes (A, B, Bx, C, D, E, F), ~1.15k weekday trips.
  Stop IDs are numeric and are prefixed `M` in our data to avoid clashes with STCP IDs.
- **Both feeds are already past their end date today.** So timetables are built per
  **day type** (weekday / saturday / sunday), each taken from a representative date of that type
  in the feed (the latest such date). The app picks today's day type, and treats Portuguese national holidays
  as Sunday. If the feed's end date has passed, the trip screen shows "Timetables from <month>; times may have changed".
  `npm run gtfs` picks up newer feeds automatically.
- **Sharing spots**: FIWARE broker (same one used for buses),
  `type=OnStreetParking&q=allowedVehicleType==twoWheeledVehicle`; `occupiedSpotNumber` = vehicles parked.
- CSP allows `connect-src 'self'` only, so every live source goes through the Worker.
- No build step for the frontend; plain ES modules. Keep it that way.

## Approaches considered

- **A. Timetables + routing in the browser (chosen).** Build compact per-day-type timetables for
  STCP + Metro; run a RAPTOR-style search in the browser; correct the first bus leg with live data.
  Works offline after loading, so the Worker needs no changes for routing. Cost: an extra ~150–300 KB download per day type.
- B. Same, with routing on the Worker plus a D1 database. Smaller download, but needs a database, a deploy
  setup and costs; not worth it at Porto's size.
- C. Buses only, from live positions and average travel times. Smallest, but waits after a
  change are guesses and there's no Metro. Rejected: the user asked for Bus + Metro.

The user picked A ("yes add bus + metro everything").

## Design

### Data build (`npm run gtfs`)
- Extend `scripts/build-gtfs.mjs` to also download the newest Metro GTFS from the same portal.
- Existing outputs keep working: `routes.json` gains Metro routes (with `mode: "metro"`),
  `stops.json` gains Metro stations (`mode: "metro"`, IDs `M<id>`), `patterns.json` gains Metro shapes.
  The current Nearby/Lines/stop/line views show buses only unless a view is explicitly made Metro-aware
  (stop page for a Metro station shows its scheduled departures instead of live arrivals).
- New `public/data/tt-weekday.json`, `tt-saturday.json`, `tt-sunday.json`: one per day type, both
  operators merged. Trips grouped by their exact stop sequence ("trip pattern"), each pattern holding stop indices and, per trip,
  the start time plus per-stop time deltas. The format is the builder's call, but it must stay compact (target < 300 KB gzip each).
  *(Builder's call, decided at review:)* times stay **exact per trip**; no averaging. If a file goes over the
  target, accept the size rather than lose accuracy. The timetable file **loads only when the Trip tab (or a
  directions shortcut) is opened**, never as part of the first load; Nearby's first load is unchanged. The service
  worker caches it like the other data files.
- New `public/data/transfers.json` (or inside the timetable file): walking links between stops ≤ 400 m apart,
  with walking seconds. This is how bus ↔ metro changes happen.
- `routes.json` meta records each feed's validity dates and the representative date per day type.

### Routing (`public/js/planner.js`, pure, no DOM)
- RAPTOR (rounds = rides, up to 3), with:
  - access: walk from origin to stops within 1 km (and a pure-walk option if ≤ 2 km);
  - egress: walk from stops within 1 km of the destination;
  - footpaths between stops from the transfer list; min change time 1 min bus↔bus at the same stop,
    2 min when walking, plus walking time.
- Departure-time search, with "arrive by" done as a reverse search (or several departure times), whichever the builder prefers.
- Trips past midnight: GTFS times > 24:00 are handled; a search late in the evening also considers the next day.
- Output: Pareto set over (arrival time, number of rides, walking meters); pick up to 3 suggestions:
  fastest, fewest changes, least walking, deduped. Then later departures of the fastest
  option on request ("Later" button).
- Live correction: for the first bus ride, look for a live bus (existing `arrivalsFor`) on the same route/direction
  reaching the boarding stop within ±10 min of schedule; if found, show its live ETA and flag "live".
  If the live bus makes the walk uncatchable, show a warning on that suggestion.
  *(Builder's call, decided at review:)* live data is an **input** to the planner, not a label on top. When the live
  first bus is late or early, its live time replaces the scheduled one, and the rest of the trip (connections, arrival
  time, labels) is recomputed. If the live bus can't be caught, or makes a later change impossible, that option is
  dropped and the search re-runs, so the list never shows a trip that can't be made. Later legs stay scheduled, shown without the live dot.

### UI
- **Trip tab** (`#/trip`): two stacked fields, From (default "My location") and To, with a ⇅ swap button.
  Tapping a field opens a picker: type-ahead over saved places, recents, stops/stations (local) and addresses (geocoder),
  plus "Use my location" and "Pick on map". Saved places show as chips under the fields (Home, Work, + Add).
- Time selector row: "Leave now ▾" → Leave now / Depart at / Arrive by with a time+day input.
- Results list: suggestion cards (times, duration, leg chips with line colours, live dot, walking total).
- Details page (`#/trip/<n>`): vertical timeline of legs; each ride shows line badge, headsign, board time
  (live if available), number of stops (expandable list), alight stop; buttons: Show on map, Save destination as a place, Reverse trip.
  *(Builder's call, decided at review:)* "Save" saves the **destination as a named place** (reuses saved places);
  whole trips aren't saved. Recent trips (last 5 from → to pairs) show under the fields for one-tap reuse.
- Shortcuts into planning: on a stop page, "Directions to here"; long-press / tap on the map
  offers "Directions from here / to here"; saved places on Nearby show "Go home" when set.
- URL keeps the trip query (`#/trip?from=…&to=…&t=…`) so back/forward and refresh work.
- Mobile: tested at 360 and 390 px; all tap targets ≥ 44 px; inputs at 16 px font (no iOS zoom);
  the bottom bar fits 4 tabs at 360 px.

### Worker
- New `GET /api/sharing`: proxies the sharing spots, slimmed to {id, name, lat, lon, vehicles, capacity}, cached 60 s.
- No other Worker change.

### Testing
- Unit tests for `planner.js` with Node's built-in test runner (`node --test`): small synthetic network
  (direct ride, one change, walking change, midnight wrap, arrive-by), plus a smoke test on the real built data
  (e.g. FEUP → Aliados returns a trip with ≤ 2 changes in < 300 ms).
- Real-app check with Playwright at 360/390 px: plan a trip, open the details, show it on the map, toggle sharing spots; screenshots looked at.

## Left to the builder
- Exact timetable file encoding, the RAPTOR implementation details, the icon for the Trip tab, copy/wording,
  holiday list source (hardcode PT national holidays for 2026–2027).
