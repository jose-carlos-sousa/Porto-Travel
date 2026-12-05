# Porto Bus Live

Live map of STCP buses in Porto, with nearby stops and arrival estimates, and a
trip planner for buses + Metro do Porto + CP trains ("FEUP → home", up to 2 changes).
CP trains (the Porto urban lines to Braga, Guimarães, Marco, Aveiro and Leixões, plus regional
trains on the Douro, Minho, Norte and Vouga lines) and Unir (AMP) buses are included by timetable
(no live data for them); the trip planner uses STCP, Metro and trains.
It runs as a Cloudflare Worker and serves a static PWA from `public/`.

**Ask in plain words, in Portuguese or English.** The assistant answers from the app's own
timetables, live buses, trip planner and OpenStreetMap, and every answer ends in cards you
can tap to check it.

| Getting there | Places nearby | Next departures (EN) | Home screen |
|:---:|:---:|:---:|:---:|
| <img src="docs/screenshots/ask-trip.png" width="200" alt="Asking 'Como vou para o aeroporto?' gives the fastest Metro D then E trip, a bus option and the walking-light option, with times"> | <img src="docs/screenshots/ask-places.png" width="200" alt="Asking for the nearest pharmacy lists three pharmacies with distance and walking time, plus tappable cards"> | <img src="docs/screenshots/ask-departures-en.png" width="200" alt="Asking 'When's the next 204 at FEUP?' lists the next departures in both directions, marked as timetable times"> | <img src="docs/screenshots/home.png" width="200" alt="Home screen: an Ask box with example questions, then the next departures from stops near you"> |

The home screen puts the Ask box first, then what is leaving from the stops around you
(live where buses report GPS, timetable otherwise). Portuguese is the default; PT | EN switches.

## Run it

```bash
npm install          # also copies Leaflet into public/vendor
npm run gtfs         # downloads the newest STCP + Metro + CP GTFS and builds public/data/*.json
npm run dev          # http://localhost:8787
npm test             # unit tests (planner, timetables, calendar, places, sharing, assistant)
npm run e2e          # phone-size checks in Chrome against the dev server (screenshots in e2e-out/)
npm run eval:agent   # assistant accuracy check against the real model (needs the API key, see below)
npm run deploy       # needs `npx wrangler login` the first time
```

