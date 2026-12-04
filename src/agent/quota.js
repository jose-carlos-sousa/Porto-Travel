// Usage limits for the assistant, counted per model call:
// per visitor per day, per visitor per minute, and for everyone per day.
// takeQuota is pure; AgentQuota is the single Durable Object that stores the counts,
// so concurrent requests are counted one at a time.

const DAY_MS = 86400000;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * rec: { day: "YYYY-MM-DD", global: n, visitor: { n: calls today, m: minute index, c: calls in that minute } | null } | null
 * limits: { perVisitorDay, perMinute, globalDay }
 * -> { ok, rec, remainingToday } | { ok: false, scope: "global"|"visitor"|"minute", retryAfter, rec }
 */
export function takeQuota(rec, { nowMs, limits }) {
  const day = utcDay(nowMs);
  if (!rec || rec.day !== day) rec = { day, global: 0, visitor: null };
  const minute = Math.floor(nowMs / 60000);
  const v = rec.visitor ? { ...rec.visitor } : { n: 0, m: minute, c: 0 };
  if (v.m !== minute) { v.m = minute; v.c = 0; }
  const toMidnight = Math.ceil(((Math.floor(nowMs / DAY_MS) + 1) * DAY_MS - nowMs) / 1000);
  if (rec.global >= limits.globalDay) return { ok: false, scope: "global", retryAfter: toMidnight, rec };
  if (v.n >= limits.perVisitorDay) return { ok: false, scope: "visitor", retryAfter: toMidnight, rec };
  if (v.c >= limits.perMinute) return { ok: false, scope: "minute", retryAfter: Math.max(1, Math.ceil(((minute + 1) * 60000 - nowMs) / 1000)), rec };
  v.n++; v.c++;
  return { ok: true, rec: { day, global: rec.global + 1, visitor: v }, remainingToday: limits.perVisitorDay - v.n };
}

const num = (x, d) => (Number.isFinite(+x) && +x >= 0 ? Math.floor(+x) : d);

/**
 * Durable Object. POST {visitor, limits} -> takeQuota's answer (without rec).
 * Keys: "day", "g" (global count), "v:<visitor>". A new day wipes the old keys.
 */
export class AgentQuota {
  constructor(state, env, nowFn = Date.now) {
    this.storage = state.storage;
    this.now = nowFn;
  }

  async fetch(request) {
    const { visitor, limits: l = {} } = await request.json();
    if (typeof visitor !== "string" || !/^[0-9a-f]{8,64}$/.test(visitor)) return Response.json({ error: "bad visitor" }, { status: 400 });
    const limits = { perVisitorDay: num(l.perVisitorDay, 80), perMinute: num(l.perMinute, 12), globalDay: num(l.globalDay, 3000) };
    const nowMs = this.now();
    const vKey = `v:${visitor}`;
    const got = await this.storage.get(["day", "g", vKey]);
    let rec = { day: got.get("day"), global: got.get("g") || 0, visitor: got.get(vKey) || null };
    if (rec.day !== utcDay(nowMs)) {
      if (rec.day) await this.storage.deleteAll();
      rec = null;
    }
    const r = takeQuota(rec, { nowMs, limits });
    if (r.ok) await this.storage.put({ day: r.rec.day, g: r.rec.global, [vKey]: r.rec.visitor });
    const { rec: _, ...answer } = r;
    return Response.json(answer);
  }
}
