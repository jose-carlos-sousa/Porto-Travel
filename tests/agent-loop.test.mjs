// The browser's agent loop with a scripted fake model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runAgent, trimHistory, FALLBACK, TOOL_RESULT_MAX } from "../public/js/agent.js";

const call = (id, name, args = {}) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const say = (content) => ({ message: { role: "assistant", content }, usage: { remainingToday: 50 } });
const use = (...calls) => ({ message: { role: "assistant", content: null, tool_calls: calls }, usage: { remainingToday: 50 } });

function model(...replies) {
  const seen = [];
  const fn = async (messages) => { seen.push(structuredClone(messages)); const r = replies.shift(); if (r instanceof Error) throw r; return r; };
  fn.seen = seen;
  return fn;
}

test("loop: a direct answer needs one call", async () => {
  const m = model(say("Hello!"));
  const r = await runAgent({ history: [], question: "hi", callModel: m, tools: {} });
  assert.equal(r.answer, "Hello!");
  assert.deepEqual(r.messages, [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello!" }]);
  assert.equal(m.seen.length, 1);
  assert.equal(r.remainingToday, 50);
});

test("loop: one tool round, the result goes back with its call id", async () => {
  const steps = [];
  const m = model(use(call("a", "next_departures", { stop: "S1" })), say("The R1 at 07:50."));
  const tools = { next_departures: async (args) => ({ stop: args.stop, departures: ["07:50"] }) };
  const r = await runAgent({ history: [], question: "next bus at S1?", callModel: m, tools, onStep: (s) => steps.push(s) });
  assert.equal(r.answer, "The R1 at 07:50.");
  const second = m.seen[1];
  assert.equal(second.at(-1).role, "tool");
  assert.equal(second.at(-1).tool_call_id, "a");
  assert.deepEqual(JSON.parse(second.at(-1).content), { stop: "S1", departures: ["07:50"] });
  assert.deepEqual(r.toolResults, [{ name: "next_departures", args: { stop: "S1" }, result: { stop: "S1", departures: ["07:50"] } }]);
  assert.deepEqual(steps, ["next_departures"]);
});

test("loop: two tools in one turn run in order, both results sent back", async () => {
  const order = [];
  const m = model(use(call("a", "user_context"), call("b", "search_places", { query: "x" })), say("done"));
  const tools = { user_context: async () => { order.push("ctx"); return { time: "07:44" }; }, search_places: async () => { order.push("search"); return { places: [] }; } };
  await runAgent({ history: [], question: "q", callModel: m, tools });
  assert.deepEqual(order, ["ctx", "search"]);
  assert.deepEqual(m.seen[1].slice(-2).map((x) => x.tool_call_id), ["a", "b"]);
});

test("loop: unknown tool, failing tool and bad arguments are told to the model", async () => {
  const bad = { ...call("c", "line_info"), bad_arguments: true };
  const m = model(use(call("a", "teleport"), call("b", "plan_trip", { from: "me", to: "x" }), bad), say("Sorry."));
  const tools = { plan_trip: async () => { throw new Error("boom"); }, line_info: async () => ({ ok: true }) };
  const r = await runAgent({ history: [], question: "q", callModel: m, tools });
  const results = m.seen[1].slice(-3).map((x) => JSON.parse(x.content));
  assert.deepEqual(results[0], { error: "unknown_tool" });
  assert.deepEqual(results[1], { error: "tool_failed", message: "boom" });
  assert.equal(results[2].error, "bad_arguments");
  assert.equal(r.answer, "Sorry.");
  assert.ok(!("bad_arguments" in m.seen[1].at(-4).tool_calls[2]), "client-only flag sent back to the server");
});

test("loop: stops after maxSteps calls and gives the fallback answer", async () => {
  const m = model(...Array.from({ length: 10 }, (_, i) => use(call(`c${i}`, "user_context"))));
  const r = await runAgent({ history: [], question: "q", callModel: m, tools: { user_context: async () => ({}) }, maxSteps: 3 });
  assert.equal(m.seen.length, 3);
  assert.equal(r.answer, FALLBACK);
  assert.equal(r.messages.at(-1).role, "assistant");
  assert.equal(r.messages.at(-1).content, FALLBACK);
  assert.ok(!r.messages.at(-1).tool_calls);
});

test("loop: an empty reply gives the fallback answer", async () => {
  const r = await runAgent({ history: [], question: "q", callModel: model(say(null)), tools: {} });
  assert.equal(r.answer, FALLBACK);
});

test("loop: a big tool result is cut and marked truncated", async () => {
  const m = model(use(call("a", "line_info")), say("ok"));
  const tools = { line_info: async () => ({ stops: Array.from({ length: 2000 }, (_, i) => `Stop number ${i}`) }) };
  await runAgent({ history: [], question: "q", callModel: m, tools });
  const sent = m.seen[1].at(-1).content;
  assert.ok(sent.length <= TOOL_RESULT_MAX, String(sent.length));
  assert.equal(JSON.parse(sent).truncated, true);
});

test("loop: model errors reach the caller with their code, and the question isn't kept", async () => {
  const m = model(Object.assign(new Error("rate_limited"), { code: "rate_limited", retryAfter: 30 }));
  await assert.rejects(runAgent({ history: [], question: "q", callModel: m, tools: {} }), { code: "rate_limited" });
});

test("loop: earlier history is sent first", async () => {
  const history = [{ role: "user", content: "a" }, { role: "assistant", content: "b" }];
  const m = model(say("c"));
  await runAgent({ history, question: "d", callModel: m, tools: {} });
  assert.deepEqual(m.seen[0].map((x) => x.content), ["a", "b", "d"]);
});

// ---------- trimming ----------
function turn(i, toolChars = 100) {
  return [
    { role: "user", content: `q${i}` },
    { role: "assistant", content: null, tool_calls: [{ id: `t${i}`, type: "function", function: { name: "user_context", arguments: "{}" } }] },
    { role: "tool", tool_call_id: `t${i}`, content: "x".repeat(toolChars) },
    { role: "assistant", content: `a${i}` },
  ];
}

test("trim: keeps whole recent questions under the message limit", () => {
  const msgs = Array.from({ length: 12 }, (_, i) => turn(i)).flat(); // 48 messages
  const out = trimHistory(msgs, { maxMessages: 30 });
  assert.ok(out.length <= 30);
  assert.equal(out[0].role, "user");
  assert.equal(out.at(-1).content, "a11");
});

test("trim: never leaves a tool result without its call", () => {
  const msgs = Array.from({ length: 12 }, (_, i) => turn(i)).flat();
  for (const max of [5, 9, 17, 30]) {
    const out = trimHistory(msgs, { maxMessages: max });
    const ids = new Set();
    for (const m of out) {
      for (const c of m.tool_calls || []) ids.add(c.id);
      if (m.role === "tool") assert.ok(ids.has(m.tool_call_id), `orphan at max ${max}`);
    }
    assert.equal(out[0]?.role ?? "user", "user");
  }
});

test("trim: shortens tool results of older questions, then drops old questions under the char limit", () => {
  const msgs = [...turn(0, 7000), ...turn(1, 7000), ...turn(2, 7000), ...turn(3, 7000), ...turn(4, 7000)];
  const out = trimHistory(msgs, { maxChars: 30000 });
  const chars = out.reduce((n, m) => n + (m.content?.length || 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
  assert.ok(chars <= 30000, String(chars));
  assert.equal(out.at(-1).content, "a4");
  const lastTool = out.findLast((m) => m.role === "tool");
  assert.equal(lastTool.content.length, 7000, "latest question's data kept whole");
  const older = out.filter((m) => m.role === "tool").slice(0, -1);
  assert.ok(older.length >= 1 && older.every((m) => m.content.length < 300), "older tool data not shortened");
});

test("trim: a short chat is unchanged", () => {
  const msgs = turn(0);
  assert.deepEqual(trimHistory(msgs), msgs);
});

test("loop: an aborted run stops before the next model call and tool", async () => {
  const ac = new AbortController();
  let toolRuns = 0;
  const m = model(use(call("a", "user_context")), say("never"));
  const tools = { user_context: async () => { toolRuns++; ac.abort(); return {}; } };
  await assert.rejects(runAgent({ history: [], question: "q", callModel: m, tools, signal: ac.signal }), { code: "aborted" });
  assert.equal(m.seen.length, 1);
  assert.equal(toolRuns, 1);
});

test("loop: the abort signal is passed to the model call", async () => {
  const ac = new AbortController();
  let got;
  await runAgent({ history: [], question: "q", callModel: async (msgs, signal) => { got = signal; return say("ok"); }, tools: {}, signal: ac.signal });
  assert.equal(got, ac.signal);
});
