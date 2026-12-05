// The assistant's answer text → safe HTML. Everything is escaped; then only
// **bold**, "- " bullet lines, line breaks and links to in-app pages (#/…) are allowed.
// Plus a cheap check that the times and line names in an answer come from that
// question's lookups (no extra model calls).

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bold = (html) => html.replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>");
const SAFE_HREF = /^#\/[\w\-.~%!$&=+,/?:@]*$/;
const LINK = /\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)/g;

function inline(raw) {
  let out = "", last = 0;
  for (const m of raw.matchAll(LINK)) {
    out += bold(esc(raw.slice(last, m.index)));
    const text = bold(esc(m[1]));
    out += SAFE_HREF.test(m[2]) ? `<a href="${esc(m[2])}">${text}</a>` : text;
    last = m.index + m[0].length;
  }
  return out + bold(esc(raw.slice(last)));
}

export function renderAnswer(text) {
  const blocks = []; // { text } | { list: [] }
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    const item = /^\s*(?:[-•*])\s+(.*)$/.exec(line);
    if (item) {
      if (!blocks.at(-1)?.list) blocks.push({ list: [] });
      blocks.at(-1).list.push(inline(item[1]));
    } else blocks.push({ text: inline(line) });
  }
  let html = "";
  blocks.forEach((b, i) => {
    if (b.list) html += `<ul>${b.list.map((li) => `<li>${li}</li>`).join("")}</ul>`;
    else html += (i && !blocks[i - 1].list ? "<br>" : "") + b.text;
  });
  return html;
}

// ---------- fact check ----------
const TIME = /\b(\d{1,2}):(\d{2})\b/g;
const UNIT_AFTER = /^\s*(?:m|km|min|mins|minutes?|minutos?|metros?|s|h|€|%)\b/i;
const pad = (n) => String(n).padStart(2, "0");

function strings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/**
 * Times (HH:MM) and line names in `text` that none of this question's tool results contain.
 * toolResults: [{ name, args, result }]; knownLines: Set of every line's short name.
 * Returns them in the order they appear, once each. No lookups → nothing to check → [].
 */
export function unverified(text, toolResults, knownLines) {
  if (!toolResults?.length) return [];
  const all = strings(toolResults.map((r) => r.result));
  const times = new Set(all.flatMap((s) => [...s.matchAll(TIME)].map((m) => `${pad(+m[1])}:${m[2]}`)));
  const values = new Set(all);
  // train lines are named like places ("Braga", "Norte"): those count when the word is anywhere in the results
  const words = new Set(all.flatMap((s) => s.match(/[A-Za-z0-9]+/g) || []));
  const placeLike = (w) => /^[A-Z][a-z]{3,}$/.test(w);
  const found = []; // [pos, token, known]
  for (const m of text.matchAll(TIME)) {
    if (+m[1] > 23 || +m[2] > 59) continue;
    const t = `${pad(+m[1])}:${m[2]}`;
    found.push([m.index, t, times.has(t)]);
  }
  for (const m of text.matchAll(/[A-Za-z0-9]+/g)) {
    const w = m[0];
    if (w.length < 2 || !knownLines.has(w)) continue;
    const before = text[m.index - 1], after = text.slice(m.index + w.length);
    if (before === ":" || after[0] === ":" || UNIT_AFTER.test(after)) continue;
    found.push([m.index, w, values.has(w) || (placeLike(w) && words.has(w))]);
  }
  // one-letter lines (Metro A–F) only when clearly meant as a line: "Metro D", "line D", "**D**"
  for (const m of text.matchAll(/\b(?:metro|line|lines|linha|linhas)\s+([A-Z])\b|\*\*([A-Z])\*\*/gi)) {
    const w = m[1] || m[2];
    if (!/^[A-Z]$/.test(w) || !knownLines.has(w)) continue;
    found.push([m.index, w, values.has(w)]);
  }
  const seen = new Set();
  return found.sort((a, b) => a[0] - b[0]).filter(([, w, ok]) => !ok && !seen.has(w) && seen.add(w)).map(([, w]) => w);
}
