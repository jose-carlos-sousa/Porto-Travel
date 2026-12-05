// Model text → safe HTML, and the cheap check that names/times in an answer come from the lookups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderAnswer, unverified } from "../public/js/richtext.js";

test("escapes HTML", () => {
  const out = renderAnswer('<img src=x onerror=alert(1)> & "q"');
  assert.ok(!out.includes("<img"), out);
  assert.ok(out.includes("&lt;img"), out);
});

test("bold", () => assert.equal(renderAnswer("Take **Metro D** now"), "Take <b>Metro D</b> now"));

test("bullet lines become a list", () => {
  assert.equal(renderAnswer("Steps:\n- Walk to IPO\n- Take **D**\nDone"), "Steps:<ul><li>Walk to IPO</li><li>Take <b>D</b></li></ul>Done");
});

test("line breaks", () => assert.equal(renderAnswer("a\nb\n\nc"), "a<br>b<br><br>c"));

test("in-app links only", () => {
  assert.equal(renderAnswer("[Open trip](#/trip?from=me&to=stop%3AM5766)"), '<a href="#/trip?from=me&amp;to=stop%3AM5766">Open trip</a>');
  for (const bad of ["[x](javascript:alert(1))", "[x](https://evil.example)", "[x](//evil.example)", "[x](data:text/html,hi)"]) {
    const out = renderAnswer(bad);
    assert.ok(!out.includes("<a"), `${bad} → ${out}`);
    assert.ok(out.includes("x"), out);
  }
});

test("a link can't break out of its attribute", () => {
  const out = renderAnswer('[x](#/a" onclick="alert(1))');
  assert.ok(!/<a [^>]*onclick/.test(out), out);
  const out2 = renderAnswer("[x](#/a'onmouseover='y)");
  assert.ok(!/<a [^>]*onmouseover/.test(out2), out2);
});

test("bold markers inside a link text and stray asterisks are harmless", () => {
  assert.equal(renderAnswer("2 * 3 = 6"), "2 * 3 = 6");
  assert.equal(renderAnswer("[**Go**](#/trip)"), '<a href="#/trip"><b>Go</b></a>');
});

test("unverified: times and lines not in the lookups are reported", () => {
  const results = [{ name: "plan_trip", result: { options: [{ depart: "07:50", arrive: "08:02", legs: [{ line: "D" }, { line: "204" }] }] } }];
  const lines = new Set(["D", "204", "500", "ZM"]);
  assert.deepEqual(unverified("Take **D** at 07:50, then 204, arriving 08:02.", results, lines), []);
  assert.deepEqual(unverified("Take the 500 at 07:55.", results, lines), ["500", "07:55"]);
});

test("unverified: no lookups means nothing to check against, so nothing is flagged", () => {
  assert.deepEqual(unverified("Andante tickets work on both.", [], new Set(["D"])), []);
});

test("unverified: the current time from user_context counts as known", () => {
  const results = [{ name: "user_context", result: { time: "07:44" } }];
  assert.deepEqual(unverified("It's 07:44 now.", results, new Set()), []);
});

test("unverified: line names are matched as whole words, case-sensitively for letters", () => {
  const results = [{ name: "line_info", result: { line: "500" } }];
  const lines = new Set(["500", "A", "D", "ZM"]);
  assert.deepEqual(unverified("A bus: the 500. Not line D though.", results, lines), ["D"]);
});

test("unverified: train lines named like places count when the word is in the lookups", () => {
  const lines = new Set(["204", "Norte", "Braga"]);
  const results = [{ name: "line_info", result: { stops: ["Zona Industrial Norte", "Amial"] } }];
  assert.deepEqual(unverified("It stops at Zona Industrial Norte and Amial.", results, lines), []);
  assert.deepEqual(unverified("Take the Braga line.", results, lines), ["Braga"]);
});