`public/data/` is generated but committed so deploys work without a rebuild.
Run `npm run gtfs` again when STCP or the Metro publish a new feed (STCP publishes often).
`npm run gtfs -- "" metro.zip` builds with a local Metro zip and downloads the others (the
portal's newest Metro resource is sometimes a broken zip).

**Trains.** CP publishes one national GTFS (`publico.cp.pt/gtfs/gtfs.zip`) a year ahead;
`scripts/lib/cp.mjs` keeps the trains that serve the Porto area (and regional trains that call
at a station of the urban lines, e.g. Marco → Régua), groups them into lines, adds directions and
straight-line shapes, and restores accents in station names. Long-distance Alfa Pendular and
Intercidades trains (reserved seats) are left out. Train timetables come from the coming days,
not the last day of the feed, and keep each trip's train number. There are no live delays:
Infraestruturas de Portugal's departures board refuses non-browser clients and its robots.txt
asks bots to stay out, so the app doesn't use it.
`npm run gtfs -- stcp.zip metro.zip` builds from local zips.

Both feeds on the portal can lag behind: their end dates are in `routes.json` → `meta.feeds`.
Timetables are built per day type (weekday / Saturday / Sunday & holidays) from the latest
date of that type in each feed, so an expired feed still gives typical times; the Trip screen
then says "Timetables from <month>; times may have changed".

## Ask tab (travel assistant)

A chat where people ask things like "next 204 at Bolhão?" or "FEUP to Ribeira after 23:00?".
It uses DeepSeek V4.1 Flash (`deepseek-v4.1-flash`) through [OpenCode](https://opencode.ai)
and answers from the app's own data: the model calls lookup tools (`search_places`, `plan_trip`,
`next_departures`, `line_info`, `nearby_stops`, `find_places`, `user_context`), which run **in the browser** on
the same timetables, live buses and trip planner as the rest of the app. The Worker only relays
each model call. Cards under an answer come from the lookups, not the model's text, and times or
line names in an answer that don't appear in the lookups get a "Check the details" note.

**Setup.** The API key stays on the server:

```bash
cp .dev.vars.example .dev.vars      # then put your key in OPENCODE_API_KEY=… and restart npm run dev
npx wrangler secret put OPENCODE_API_KEY   # production
```

`OPENCODE_PLAN` picks how calls are paid. **`go`**: your OpenCode Go subscription
(`https://opencode.ai/inference/go/openai/v1`). Go is meant for coding agents, so use it for
local testing; each call sends the app's own User-Agent and a per-visitor `x-opencode-session`,
as Go requires. **`zen`** (the default in `wrangler.jsonc`): pay per request from OpenCode Console
credit (`https://opencode.ai/inference/openai/v1`), the one meant for a public site. Same key works
for both; Zen needs credit on the account.

Without a key, `/api/agent` answers 503 and the Ask tab says the assistant isn't set up;
the rest of the app is unaffected. Before relying on it publicly, check that OpenCode's terms
allow a key to serve a public website, and **set a monthly spending limit in the OpenCode console**:
the app's own limits are the first line, that limit is the backstop.

**Limits** (`vars` in `wrangler.jsonc`; counted per model call, one question is usually 2–4):
`AGENT_DAILY_PER_VISITOR` 400 (about 100 questions), `AGENT_PER_MINUTE` 12, `AGENT_DAILY_GLOBAL` 6000 (past it the
assistant pauses for everyone until midnight UTC). Visitors are counted by a hash of IP (IPv6 per /64)
and date, never stored raw, in one SQLite Durable Object (`AgentQuota`, free plan). `/api/agent` only
accepts same-origin JSON POSTs; to call it from the Capacitor app, add its origin to
`AGENT_ALLOWED_ORIGINS` (e.g. `capacitor://localhost`). Requests are checked (≤ 40 messages,
questions ≤ 1,000 chars, only the six tools, ≤ 6 lookup rounds per question) and the system prompt
and tool list are fixed in `src/agent/prompt.js`. Logs record status, time, tokens and tool names,
never chat text or locations.

**Before a deploy**, with the key in `.dev.vars` and `npm run dev` running: `npm run eval:agent`
asks ~40 real questions (bus, Metro, trains, walking vs riding, follow-ups, last departures, honest limits, night trips, Portuguese, off-topic, prompt injection, unknown
places, no location) and fails if a lookup is skipped or an answer names a time or line the lookups
didn't return. It uses ~50 model calls; for repeated runs put `AGENT_PER_MINUTE=60` and
`AGENT_DAILY_PER_VISITOR=1000` in `.dev.vars`.

## How it works

| Piece | What it does |
|---|---|
| `src/worker.js` | `GET /api/buses` reads STCP's own real-time feed (`stcp.pt/api/network/vehicles`, the one behind stcp.pt's live map; `src/stcp-live.js`) and falls back to the city's FIWARE broker (`vehicleType==bus`) if STCP fails. It keeps only the useful fields, caches for 15 s at the edge (one upstream request per 15 s for everyone) and adds CORS. `GET /api/sharing` does the same for the bike/scooter sharing spots (`src/sharing.js`, cached 60 s). Broker calls are retried once. Everything else comes from static assets. |
| `GET /api/geocode?q=` | Address search through [Photon](https://photon.komoot.io) (OpenStreetMap data, allows search as you type). Results are limited to the area STCP serves, deduplicated and cached for a day. Photon is a free, fair-use service: for heavy traffic, host your own instance or switch to a paid geocoder. |
| `scripts/build-gtfs.mjs` | Turns the official STCP and Metro do Porto GTFS (dadosabertos.cm-porto.pt) and CP's train GTFS (Porto area only, see `scripts/lib/cp.mjs`) into `routes.json`, `stops.json` (~2.6k stops/stations plus the lines that serve each one), `patterns.json` (one per shape: polyline, stop order, mean scheduled offsets) and `tt-weekday/saturday/sunday.json` (exact per-trip times, ~60–100 KB gzipped each; see `scripts/lib/timetable.mjs`). Metro IDs are prefixed `M` (`M5766`, route `MD`); train IDs `C` (`C94_1008` = Porto São Bento, route `CBraga`). |
| `public/js/planner.js` | Trip planning with RAPTOR over the timetables: walk ≤ 1 km to/from stops, walk ≤ 400 m between stops when changing, up to 3 rides. Returns Fastest / Fewest changes / Least walking. `calendar.js` picks the day type (PT holidays count as Sunday) and adds yesterday's after-midnight or tomorrow's early runs. `live.js` replaces the first bus's timetable time with its live ETA and drops trips that can no longer be caught. |
| `public/trip.js` | Trip tab UI: `#/trip?from=…&to=…&when=…`, place picker (`#/trip/pick/from|to|save`), step-by-step details (`#/trip/:n`), trip on the map. Saved places (Home, Work, …) and recent trips live in localStorage (`js/places.js`). Timetables load only when the Trip tab or a Metro station is opened. |
| `public/js/transit.js` | Logic with no DOM code: snaps each live bus onto its line's shape (route + direction from the feed), then estimates its arrival at a stop from its distance along the shape and the scheduled travel times. |
| `src/agent/*` | `POST /api/agent`: checks the request (`validate.js`), counts it (`quota.js`), adds the system prompt and tools (`prompt.js`) and calls OpenCode (`opencode.js`: 25 s timeout, one retry on 5xx, unknown tools dropped). |
| `public/ask.js`, `public/js/agent*.js`, `public/js/richtext.js` | Ask tab: the agent loop (`agent.js`, ≤ 6 model calls per question, keeps long chats under the limits), the lookup tools (`agent-tools.js`), and the formatter that escapes everything and allows only bold, bullets and in-app `#/…` links. The chat is kept for the tab (sessionStorage). |
| `public/app.js` | List-first UI with hash routes (`#/`, `#/trip`, `#/ask`, `#/lines`, `#/line/:id/:dir`, `#/stop/:id`, `#/bus/:id`, `#/map`): search, nearby stops with the next arrivals, favourite stops, a line page showing each bus between its stops, and a secondary Leaflet map. If GPS gives a bad fix (e.g. an IP guess that puts you in Lisbon), it explains why and lets you pick your location on the map. |

The broker's trip IDs (`200_0_1|345|D1|T18|N3`) use a newer schedule version
than the public GTFS, so they only partly match. That is why buses are matched by
position on the shape and not by trip ID.

## Turning it into a mobile app

The frontend is plain HTML/JS with no build step, so it can be wrapped as is:

1. `npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios`
2. `npx cap init "Porto Bus" pt.porto.bus --web-dir public`
3. In `index.html`, before `app.js`, set the deployed Worker as the API:
   `<script>window.PORTO_API_BASE = "https://porto-travel.<you>.workers.dev"</script>`
   (also used for `/data/*`; leave it out to use the bundled data instead.)
4. `npx cap add android && npx cap open android`
5. Swap `navigator.geolocation` for `@capacitor/geolocation` if you need
   background location.

## Ideas for next steps

- Scheduled departures on bus stop pages (the timetables are already there; Metro stations use them)
- A home-screen widget in the mobile app
- Cron Trigger that rebuilds the GTFS data weekly into R2/KV
- Use your own tile provider in production: OSM's public tiles are fine for
  personal use, but not for heavy traffic
