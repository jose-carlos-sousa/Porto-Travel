# Map markers, live Metro, Unir order, Metrobus, DTS — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Modern live-vehicle markers (line pill + heading), live Metro trains, Unir stops in real order, an approximate Metrobus line, and DTS buses.

**Architecture:** Static PWA (`public/`) + Cloudflare Worker (`src/`). Pure logic lives in `public/js/*.js` / `scripts/lib/*.mjs` with `node --test` tests; `public/app.js` wires it to Leaflet. New static networks enter through the existing GTFS pipeline (`scripts/build-gtfs.mjs` FEEDS) as synthetic feeds, so the planner, stop pages and line pages get them for free.

**Tech Stack:** vanilla ES modules, Leaflet 1.9, Node 22 test runner, Playwright (screenshots), Cloudflare Workers.

**Spec:** `docs/superpowers/specs/2026-12-10-map-markers-and-new-data-design.md`

## Global Constraints
- No new runtime dependencies in `public/` (no mqtt.js, no protobufjs): small hand-written decoders.
- CSP in `public/_headers`: add `wss://mmt.portodigital.pt` to `connect-src`; nothing else.
- Every user-visible string goes through `t()`/`tn()` with a PT entry in `public/js/i18n.js` (tests/i18n.test.mjs enforces).
- Metrobus is labelled approximate wherever its times appear.
- Build-time scrapers: max 4 concurrent requests, retries with backoff, abort and keep old data if >5 % fail.
- Commit + push after each task (scan diff for secrets first).

## Review Focus
- Bus with no bearing and no previous position: arrow hidden, pill still drawn (test in Task 1).
- Bearing 359 → 1 between updates: arrow must not spin the long way (CSS rotate uses shortest delta; test in Task 1 `shortestAngle`).
- MQTT broker unreachable / CSP blocked: map works, Metro simply has no live trains, no console spam loop (reconnect backoff ≥ 5 s; Task 2).
- Metro train message with route id not in routes.json (e.g. "Bexp"): mapped to `MBexp`, unknown ids dropped (test in Task 2).
- DTS stop names clashing with STCP/Unir stop names in search: ids prefixed `D`, mode bus, operator shown in stop meta (Task 5).

---

### Task 1: Vehicle markers (pill + heading, dot when zoomed out, glide)

**Files:**
- Create: `public/js/markers.js`
- Modify: `public/app.js` (bus drawing block ~line 1013–1024, `initMap` zoomend), `public/style.css` (or the app stylesheet holding `.me-dot`)
- Test: `tests/markers.test.mjs`

**Interfaces — Produces:**
- `vehicleIcon({ label, color, text = "#fff", bearing = null, glyph = "bus"|"train", zoom, stale = false, selected = false }) -> { html: string, size: [w, h], anchor: [x, y] }` — zoom ≥ 14 pill, else dot; arrow element only when bearing is a finite number.
- `bearingBetween(a: {lat, lon}, b: {lat, lon}) -> number|null` — degrees 0–360, null if moved < 15 m.
- `shortestAngle(from: number, to: number) -> number` — returns `to'` congruent to `to` with |to' − from| ≤ 180.
- `lerpLatLng(a, b, f) -> [lat, lon]`.

