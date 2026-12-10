// Live vehicle positions from Porto Digital's public MQTT broker
// (wss://mmt.portodigital.pt/websocket/, Digitransit-style GTFS-Realtime topics).
// Feed 1 is Metro do Porto (mode SUBWAY), feed 2 STCP. A tiny MQTT 3.1.1 client
// (QoS 0 subscribe only) and a GTFS-RT VehiclePosition decoder, so the app needs
// no libraries. Pure apart from the WebSocket, which tests replace.

export const PORTO_DIGITAL_MQTT = "wss://mmt.portodigital.pt/websocket/";

const enc = new TextEncoder(), dec = new TextDecoder();

function remainingLength(n) {
  const out = [];
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; out.push(d); } while (n);
  return out;
}
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };

/** CONNECT: protocol MQTT level 4, clean session, keep-alive 60 s. */
export function encodeConnect(clientId) {
  const body = [...str("MQTT"), 4, 0x02, 0, 60, ...str(clientId)];
  return Uint8Array.from([0x10, ...remainingLength(body.length), ...body]);
}

/** SUBSCRIBE one topic at QoS 0. */
export function encodeSubscribe(id, topic) {
  const body = [id >> 8, id & 255, ...str(topic), 0];
  return Uint8Array.from([0x82, ...remainingLength(body.length), ...body]);
}

export const PINGREQ = Uint8Array.from([0xc0, 0]);

/** Splits a byte stream into MQTT packets; `rest` is an incomplete tail to prepend to the next chunk. */
export function decodePackets(buf) {
  const packets = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0, mul = 1, j = i + 1, ok = false;
    for (let k = 0; k < 4 && j < buf.length; k++, j++) {
      len += (buf[j] & 127) * mul;
      mul *= 128;
      if (!(buf[j] & 128)) { ok = true; j++; break; }
    }
    if (!ok || j + len > buf.length) break;
    const type = buf[i] >> 4, body = buf.subarray(j, j + len);
    if (type === 3) {
      const tl = (body[0] << 8) | body[1];
      const qos = (buf[i] >> 1) & 3;
      const start = 2 + tl + (qos ? 2 : 0);
      packets.push({ type, topic: dec.decode(body.subarray(2, 2 + tl)), payload: body.subarray(start) });
    } else packets.push({ type });
    i = j + len;
  }
  return { packets, rest: buf.subarray(i) };
}

// ---- protobuf (just what GTFS-RT VehiclePosition needs) ----
function* fields(b) {
  let i = 0;
  const varint = () => {
    let v = 0, m = 1, byte;
    do { if (i >= b.length) throw new Error("eof"); byte = b[i++]; v += (byte & 127) * m; m *= 128; } while (byte & 128);
    return v;
  };
  while (i < b.length) {
    const key = varint(), no = Math.floor(key / 8), wt = key % 8;
    if (wt === 0) yield [no, varint()];
    else if (wt === 1) { if (i + 8 > b.length) throw new Error("eof"); i += 8; }
    else if (wt === 2) { const n = varint(); if (i + n > b.length) throw new Error("eof"); yield [no, b.subarray(i, i + n)]; i += n; }
    else if (wt === 5) { if (i + 4 > b.length) throw new Error("eof"); yield [no, new DataView(b.buffer, b.byteOffset + i, 4).getFloat32(0, true)]; i += 4; }
    else throw new Error("wire type");
  }
}
const text = (v) => (v instanceof Uint8Array ? dec.decode(v) : "");

function vehiclePosition(b) {
  const v = { id: "", route: "", trip: "", dir: null, lat: NaN, lon: NaN, bearing: null, head: "", ts: 0 };
  for (const [no, val] of fields(b)) {
    if (no === 1 && val instanceof Uint8Array) for (const [n, x] of fields(val)) {
      if (n === 1) v.trip = text(x); else if (n === 5) v.route = text(x); else if (n === 6) v.dir = x;
    } else if (no === 2 && val instanceof Uint8Array) for (const [n, x] of fields(val)) {
      if (n === 1) v.lat = x; else if (n === 2) v.lon = x; else if (n === 3) v.bearing = x;
    } else if (no === 5) v.ts = val;
    else if (no === 8 && val instanceof Uint8Array) for (const [n, x] of fields(val)) {
      if (n === 1) v.id = text(x); else if (n === 2) v.head = text(x);
    }
  }
  return v;
}

