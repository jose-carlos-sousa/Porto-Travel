// Every English text the app passes to t()/tn() has a Portuguese translation,
// and the switch itself works.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PT, t, tn, setLang, getLang, detectLang } from "../public/js/i18n.js";

const FILES = ["public/app.js", "public/trip.js", "public/ask.js", "public/js/cards.js"];
const keysIn = (src) => {
  const out = new Set();
  // t("…"), tr("…"), t(cond ? "…" : "…"), tn(n, "…", "…")
  for (const m of src.matchAll(/\b(?:t|tr|tn)\(([^;]*?)\)/g)) {
    for (const s of m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)) out.add(s[1].replace(/\\"/g, '"'));
  }
  return out;
};

test("every text shown through t()/tn() has a Portuguese version", () => {
  const html = readFileSync("public/index.html", "utf8");
  const missing = [];
  for (const f of FILES) for (const k of keysIn(readFileSync(f, "utf8"))) if (/[A-Za-z]{2}/.test(k) && !(k in PT) && !/^(me|now|dep|arr|trip-\w+|stop|bus|metro|unir|train|home|work|star|picked on map)$/.test(k)) missing.push(`${f}: ${k}`);
  for (const m of html.matchAll(/data-t="([^"]+)"/g)) if (!(m[1] in PT)) missing.push(`index.html: ${m[1]}`);
  assert.deepEqual(missing, []);
});

test("t / tn / setLang", () => {
  setLang("en", { save: false });
  assert.equal(t("Nearby"), "Nearby");
  assert.equal(tn(1, "{n} stop away", "{n} stops away"), "1 stop away");
  setLang("pt", { save: false });
  assert.equal(getLang(), "pt");
  assert.equal(t("Nearby"), "Perto");
  assert.equal(t("{n} min walk", { n: 4 }), "4 min a pé");
  assert.equal(tn(3, "{n} stop away", "{n} stops away"), "a 3 paragens");
  assert.equal(t("Not translated {x}", { x: 1 }), "Not translated 1");
  setLang("en", { save: false });
});

test("Portuguese is the default; a saved choice wins", () => {
  assert.equal(detectLang(null), "pt");
  assert.equal(detectLang("en"), "en");
  assert.equal(detectLang("pt"), "pt");
  assert.equal(detectLang("xx"), "pt");
});

test("translations keep the same {placeholders}", () => {
  const bad = Object.entries(PT).filter(([en, pt]) => {
    const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    return ph(en) !== ph(pt);
  }).map(([en]) => en);
  assert.deepEqual(bad, []);
});