- [ ] Write tests: pill at zoom 15 contains label "205" and `background:#187EC2`; dot at zoom 12 has no label text; bearing null → no `.veh-arrow`; bearing 90 → `rotate(90deg)`; `shortestAngle(350, 10) === 370`; `shortestAngle(10, 350) === -10`; `bearingBetween` north ≈ 0, east ≈ 90, 5 m move → null; label is HTML-escaped (`"<b>"` not present raw).
- [ ] Run `node --test tests/markers.test.mjs` → FAIL (module missing).
- [ ] Implement `public/js/markers.js`.
- [ ] Run tests → PASS.
- [ ] In `app.js`: replace circleMarkers with `L.marker` + `L.divIcon` from `vehicleIcon`, keep a `Map(id -> { marker, lat, lon, bearing })` across refreshes; animate position over 1000 ms with `requestAnimationFrame` + `lerpLatLng`; heading = feed bearing ?? `bearingBetween(prev, cur)` ?? previous heading; rebuild icons on `zoomend`; remove markers of vanished vehicles; keep tooltip + click to `#/bus/<id>`. Marker anchor: dot centre / pill centre at exact position.
- [ ] CSS: `.veh-pill` (rounded 999px, white 2px border, shadow `0 2px 6px rgba(0,0,0,.3)`, bold 12px tabular numbers, glyph 12px), `.veh-dot` (12px), `.veh-arrow` (triangle on the edge, rotated by `--b`), `.veh.stale { opacity:.45 }`, `.veh.sel { transform: scale(1.2) }`, transition on arrow rotation 600 ms.
- [ ] Screenshot `#/map` at zoom 13 and 16 (scratch `shot2.mjs`), compare with competitor screenshots; fix overlaps/legibility.
- [ ] `npm test` all pass; commit "Map: line-number pills with heading for live vehicles"; push.

### Task 2: Live Metro trains from Porto Digital MQTT

**Files:**
- Create: `public/js/mqtt-live.js`
- Modify: `public/app.js` (state.trains, boot, map drawing, line page meta for metro), `public/_headers` (CSP), `public/js/i18n.js`
- Test: `tests/mqtt-live.test.mjs`

**Interfaces — Produces:**
- `encodeConnect(clientId) / encodeSubscribe(id, topic) -> Uint8Array`, `decodePackets(buf: Uint8Array) -> { packets: [{ type, topic?, payload? }], rest: Uint8Array }` (MQTT 3.1.1, QoS 0, over WebSocket subprotocol `mqtt`).
- `decodeVehiclePositions(bytes: Uint8Array) -> [{ id, label, route, dir, lat, lon, bearing, ts }]` (GTFS-RT FeedMessage: entity=2 → vehicle=4 → trip=1{route_id=5,direction_id=6}, position=2{latitude=1 float, longitude=2 float, bearing=3 float}, timestamp=5, vehicle=8{id=1,label=2}).
- `parseVpTopic(topic) -> { feed, mode, route, dir, head, vehicle } | null` (Digitransit layout: `/gtfsrt/vp/<feed>/<agencyId>/<agencyName>/<mode>/<route>/<dir>/<head>/<trip>/<nextStop>/<start>/<vehicle>/...`).
- `metroRouteId(route) -> "M" + route` when `routes.has("M"+route)`, else null.
- `createLiveFeed({ url, topic, onVehicle, WebSocketImpl = WebSocket }) -> { close() }` — reconnects with backoff 5 s → 60 s.

- [ ] Tests: CONNECT bytes start `0x10` and contain "MQTT" level 4; SUBSCRIBE packet id + topic + QoS 0; `decodePackets` handles two PUBLISH packets in one buffer and a split remainder; protobuf decoder on a hand-encoded FeedMessage (one entity, lat 41.15 lon −8.61 bearing 90 route "D" dir 1 vehicle "5792"); `parseVpTopic` on the real sample `/gtfsrt/vp/1///SUBWAY/D/0/Hospital São João/DU0/5792/00:00/1D75/41;-8/16/10/33/D/EBBC14/`; topic data wins over payload for route/dir; `metroRouteId("Bexp")` → `"MBexp"`, unknown → null.
- [ ] Run → FAIL; implement; run → PASS.
- [ ] CSP: `connect-src 'self' wss://mmt.portodigital.pt`.
- [ ] app.js: start feed for topic `/gtfsrt/vp/1/#` once the map or a metro page is shown (not on boot if hidden); keep `state.trains: Map(id -> vehicle with ts)`, drop entries older than 90 s; draw with `glyph: "train"`; metro line page meta "Metro do Porto · {n} trains live" when n > 0, else keep current text; stop page "Next departures" unchanged.
- [ ] Manual check: `wrangler dev`, map shows trains along metro lines within ~10 s.
- [ ] `npm test`; commit "Live Metro trains from Porto Digital's feed"; push.

### Task 3: Unir stops in travel order (code done; finish when `npm run unir` ends)

