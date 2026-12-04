// Cards under an assistant answer, built from the lookups' results (not the
// model's text), so people can tap through to the real data. Pure.
import { t, tn } from "./i18n.js";

/**
 * next_departures result -> "804 → Hosp. S. João 16:08, 16:25 · 804 → S. Pedro da Cova 16:11"
 * Every time says which way the bus goes: a stop name can cover both sides of a street.
 */
export function departureSummary(r, maxGroups = 3, perGroup = 2) {
  const groups = new Map();
  const add = (line, head, text) => {
    const key = `${line}|${head || ""}`;
    if (!groups.has(key)) {
      if (groups.size >= maxGroups) return;
      groups.set(key, { line, head, times: [] });
    }
    const g = groups.get(key);
    if (g.times.length < perGroup && !g.times.includes(text)) g.times.push(text);
  };
  for (const d of r.live || []) add(d.line, d.headsign, t("{n} min (live)", { n: d.inMinutes }));
  for (const d of r.scheduled || []) add(d.line, d.headsign, d.time);
  return [...groups.values()].map((g) => `${g.line}${g.head ? ` → ${g.head}` : ""} ${g.times.join(", ")}`).join(" · ");
}

// the lookups say "My location" in English; show it in the app's language
const placeName = (n) => (n === "My location" ? t("My location") : n);

const fmtM = (m) => (m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`);

/** toolResults: [{ name, args, result }] -> up to 5 cards { kind, link, title, sub, lines, live? } */
export function cardsFrom(toolResults) {
  const cards = [];
  for (const { name, result: r } of toolResults || []) {
    if (!r || r.error) continue;
    if (name === "plan_trip") {
      for (const o of (r.options || []).slice(0, 3)) {
        cards.push({ kind: "trip", link: o.link, title: `${placeName(r.from)} → ${placeName(r.to)}`, sub: `${o.label ? `${t(o.label)} · ` : ""}${o.depart}–${o.arrive} · ${o.minutes} min`,
          lines: o.legs.filter((l) => l.type === "ride").map((l) => l.line), live: !!o.firstRideLive });
      }
    } else if (name === "next_departures") {
      const sub = departureSummary(r);
      cards.push({ kind: "stop", link: r.link, title: r.stop, sub: sub || (r.terminus ? t("Last stop: no departures from here") : t("No departures listed")), lines: [] });
    } else if (name === "line_info") {
      const sub = r.mode === "unir" ? `Unir · ${tn(r.stopCount, "{n} stop", "{n} stops")} · ${t("timetable only")}` : r.directions?.map((d) => d.headsign).join(" ⇄ ") || "";
      cards.push({ kind: "line", link: r.link, title: r.name, sub, lines: [r.line] });
    } else if (name === "nearby_stops") {
      for (const s of (r.stops || []).slice(0, 3)) cards.push({ kind: "stop", link: s.link, title: s.name, sub: `${s.meters} m · ${t("{n} min walk", { n: s.walkMinutes })}${s.kind === "unir_stop" ? " · Unir" : ""}`, lines: s.lines.slice(0, 5) });
    } else if (name === "find_places") {
      for (const p of (r.results || []).slice(0, 3)) {
        cards.push({ kind: "place", link: p.link, title: p.name, sub: [p.address, `${fmtM(p.meters)} · ${t("{n} min walk", { n: p.walkMinutes })}`].filter(Boolean).join(" · "), lines: [] });
      }
    }
  }
  const seen = new Set();
  return cards.filter((c) => c.link && !seen.has(c.link) && seen.add(c.link)).slice(0, 5);
}
