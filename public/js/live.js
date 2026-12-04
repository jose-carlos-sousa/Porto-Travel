// Live correction of a planned trip: if a tracked bus serves the first bus ride,
// use its live arrival at the boarding stop instead of the timetable.
// Pure (no DOM). Times are seconds since midnight of the planned day.

const MATCH_WINDOW = 600;   // a live bus within ±10 min of the scheduled time is "this" bus
const SAME_STOP_CHANGE = 60;
const WALK_CHANGE = 120;

/**
 * liveFn(routeId, dir, stopId) -> [{ eta: seconds from now, busId }]
 * Returns { option, status }: status is "live", "scheduled", "missed" (can't reach
 * the stop in time) or "broken" (the delay makes a later change impossible).
 */
export function applyLive(option, liveFn, now) {
  const legs = option.legs.map((l) => ({ ...l }));
  const i = legs.findIndex((l) => l.type === "ride");
  const scheduled = { option: { ...option, legs }, status: "scheduled" };
  if (i < 0 || legs[i].mode !== "bus") return scheduled;
  const r = legs[i];

  let match = null;
  for (const c of liveFn(r.route, r.dir, r.board) || []) {
    const t = now + c.eta;
    if (Math.abs(t - r.start) <= MATCH_WINDOW && (!match || Math.abs(t - r.start) < Math.abs(match.t - r.start))) match = { t, busId: c.busId };
  }
  if (!match) return scheduled;

  const delay = match.t - r.start;
  const before = i > 0 ? legs[i - 1] : null; // walk to the stop
  const walkTime = before ? before.end - before.start : 0;
  if (match.t < now + walkTime) return { option: { ...option, legs }, status: "missed" };

  legs[i] = { ...r, start: r.start + delay, end: r.end + delay, live: true, busId: match.busId, delay };
  if (before) Object.assign(before, { start: legs[i].start - walkTime, end: legs[i].start });

  // the rest of the trip: next ride must still be catchable
  const next = legs.slice(i + 1).find((l) => l.type === "ride");
  if (next) {
    const between = legs.slice(i + 1, legs.indexOf(next));
    const walkS = between.reduce((s, l) => s + (l.end - l.start), 0);
    const ready = legs[i].end + (between.length ? WALK_CHANGE + walkS : SAME_STOP_CHANGE);
    if (ready > next.start) return { option: { ...option, legs }, status: "broken" };
    for (const w of between) {
      const d = w.end - w.start;
      w.start = legs[i].end; w.end = w.start + d;
    }
  } else {
    for (const w of legs.slice(i + 1)) { w.start += delay; w.end += delay; }
  }
  return {
    option: { ...option, legs, depart: legs[0].start, arrive: legs.at(-1).end, live: true },
    status: "live",
  };
}
