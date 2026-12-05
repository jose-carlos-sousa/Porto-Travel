// One chat completion from OpenCode Zen (OpenAI-compatible), with the server's
// own system prompt and tools. The reply is cleaned before it reaches the browser.
import { MODEL, ENDPOINTS, USER_AGENT, TOOLS, TOOL_NAMES, systemPrompt } from "./prompt.js";
import { LIMITS } from "./validate.js";

const err = (code, detail) => Object.assign(new Error(code), { code, detail });

function cleanMessage(m) {
  // the reply goes back to us in the next request: keep it inside what validate.js accepts
  const content = typeof m?.content === "string" && m.content.trim() ? m.content.slice(0, LIMITS.assistantChars) : null;
  const msg = { role: "assistant", content };
  const calls = [];
  const used = new Set();
  for (const [i, c] of (Array.isArray(m?.tool_calls) ? m.tool_calls : []).entries()) {
    const name = c?.function?.name;
    if (!TOOL_NAMES.includes(name)) continue;
    let args = c.function.arguments;
    let parsed = null;
    try { parsed = typeof args === "string" ? JSON.parse(args || "{}") : args; } catch { /* flagged below */ }
    const good = parsed && typeof parsed === "object" && !Array.isArray(parsed) && JSON.stringify(parsed).length <= LIMITS.argChars;
    const id = typeof c.id === "string" && c.id && c.id.length <= 64 && !used.has(c.id) ? c.id : `call_${i}_${Math.random().toString(36).slice(2, 10)}`;
    used.add(id);
    const call = { id, type: "function", function: { name, arguments: good ? JSON.stringify(parsed) : "{}" } };
    if (!good) call.bad_arguments = true;
    calls.push(call);
  }
  if (calls.length) msg.tool_calls = calls.slice(0, 8);
  return msg;
}

/**
 * -> { message: {role, content, tool_calls?}, usage: {prompt_tokens, completion_tokens} }
 * Throws an Error with .code "upstream_error" | "upstream_timeout".
 */
export async function callOpenCode({ messages, key, fetchFn = fetch, timeoutMs = 25000, now = new Date(), plan = "zen", session, final = false }) {
  const url = ENDPOINTS[plan];
  if (!url) throw err("upstream_error", `unknown plan ${plan}`);
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT };
  if (plan === "go" && session) headers["x-opencode-session"] = session; // Go requires a stable session id
  const body = JSON.stringify({
    model: MODEL,
    messages: [{ role: "system", content: systemPrompt(now) },
      ...messages,
      // out of lookups for this question: answer from what was found, saying what's missing
      ...(final ? [{ role: "system", content: "No more lookups for this question. Answer now from the results above; if something is missing, say what and suggest the next step." }] : [])],
    tools: TOOLS,
    tool_choice: final ? "none" : "auto",
    temperature: 0.2,
    max_tokens: 900,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers,
        body,
        signal: ac.signal,
      });
      if (res.ok) {
        const data = await res.json();
        const choice = data?.choices?.[0];
        if (!choice?.message) throw err("upstream_error", "no choices");
        const u = data.usage || {};
        const message = cleanMessage(choice.message);
        if (final) delete message.tool_calls;
        if (final && !message.content) throw err("upstream_error", "no answer");
        return { message, usage: { prompt_tokens: u.prompt_tokens ?? 0, completion_tokens: u.completion_tokens ?? 0 } };
      }
    } catch (e) {
      if (ac.signal.aborted) throw err("upstream_timeout");
      if (e.code) throw e;
      if (attempt) throw err("upstream_error", "network");
      continue; // network error: one more try
    } finally {
      clearTimeout(timer);
    }
    if (res.status < 500 || attempt) throw err("upstream_error", `status ${res.status}`);
  }
  throw err("upstream_error", "retries");
}