/** GTFS-RT FeedMessage bytes -> [{ id, route, trip, dir, lat, lon, bearing, head, ts }] (bad input -> []) */
export function decodeVehiclePositions(bytes) {
  const out = [];
  try {
    for (const [no, ent] of fields(bytes)) {
      if (no !== 2 || !(ent instanceof Uint8Array)) continue;
      for (const [n, x] of fields(ent)) {
        if (n !== 4 || !(x instanceof Uint8Array)) continue;
        const v = vehiclePosition(x);
        if (Number.isFinite(v.lat) && Number.isFinite(v.lon) && (v.lat || v.lon)) out.push(v);
      }
    }
  } catch { return out; }
  return out;
}

/** "/gtfsrt/vp/<feed>/<agencyId>/<agencyName>/<mode>/<route>/<dir>/<head>/<trip>/<nextStop>/<start>/<vehicle>/…" */
export function parseVpTopic(topic) {
  const p = String(topic || "").split("/");
  if (p[1] !== "gtfsrt" || p[2] !== "vp" || p.length < 14) return null;
  return { feed: p[3], mode: p[6], route: p[7], dir: p[8] === "" ? null : Number(p[8]), head: p[9], vehicle: p[13] };
}

/** Metro line in the feed ("D", "Bexp") -> the app's route id ("MD"), or null if unknown. */
export const metroRouteId = (route, routes) => (route && routes.has(`M${route}`) ? `M${route}` : null);

/**
 * Keeps a subscription open; onVehicle({ topic, vehicle }) per vehicle position.
 * Reconnects after 5 s, doubling up to 60 s; a connection silent for 90 s is closed
 * (a phone switching networks can leave a socket "open" but dead); close() stops for good.
 */
export function createLiveFeed({ url = PORTO_DIGITAL_MQTT, topic, onVehicle, WebSocketImpl = globalThis.WebSocket,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms), setIntervalFn = (fn, ms) => setInterval(fn, ms), clearIntervalFn = (h) => clearInterval(h), now = () => Date.now() } = {}) {
  let ws = null, closed = false, delay = 5000, rest = new Uint8Array(), ping = null, lastRx = 0;
  const open = () => {
    if (closed) return;
    try { ws = new WebSocketImpl(url, "mqtt"); } catch { return retry(); }
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(encodeConnect(`porto-travel-${Math.random().toString(36).slice(2, 10)}`));
    ws.onmessage = (ev) => {
      lastRx = now();
      const chunk = new Uint8Array(ev.data);
      const all = rest.length ? Uint8Array.from([...rest, ...chunk]) : chunk;
      const { packets, rest: r } = decodePackets(all);
      rest = r.length ? Uint8Array.from(r) : new Uint8Array();
      for (const p of packets) {
        if (p.type === 2) { delay = 5000; ws.send(encodeSubscribe(1, topic)); ping = setIntervalFn(() => {
          if (now() - lastRx > 90000) { try { ws?.close(); } catch {} return; }
          ws?.send(PINGREQ);
        }, 30000); }
        else if (p.type === 3) {
          const t = parseVpTopic(p.topic);
          for (const vehicle of decodeVehiclePositions(p.payload)) onVehicle({ topic: t, vehicle });
        }
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => { if (ping) clearIntervalFn(ping); ping = null; ws = null; rest = new Uint8Array(); retry(); };
  };
  const retry = () => {
    if (closed) return;
    const d = delay;
    delay = Math.min(60000, delay * 2);
    setTimeoutFn(open, d);
  };
  open();
  return { close() { closed = true; if (ping) clearIntervalFn(ping); try { ws?.close(); } catch {} } };
}
