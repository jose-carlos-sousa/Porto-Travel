// The assistant's agent loop, run in the browser: ask the model, run the lookup
// tools it asks for (on the app's own data), send the results back, repeat.
// Pure: the model call and the tools are passed in.

export const FALLBACK = "I couldn't finish looking that up — try asking more specifically.";
export const TOOL_RESULT_MAX = 7900;  // the server takes up to 8,000 chars per tool result
const MAX_CALLS_PER_TURN = 4;         // keeps one question well under the server's message limit
const SHORT = JSON.stringify({ shortened: true, note: "Older lookup, left out to save space. Look it up again if needed." });

/** JSON text of a tool result, cut to fit. Lists are shortened first so the JSON stays valid. */
export function toolText(result) {
  let text = JSON.stringify(result ?? null);
  if (text.length <= TOOL_RESULT_MAX) return text;
  let r = structuredClone(result);
  for (let pass = 0; pass < 12 && text.length > TOOL_RESULT_MAX; pass++) {
    r = shrink(r);
    text = JSON.stringify({ ...(typeof r === "object" && !Array.isArray(r) ? r : { result: r }), truncated: true });
  }
  if (text.length > TOOL_RESULT_MAX) text = JSON.stringify({ truncated: true, note: "Result too large; ask something narrower." });
  return text;
}
function shrink(v) {
  if (Array.isArray(v)) return v.slice(0, Math.max(1, Math.floor(v.length / 2))).map(shrink);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shrink(x)]));
  if (typeof v === "string" && v.length > 200) return v.slice(0, 200) + "…";
  return v;
}

const sizeOf = (m) => (m.content?.length || 0) + (m.tool_calls || []).reduce((n, c) => n + c.function.arguments.length, 0);
const total = (msgs) => msgs.reduce((n, m) => n + sizeOf(m), 0);

/** Split into questions: each starts with a user message. */
function questions(msgs) {
  const out = [];
  for (const m of msgs) {
    if (m.role === "user" || !out.length) out.push([]);
    out.at(-1).push(m);
  }
  return out;
}

/**
 * Keep a chat inside the server's limits: shorten tool data of older questions,
 * drop the oldest whole questions, and as a last resort shorten the latest question's
 * oldest tool data. Never separates a tool result from its call.
 */
export function trimHistory(messages, { maxMessages = 30, maxChars = 30000 } = {}) {
  if (messages.length <= maxMessages && total(messages) <= maxChars) return messages;
  let qs = questions(messages);
  const fits = () => qs.flat().length <= maxMessages && total(qs.flat()) <= maxChars;
  // 1. older questions keep their answers but not the raw data behind them
  qs = qs.map((q, i) => (i < qs.length - 1 ? q.map((m) => (m.role === "tool" ? { ...m, content: SHORT } : m)) : q));
  // 2. drop the oldest questions
  while (qs.length > 1 && !fits()) qs.shift();
  // 3. the latest question alone is too big: shorten its oldest tool results
  if (!fits()) {
    const last = qs.at(-1).slice();
    for (let i = 0; i < last.length && total(last) > maxChars; i++) if (last[i].role === "tool") last[i] = { ...last[i], content: SHORT };
    qs[qs.length - 1] = last;
  }
  return qs.flat();
}

const parseArgs = (s) => { try { const v = JSON.parse(s || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; } };

/**
 * callModel(messages, signal) -> Promise<{ message, usage }>, throws errors with .code.
 * signal: an AbortSignal; once aborted, no more model calls or tools run (throws code "aborted").
 * tools: { name: async (args) => result }.
 * -> { messages (history + this question), answer, toolResults: [{name, args, result}], remainingToday }
 */
const aborted = () => Object.assign(new Error("aborted"), { code: "aborted" });

export async function runAgent({ history = [], question, callModel, tools, onStep = () => {}, maxSteps = 6, signal }) {
  const msgs = [...history, { role: "user", content: question }];
  const toolResults = [];
  let remainingToday;
  for (let step = 0; step < maxSteps; step++) {
    if (signal?.aborted) throw aborted();
    const { message, usage } = await callModel(trimHistory(msgs), signal);
    if (signal?.aborted) throw aborted();
    if (usage?.remainingToday != null) remainingToday = usage.remainingToday;
    const calls = (message.tool_calls || []).slice(0, MAX_CALLS_PER_TURN);
    if (!calls.length) {
      const answer = message.content?.trim() ? message.content.trim() : FALLBACK;
      msgs.push({ role: "assistant", content: answer });
      return { messages: msgs, answer, toolResults, remainingToday };
    }
    if (step === maxSteps - 1) break; // no call left to answer with the results
    msgs.push({ role: "assistant", content: message.content || null, tool_calls: calls.map(({ id, type, function: f }) => ({ id, type, function: f })) });
    for (const c of calls) {
      const name = c.function.name;
      const args = parseArgs(c.function.arguments);
      let result;
      if (!tools[name]) result = { error: "unknown_tool" };
      else if (c.bad_arguments || !args) result = { error: "bad_arguments", hint: "Arguments must be a JSON object matching the tool's schema." };
      else {
        if (signal?.aborted) throw aborted();
        onStep(name, args);
        try { result = await tools[name](args); } catch (e) { result = { error: "tool_failed", message: String(e?.message || e).slice(0, 200) }; }
        toolResults.push({ name, args, result });
      }
      msgs.push({ role: "tool", tool_call_id: c.id, content: toolText(result) });
    }
  }
  msgs.push({ role: "assistant", content: FALLBACK });
  return { messages: msgs, answer: FALLBACK, toolResults, remainingToday };
}
