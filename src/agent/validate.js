// Checks a chat sent by the browser before it goes to the model, and keeps only
// the fields the model needs. Anything odd is refused: the endpoint must not
// work as a general-purpose LLM proxy or run up the bill.
import { TOOL_NAMES } from "./prompt.js";

export const LIMITS = {
  messages: 40,
  userChars: 1000,
  toolChars: 8000,
  assistantChars: 4000,
  argChars: 2000,
  totalChars: 40000,
  toolRounds: 6, // assistant tool-call turns after the latest question
  answerAfter: 5, // after this many rounds the model must answer with what it has (no more lookups)
};

const fail = (error) => ({ ok: false, error });
const isStr = (s) => typeof s === "string";

export function validateMessages(body) {
  const list = body?.messages;
  if (!Array.isArray(list)) return fail("messages must be a list");
  if (!list.length || list.length > LIMITS.messages) return fail(`1 to ${LIMITS.messages} messages`);

  const out = [];
  let total = 0, pending = new Set(), rounds = 0;
  for (const [i, m] of list.entries()) {
    if (!m || typeof m !== "object") return fail(`message ${i}: not an object`);
    if (m.role === "user") {
      if (pending.size) return fail(`message ${i}: tool calls left unanswered`);
      if (!isStr(m.content) || !m.content.trim()) return fail(`message ${i}: empty question`);
      if (m.content.length > LIMITS.userChars) return fail(`message ${i}: question too long`);
      total += m.content.length;
      rounds = 0;
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      if (!i) return fail("the chat must start with a question");
      if (pending.size) return fail(`message ${i}: tool calls left unanswered`);
      const content = m.content ?? null;
      if (content !== null && !isStr(content)) return fail(`message ${i}: bad content`);
      if (content && content.length > LIMITS.assistantChars) return fail(`message ${i}: answer too long`);
      total += content?.length || 0;
      const msg = { role: "assistant", content };
      if (m.tool_calls != null) {
        if (!Array.isArray(m.tool_calls) || !m.tool_calls.length || m.tool_calls.length > 8) return fail(`message ${i}: bad tool calls`);
        msg.tool_calls = [];
        for (const c of m.tool_calls) {
          const id = c?.id, name = c?.function?.name, args = c?.function?.arguments;
          if (!isStr(id) || !id || id.length > 64 || pending.has(id)) return fail(`message ${i}: bad tool call id`);
          if (!TOOL_NAMES.includes(name)) return fail(`message ${i}: unknown tool`);
          if (!isStr(args) || args.length > LIMITS.argChars) return fail(`message ${i}: bad tool arguments`);
          total += args.length;
          pending.add(id);
          msg.tool_calls.push({ id, type: "function", function: { name, arguments: args } });
        }
        if (++rounds > LIMITS.toolRounds) return fail("too many lookups for one question");
      }
      out.push(msg);
    } else if (m.role === "tool") {
      if (!isStr(m.tool_call_id) || !pending.has(m.tool_call_id)) return fail(`message ${i}: tool result without a call`);
      if (!isStr(m.content) || m.content.length > LIMITS.toolChars) return fail(`message ${i}: bad tool result`);
      pending.delete(m.tool_call_id);
      total += m.content.length;
      out.push({ role: "tool", tool_call_id: m.tool_call_id, content: m.content });
    } else {
      return fail(`message ${i}: role not allowed`);
    }
    if (total > LIMITS.totalChars) return fail("chat too long");
  }
  if (out[0].role !== "user") return fail("the chat must start with a question");
  const last = out.at(-1);
  if (last.role === "assistant") return fail("the chat must end with a question or tool results");
  if (pending.size) return fail("tool calls left unanswered");
  return { ok: true, messages: out, rounds };
}
