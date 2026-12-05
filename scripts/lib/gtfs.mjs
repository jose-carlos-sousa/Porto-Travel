// Shared GTFS helpers for the build scripts: CSV parsing, polyline encoding,
// simplification and downloading feeds from Porto's open data portal (CKAN).
import { readFileSync } from "node:fs";

const CKAN = "https://dadosabertos.cm-porto.pt/api/3/action/package_show?id=";

/** Newest GTFS zip of a portal dataset (or at `url`), or a local file when `local` is given. */
export async function loadZip(datasetId, local, url) {
  if (local) {
    console.log("Reading", local);
    return { bytes: new Uint8Array(readFileSync(local)), source: local };
  }
  if (url) {
    console.log(`Downloading ${url} …`);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Download failed: ${r.status}`);
    return { bytes: new Uint8Array(await r.arrayBuffer()), source: url.split("/").pop() };
  }
  console.log(`Looking up newest GTFS for ${datasetId}…`);
  const pkg = await (await fetch(CKAN + datasetId)).json();
  const res = pkg.result.resources
    .filter((r) => /zip|gtfs/i.test(r.format || "") && r.url && /\.zip$|download\/___$/i.test(r.url))
    .sort((a, b) => (b.created || "").localeCompare(a.created || ""))[0];
  if (!res) throw new Error(`No GTFS resource found for ${datasetId}`);
  console.log(`Downloading "${res.name}" …`);
  const r = await fetch(res.url);
  if (!r.ok) throw new Error(`Download failed: ${r.status}`);
  return { bytes: new Uint8Array(await r.arrayBuffer()), source: res.name };
}

// ---------- CSV ----------
export function parseLine(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export function* rows(text) {
  text = text.replace(/^﻿/, "");
  let pos = text.indexOf("\n");
  const header = parseLine(text.slice(0, pos).replace(/\r$/, ""));
  pos++;
  while (pos < text.length) {
    let end = text.indexOf("\n", pos);
    if (end === -1) end = text.length;
    const line = text.slice(pos, end).replace(/\r$/, "");
    pos = end + 1;
    if (!line) continue;
    const vals = parseLine(line);
    const o = {};
    for (let i = 0; i < header.length; i++) o[header[i]] = vals[i];
    yield o;
  }
}

// ---------- geometry ----------
export function encodePolyline(points) {
  let lastLat = 0, lastLon = 0, out = "";
  const enc = (v) => {
    v = v < 0 ? ~(v << 1) : v << 1;
    let s = "";
    while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; }
    return s + String.fromCharCode(v + 63);
  };
  for (const [lat, lon] of points) {
    const la = Math.round(lat * 1e5), lo = Math.round(lon * 1e5);
    out += enc(la - lastLat) + enc(lo - lastLon);
    lastLat = la; lastLon = lo;
  }
  return out;
}

// Douglas–Peucker in a local metric projection; tolerance in meters.
export function simplify(pts, tol) {
  if (pts.length < 3) return pts.map((_, i) => i);
  const k = Math.cos((pts[0][0] * Math.PI) / 180);
  const xy = pts.map(([la, lo]) => [lo * 111320 * k, la * 110540]);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a], [bx, by] = xy[b];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1e-9;
    let maxD = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let t = ((px - ax) * dx + (py - ay) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol * tol) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  keep.forEach((v, i) => v && out.push(i));
  return out;
}

const toSec = (t) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + s;
};

