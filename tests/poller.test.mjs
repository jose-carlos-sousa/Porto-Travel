import { test } from "node:test";
import assert from "node:assert/strict";
import { createPoller } from "../public/js/poller.js";

function fakeTimers() {
  let now = 0, id = 0; const q = new Map();
  return {
    setTimeout: (fn, ms) => { q.set(++id, { at: now + ms, fn }); return id; },
    clearTimeout: (i) => q.delete(i),
    pending: () => q.size,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...q.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        q.delete(next[0]); now = next[1].at; await next[1].fn();
      }
      now = end;
    },
  };
}

test("poller: one timer at a time and backs off while the source is down", async () => {
  const t = fakeTimers();
  let calls = 0;
  const p = createPoller({ load: async () => { calls++; throw new Error("502"); }, interval: 60000, retry: 8000, timers: t });
  await p.start();
  let maxPending = 0;
  for (let s = 0; s < 600; s += 5) { await t.advance(5000); maxPending = Math.max(maxPending, t.pending()); }
  assert.equal(maxPending, 1);
  assert.ok(calls <= 16, `${calls} calls in 10 min`);
  p.stop();
  assert.equal(t.pending(), 0);
});

test("poller: polls every interval when the source works", async () => {
  const t = fakeTimers();
  let calls = 0;
  const p = createPoller({ load: async () => { calls++; }, interval: 60000, retry: 8000, timers: t });
  await p.start();
  await t.advance(180000);
  assert.equal(calls, 4);
});
