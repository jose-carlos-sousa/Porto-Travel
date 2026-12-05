// POST /api/agent: one model call for the browser's agent loop.
// Order: method → origin → key → body checks → quota → OpenCode.
// Responses never echo upstream errors; logs never include chat text or locations.
import { validateMessages, LIMITS } from "./validate.js";
import { callOpenCode } from "./opencode.js";
import { PROMPT_VERSION } from "./prompt.js";

const MAX_BODY = 60000; // bytes; the validator's 40,000-char limit plus JSON overhead

function allowedOrigins(env) {
  return String(env.AGENT_ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** IPv4 as is; IPv6 cut to its /64 (one home or phone network). */
export function ipPrefix(ip) {
  ip = String(ip || "").trim().toLowerCase();
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = ip.includes("::") ? (tail ? tail.split(":") : []) : [];
  const groups = ip.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "") || "0").join(":");
}

async function visitorId(ip, day) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ipPrefix(ip)}|${day}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const intVar = (v, d) => (Number.isFinite(+v) && String(v).trim() !== "" && +v >= 0 ? Math.floor(+v) : d);

function log(fields) {
  console.log(JSON.stringify({ evt: "agent", prompt: PROMPT_VERSION, ...fields }));
}

export async function handleAgent(request, env, opts = {}) {
  const started = Date.now();
  const self = new URL(request.url).origin;
  const origin = request.headers.get("Origin");
  const extra = origin && origin !== self && allowedOrigins(env).includes(origin) ? origin : null;
  const cors = extra ? { "Access-Control-Allow-Origin": extra, Vary: "Origin" } : {};
  const reply = (data, status = 200, headers = {}) => {
    if (status !== 200) log({ status, ms: Date.now() - started, error: data.error });
    return new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors, ...headers },
    });
  };

  if (request.method === "OPTIONS") {
    if (!extra) return new Response(null, { status: 403 });
    return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
  }
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  if (!origin || (origin !== self && !extra)) return reply({ error: "forbidden" }, 403);
  if (!(request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json")) return reply({ error: "unsupported_media_type" }, 415);
  const plan = String(env.OPENCODE_PLAN || "zen").trim().toLowerCase();
  if (!env.OPENCODE_API_KEY || !["zen", "go"].includes(plan)) return reply({ error: "assistant_not_configured" }, 503);

  if (+(request.headers.get("Content-Length") || 0) > MAX_BODY) return reply({ error: "bad_request" }, 400);
  const text = await request.text();
  if (text.length > MAX_BODY) return reply({ error: "bad_request" }, 400);
  let body;
  try { body = JSON.parse(text); } catch { return reply({ error: "bad_request" }, 400); }
  const v = validateMessages(body);
  if (!v.ok) return reply({ error: "bad_request", detail: v.error }, 400);

  let quota, visitor;
  try {
    visitor = await visitorId(request.headers.get("CF-Connecting-IP"), new Date().toISOString().slice(0, 10));
    const limits = {
      perVisitorDay: intVar(env.AGENT_DAILY_PER_VISITOR, 400),
      perMinute: intVar(env.AGENT_PER_MINUTE, 12),
      globalDay: intVar(env.AGENT_DAILY_GLOBAL, 6000),
    };
    const stub = env.AGENT_QUOTA.get(env.AGENT_QUOTA.idFromName("global"));
    const r = await stub.fetch("https://quota/take", { method: "POST", body: JSON.stringify({ visitor, limits }) });
    quota = await r.json();
    if (typeof quota?.ok !== "boolean") throw new Error("bad quota answer");
  } catch {
    return reply({ error: "assistant_unavailable" }, 503);
  }
  if (!quota.ok) {
    const retryAfter = Math.max(1, quota.retryAfter | 0);
    return reply({ error: "rate_limited", scope: quota.scope, retryAfter }, 429, { "Retry-After": String(retryAfter) });
  }

  try {
    const { message, usage } = await callOpenCode({
      messages: v.messages, key: env.OPENCODE_API_KEY, plan, session: visitor, fetchFn: opts.fetchFn, timeoutMs: opts.timeoutMs, now: new Date(),
      final: v.rounds >= LIMITS.answerAfter,
    });
    log({
      status: 200, ms: Date.now() - started, inTokens: usage.prompt_tokens, outTokens: usage.completion_tokens,
      tools: (message.tool_calls || []).map((c) => c.function.name),
    });
    return reply({ message, usage: { remainingToday: quota.remainingToday } });
  } catch (e) {
    const code = e.code === "upstream_timeout" ? "upstream_timeout" : "upstream_error";
    if (e.detail) log({ upstream: String(e.detail).slice(0, 40) });
    return reply({ error: code }, code === "upstream_timeout" ? 504 : 502);
  }
}
