// Live STCP bus positions from STCP's own website API (the one behind
// stcp.pt's real-time map). The city's FIWARE broker carries the same buses
// but it can stop updating; this is the main source and FIWARE the fallback.
// STCP's robots.txt asks automated clients to keep out of /api: we fetch at
// most once per cache period for all visitors together.

export const STCP_VEHICLES = "https://stcp.pt/api/network/vehicles";
const UA = "porto-travel/1.0 (live bus map; cached, one request per 15 s)";

/** STCP vehicle -> the app's bus shape. `ts` comes from when we fetched (STCP sends none). */
export function slimStcpVehicle(v, ts) {
  const num = (x) => (x == null || x === "" ? NaN : Number(x));
  const lat = num(v?.latitude), lon = num(v?.longitude);
  if (!v?.route_id || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  return {
    id: String(v.vehicle_id ?? `${v.route_id}:${lat.toFixed(5)},${lon.toFixed(5)}`),
    route: String(v.route_id),
    dir: v.direction_id != null ? Number(v.direction_id) : null,
    trip: v.vehicle_id ?? null,
    lat,
    lon,
    bearing: Number.isFinite(num(v.bearing)) ? num(v.bearing) : null,
    speed: null,
    ts: v.timestamp ? new Date(v.timestamp * (v.timestamp < 1e12 ? 1000 : 1)).toISOString() : ts,
  };
}

/** -> [bus] or throws (bad status, bad shape, nobody reporting) */
export async function fetchStcpBuses(fetchFn = fetch, now = new Date()) {
  const r = await fetchFn(STCP_VEHICLES, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`STCP ${r.status}`);
  const body = await r.json();
  if (!body?.success || !Array.isArray(body.vehicles)) throw new Error("STCP: unexpected answer");
  const buses = body.vehicles.map((v) => slimStcpVehicle(v, now.toISOString())).filter(Boolean);
  if (!buses.length) throw new Error("STCP: no buses");
  return buses;
}
