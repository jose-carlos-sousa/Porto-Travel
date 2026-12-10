import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeConnect, encodeSubscribe, decodePackets, decodeVehiclePositions, parseVpTopic, metroRouteId, createLiveFeed } from "../public/js/mqtt-live.js";

// a real message from wss://mmt.portodigital.pt/websocket/ (2026-12-10)
const REAL_TOPIC = "/gtfsrt/vp/1///SUBWAY/D/0/Hospital São João/DU0/5792/00:00/1D75/41;-8/16/10/33/D/EBBC14/";
const REAL = Uint8Array.from(Buffer.from("Cg0KAzEuMBABGMWb69gGEocBCiQ4MmY3YmVkYS1mNGIzLTExZjEtYjEwYy0wMjQyYWMxNDAwMDciXwoRCgNEVTASBTAwOjAwKgFEMAASHQ3ScyRCFfCmCcEdlESdQyEAAAAAAAAAAC0AAAAAGAAgAigAMAA6BDU3OTJCGwoEMUQ3NRITSG9zcGl0YWwgU8OjbyBKb8Ojb0gA", "base64"));

test("encodeConnect: MQTT 3.1.1 CONNECT, clean session", () => {
  const b = encodeConnect("pt-abc");
  assert.equal(b[0], 0x10);
  assert.equal(b[1], b.length - 2);
  assert.deepEqual([...b.slice(2, 8)], [0, 4, 77, 81, 84, 84]); // "MQTT"
  assert.equal(b[8], 4); // protocol level
  assert.equal(b[9] & 0x02, 0x02); // clean session
  assert.equal(new TextDecoder().decode(b.slice(-6)), "pt-abc");
});

test("encodeSubscribe: packet id, topic, QoS 0", () => {
  const b = encodeSubscribe(7, "/gtfsrt/vp/1/#");
  assert.equal(b[0], 0x82);
  assert.equal(b[1], b.length - 2);
  assert.deepEqual([...b.slice(2, 4)], [0, 7]);
  assert.equal(new TextDecoder().decode(b.slice(6, -1)), "/gtfsrt/vp/1/#");
  assert.equal(b.at(-1), 0);
});

const publish = (topic, payload) => {
  const t = new TextEncoder().encode(topic);
  const body = [t.length >> 8, t.length & 255, ...t, ...payload];
  const len = [];
  let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
  return [0x30, ...len, ...body];
};

test("decodePackets: two PUBLISH in one frame, a split remainder, long lengths", () => {
  const big = new Uint8Array(300).fill(1);
  const all = Uint8Array.from([...publish("a/b", [1, 2]), ...publish("c", big), 0x30, 0x05]);
  const { packets, rest } = decodePackets(all);
  assert.equal(packets.length, 2);
  assert.equal(packets[0].type, 3);
  assert.equal(packets[0].topic, "a/b");
  assert.deepEqual([...packets[0].payload], [1, 2]);
  assert.equal(packets[1].payload.length, 300);
  assert.deepEqual([...rest], [0x30, 0x05]);
  assert.equal(decodePackets(Uint8Array.from([0x20, 2, 0, 0])).packets[0].type, 2); // CONNACK
});

test("decodeVehiclePositions: a real Porto Digital message", () => {
  const [v] = decodeVehiclePositions(REAL);
  assert.equal(v.id, "1D75");
  assert.equal(v.route, "D");
  assert.equal(v.trip, "DU0");
  assert.ok(Math.abs(v.lat - 41.1131) < 1e-3);
  assert.ok(Math.abs(v.lon + 8.6033) < 1e-3);
  assert.ok(Math.abs(v.bearing - 314.5) < 1);
  assert.equal(v.head, "Hospital São João");
});

test("decodeVehiclePositions: garbage doesn't throw", () => {
  assert.deepEqual(decodeVehiclePositions(Uint8Array.from([0xff, 0xff, 0xff])), []);
  assert.deepEqual(decodeVehiclePositions(new Uint8Array()), []);
});

test("parseVpTopic: Digitransit topic layout", () => {
  assert.deepEqual(parseVpTopic(REAL_TOPIC), { feed: "1", mode: "SUBWAY", route: "D", dir: 0, head: "Hospital São João", vehicle: "1D75" });
  assert.equal(parseVpTopic("/other/x"), null);
});

test("metroRouteId: only Metro lines the app knows", () => {
  const routes = new Map([["MD", {}], ["MBexp", {}]]);
  assert.equal(metroRouteId("D", routes), "MD");
  assert.equal(metroRouteId("Bexp", routes), "MBexp");
  assert.equal(metroRouteId("Z", routes), null);
});

test("createLiveFeed: connects, subscribes after CONNACK, hands over vehicles, reconnects with backoff", async () => {
  const sockets = [], timers = [];
  class FakeWS {
    constructor(url, proto) { this.url = url; this.proto = proto; this.sent = []; sockets.push(this); }
    send(b) { this.sent.push(b); }
    close() { this.onclose?.(); }
  }
  const got = [];
  const feed = createLiveFeed({ url: "wss://x/", topic: "/gtfsrt/vp/1/#", onVehicle: (v) => got.push(v), WebSocketImpl: FakeWS,
    setTimeoutFn: (fn, ms) => timers.push([fn, ms]) });
  const ws = sockets[0];
  assert.equal(ws.proto, "mqtt");
  ws.onopen();
  assert.equal(ws.sent[0][0], 0x10);
  ws.onmessage({ data: Uint8Array.from([0x20, 2, 0, 0]).buffer });
  assert.equal(ws.sent[1][0], 0x82);
  ws.onmessage({ data: Uint8Array.from(publish(REAL_TOPIC, REAL)).buffer });
  assert.equal(got.length, 1);
  assert.equal(got[0].vehicle.id, "1D75");
  assert.equal(got[0].topic.route, "D");
  ws.onclose();
  assert.equal(timers.at(-1)[1], 5000);
  timers.at(-1)[0]();
  sockets[1].onclose();
  assert.equal(timers.at(-1)[1], 10000);
  feed.close();
  const n = timers.length;
  sockets.at(-1).onclose?.();
  assert.equal(timers.length, n, "no reconnect after close()");
});

test("createLiveFeed: a silent connection is closed after 90 s so it reconnects", () => {
  const sockets = [], intervals = [];
  let now = 0;
  class FakeWS {
    constructor() { this.sent = []; this.closed = 0; sockets.push(this); }
    send(b) { this.sent.push(b); }
    close() { this.closed++; this.onclose?.(); }
  }
  createLiveFeed({ topic: "t", onVehicle: () => {}, WebSocketImpl: FakeWS, now: () => now,
    setTimeoutFn: () => {}, setIntervalFn: (fn, ms) => { intervals.push([fn, ms]); return intervals.length; }, clearIntervalFn: () => {} });
  const ws = sockets[0];
  ws.onopen();
  ws.onmessage({ data: Uint8Array.from([0x20, 2, 0, 0]).buffer });
  const tick = () => intervals.forEach(([fn]) => fn());
  now = 60000; tick();
  assert.equal(ws.closed, 0, "quiet for 60 s is fine");
  now = 95000; tick();
  assert.equal(ws.closed, 1, "quiet for over 90 s: closed");
});