**Files:** `scripts/lib/unir.mjs` (`orderUnirLines`), `scripts/build-unir.mjs`, `public/js/unir.js` (`unirDirs`), `public/app.js` (`unirLine(r, dirArg)`), `public/data/unir-stops.json`; tests already added.
- [ ] Check build log: failed ≤ 5 %, `meta.order.lines` ≈ number of Unir lines.
- [ ] Spot-check line 5002 dir 1 starts near Leça and ends at Polo Universitário; screenshot `#/line/U5002`.
- [ ] `npm test`; commit "Unir lines: stops in real travel order per direction"; push.

### Task 4: Metrobus (approximate)

**Files:**
- Create: `scripts/lib/metrobus.mjs`
- Modify: `scripts/build-gtfs.mjs` (FEEDS entry `{ key: "metrobus", prefix: "MB", mode: "bus", sortBase: 1500, synth: buildMetrobusFeed }`), `public/app.js` (approx label), `public/js/i18n.js`
- Test: `tests/metrobus.test.mjs`

**Interfaces — Produces:** `buildMetrobusFeed() -> readFeed-shaped object` (routesRaw, stopsRaw, trips, calendar, stopTimesText, shapesRaw) and `routes.json` entry gets `approx: true`.
- Stations (in order): Casa da Música, Guerra Junqueiro, Bessa, Pinheiro Manso, Serralves, João de Barros, Império — coordinates looked up once from OpenStreetMap and written as constants with a source comment.
- Service: 06:30–22:00 every day; headway 10 min 07:00–10:00 and 17:00–20:00 Mon–Fri, else 15 min; run time 2 min between stations (≈12 min end to end), both directions; colour Metro's Metrobus colour (from OSM route relation if tagged, else `#00A0A0`).
- [ ] Tests: 7 stops each direction; first departure 06:30, last ≤ 22:00; weekday 08:00–09:00 has 6 departures per direction, Saturday same hour 4; stop times increase by 120 s.
- [ ] Run → FAIL; implement; PASS; `npm run gtfs` rebuild; any time shown for an `approx` route gets "≈" and the note "Metrobus times are approximate: Metro do Porto publishes only the frequency."
- [ ] `npm test`; commit "Metrobus Boavista line (approximate times)"; push.

### Task 5: DTS (Linhas Douro, Tâmega e Sousa) buses

**Files:**
- Create: `scripts/lib/dts.mjs`, `scripts/fetch-dts.mjs` (writes raw cache `data-cache/dts/*.json`, git-ignored)
- Modify: `scripts/build-gtfs.mjs` (FEEDS `{ key: "dts", prefix: "D", mode: "bus", sortBase: 3000, synth: buildDtsFeed }`), `package.json` (`"dts": "node scripts/fetch-dts.mjs"`), `.gitignore`
- Test: `tests/dts.test.mjs`

**Interfaces — Produces:**
- API: `GET serverapp.cimts.wegoshare.com/api/cimtamegaesousa/index/routes` (route list; `id` "1:IR1001" → code "IR1001"), `/index/stops`, `GET services.cimts.wegoshare.com/v3/busdata/gtfs/timetable?route_id=<code>&direction=<0|1>&date=YYYY-MM-DD` (→ `available_trips`), the same with `trip_id=<id>` for that trip's stop times (shape confirmed at implementation time; record a fixture), `POST …/v3/busdata/gtfs/shapes` (body to be confirmed from main.js).
- `buildDtsFeed(cacheDir) -> readFeed-shaped object`; trips deduped by `trip_id`; service per day type from which sample dates (a Wednesday, Saturday, Sunday) list the trip.
- [ ] Record fixtures from one real route (IR1001) into `tests/fixtures/dts/`; tests: route → `D168`-style short name with operator colour; trip on Wednesday only → weekday calendar; stop_times monotonic; RAIL routes skipped.
- [ ] Run → FAIL; implement; PASS.
- [ ] `npm run dts` (background, ~4 concurrent), then `npm run gtfs`; check a few lines in the app (Felgueiras – Vizela).
- [ ] `npm test`; commit "DTS buses (Douro, Tâmega e Sousa) by timetable"; push.
