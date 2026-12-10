# Map markers, live Metro, Unir stop order, Metrobus, DTS — short design

## Why
The map shows live buses as unlabeled coloured dots. A competing Porto app
(stcp.tiagoanoliveira.pt) shows bus-shaped icons with line numbers and reads much
better. Goal: a modern marker that beats it (readable, shows heading, stays clean
zoomed out), plus coverage it has and we lack.

## Approaches (markers)
- **A. Line-number pill + heading arrow (chosen).** Readable upright number, shows
  direction, collapses to a dot+arrow when zoomed out, glides between updates.
- B. Top-down rotating bus (Uber style): rotated numbers unreadable, tiny when far.
- C. Polished side-view bus like the competitor: no heading, looks like a copy.

## Design
1. **Markers** (public/app.js map): `L.divIcon` HTML.
   - zoom >= 14: pill (line colour, white outline, soft shadow, glyph + number) with
     an arrow on the edge facing the bearing.
   - zoom < 14: dot in line colour with a small heading notch.
   - bearing from the feed; otherwise from the last two positions.
   - positions animate ~1 s between updates; stale positions fade.
2. **Live Metro** from Porto Digital's public MQTT broker
   (`wss://mmt.portodigital.pt/websocket/`, topic `/gtfsrt/vp/1/...`, mode SUBWAY).
   Topic carries route, direction, headsign, vehicle, bearing; payload is GTFS-RT.
   Shown with the same pill and a train glyph. Metro pages stop saying "no live data"
   when trains are reporting.
3. **Unir stop order**: AMP stop timetables carry `ordem:`, `sentido`, `padrao`
   per departure; `npm run unir` builds each line's ordered stops per direction
   (main pattern) into unir-stops.json `lines`; the line page shows a strip per
   direction like STCP lines, other stops listed after.
4. **Metrobus**: no timetable is published anywhere (checked city portal, Metro
   GTFS, AMP, Transitland). Add as an *approximate* line: the 7 stations (Casa da
   Música – Império), positions from OpenStreetMap, 06:30–22:00, every 10 min at
   peaks (07–10, 17–20) and 15 min otherwise; labelled as approximate everywhere.
5. **DTS** (Linhas Douro, Tâmega e Sousa): no public GTFS file; the operator site's
   unauthenticated API (services.cimts.wegoshare.com/v3, serverapp…/cimtamegaesousa)
   serves routes, stops and per-trip timetables. A slow, build-time-only script
   turns it into the app's data format. Bus lines only (CP is already in the app).

## Non-goals
Using the competitor's own backend (private). Live Unir positions (not in the public feed).
