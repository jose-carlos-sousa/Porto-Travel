// Live vehicle markers for the map: a pill in the line's colour with a bus/train
// glyph and the line number when zoomed in, a dot when zoomed out (so buses on
// the coastal road don't look like they're in the sea), and an arrow showing
// which way the vehicle is heading. Pure: returns HTML for an L.divIcon.

export const PILL_ZOOM = 14;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const safeColor = (c, d) => (/^#[0-9a-f]{3,8}$/i.test(String(c || "")) ? c : d);

const GLYPH = {
  bus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4 1.5h8A2.5 2.5 0 0 1 14.5 4v8a1 1 0 0 1-1 1H13v1.2a.8.8 0 0 1-1.6 0V13H4.6v1.2a.8.8 0 0 1-1.6 0V13h-.5a1 1 0 0 1-1-1V4A2.5 2.5 0 0 1 4 1.5Zm-.5 3V8h9V4.5Zm1 5.6a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm7 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/></svg>',
  train: '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M5 1h6a3 3 0 0 1 3 3v6.5a2.5 2.5 0 0 1-2 2.45l1.3 1.7a.6.6 0 0 1-1 .7L10.6 13H5.4l-1.7 2.35a.6.6 0 0 1-1-.7L4 12.95A2.5 2.5 0 0 1 2 10.5V4a3 3 0 0 1 3-3Zm-1 3.5V7h8V4.5ZM5 9.2a1 1 0 1 0 0 2 1 1 0 0 0 0-2Zm6 0a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"/></svg>',
};

/**
 * -> { html, size: [w, h], anchor: [x, y] } (anchor = centre = the vehicle's position)
 */
export function vehicleIcon({ label, color, text = "#fff", bearing = null, glyph = "bus", zoom, stale = false, selected = false }) {
  const bg = safeColor(color, "#334155"), fg = safeColor(text, "#fff");
  const cls = `veh veh-${glyph === "train" ? "train" : "bus"}${stale ? " stale" : ""}${selected ? " sel" : ""}`;
  const arrow = (w, h) => (Number.isFinite(bearing) ? `<span class="veh-arrow" style="--b:${Math.round(bearing)}deg;--r:${arrowRadius(w, h, bearing)}px;--c:${bg}"></span>` : "");
  if (zoom < PILL_ZOOM) {
    const s = selected ? 18 : 14;
    return { html: `<div class="${cls}" style="width:${s}px;height:${s}px">${arrow(s, s)}<span class="veh-dot" style="background:${bg}"></span></div>`, size: [s, s], anchor: [s / 2, s / 2] };
  }
  const lab = String(label ?? "");
  const w = 30 + Math.max(1, lab.length) * 8, h = 24;
  return {
    html: `<div class="${cls}" style="width:${w}px;height:${h}px">${arrow(w, h)}<span class="veh-pill" style="background:${bg};color:${fg}">${GLYPH[glyph === "train" ? "train" : "bus"]}<span class="veh-num">${esc(lab)}</span></span></div>`,
    size: [w, h], anchor: [w / 2, h / 2],
  };
}

/** Distance from the centre of a w×h box to its edge towards `deg` (compass), plus a 3 px gap. */
export function arrowRadius(w, h, deg) {
  const a = (deg * Math.PI) / 180, sx = Math.abs(Math.sin(a)), cy = Math.abs(Math.cos(a));
  const r = Math.min(sx > 1e-9 ? w / 2 / sx : Infinity, cy > 1e-9 ? h / 2 / cy : Infinity);
  return Math.round(r) + 3;
}

/** `to` moved by whole turns so the rotation from `from` takes the short way. */
export function shortestAngle(from, to) {
  let d = (((to - from) % 360) + 540) % 360 - 180;
  if (d === -180) d = 180;
  return from + d;
}

const rad = (d) => (d * Math.PI) / 180;

/** Compass bearing from a to b in degrees, or null when the move is under 15 m. */
export function bearingBetween(a, b) {
  if (!a || !b) return null;
  const k = Math.cos(rad((a.lat + b.lat) / 2));
  const dx = (b.lon - a.lon) * 111320 * k, dy = (b.lat - a.lat) * 110540;
  if (Math.hypot(dx, dy) < 15) return null;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

export const lerpLatLng = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
