// The Ask tab (#/ask): a chat with the travel assistant.
// The agent loop and lookup tools run here, on the app's data; /api/agent only
// relays each model call. Answers are rendered by the safe formatter; the cards
// under an answer are built from the lookups' results, not from the model's text.
import { runAgent, trimHistory } from "./js/agent.js";
import { renderAnswer, unverified } from "./js/richtext.js";
import { cardsFrom } from "./js/cards.js";
import { t as tr, tn } from "./js/i18n.js";

const STORE_KEY = "askChat";
const MAX_TURNS = 20;
const STEP_TEXT = {
  search_places: "Searching places…",
  plan_trip: "Planning the trip…",
  next_departures: "Checking departures…",
  line_info: "Looking up the line…",
  nearby_stops: "Finding stops nearby…",
  find_places: "Looking for places nearby…",
  user_context: "Checking the time and your location…",
};
const SEND_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21 23 12 2 3v7l15 2-15 2z"/></svg>';

const session = {
  get() { try { return JSON.parse(sessionStorage.getItem(STORE_KEY)) || null; } catch { return null; } },
  set(v) { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch { /* storage full or blocked: keep in memory */ } },
};

function fmtWait(sec) {
  const m = Math.ceil(sec / 60);
  if (m < 2) return `${Math.max(1, Math.round(sec))} s`;
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

function errorText(e) {
  switch (e.code) {
    case "rate_limited":
      if (e.scope === "minute") return tr("That's a lot of questions in a row: the assistant's per-minute limit is reached. Try again in {wait}.", { wait: fmtWait(e.retryAfter || 60) });
      if (e.scope === "global") return tr("The assistant has reached its daily limit for everyone and is paused. It resets in {wait}. The rest of the app works as usual.", { wait: fmtWait(e.retryAfter || 3600) });
      return tr("You've reached today's limit for the assistant. It resets in {wait}. The rest of the app works as usual.", { wait: fmtWait(e.retryAfter || 3600) });
    case "assistant_not_configured": return tr("The assistant isn't set up on this server yet. The rest of the app works as usual.");
    case "upstream_timeout": return tr("The assistant took too long to answer. Try again.");
    case "bad_request": return tr("That question couldn't be sent. Try starting a new chat.");
    case "network": return tr("Couldn't reach the server. Check your connection and try again.");
    default: return tr("The assistant couldn't answer right now. Try again in a moment.");
  }
}

/** ctx: { state, tools, places, esc, badge, API } */
export function createAsk(ctx) {
  const { esc } = ctx;
  const saved = session.get();
  let chat = saved && Array.isArray(saved.messages) && Array.isArray(saved.turns) ? saved : { messages: [], turns: [] };
  let running = null;   // { question, step }
  let error = null;     // { code, scope, retryAfter, question }
  let draft = "";
  let remaining = null;
  let runId = 0;
  let current = null;   // AbortController of the running question

  const save = () => session.set(chat);
  const knownLines = () => new Set(ctx.state.routeList.map((r) => r.short));
  const safeLink = (l) => (typeof l === "string" && l.startsWith("#/") ? l : "#/");

  async function callModel(messages, signal) {
    let res;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 60000);
    const stop = () => ac.abort();
    signal?.addEventListener("abort", stop);
    try {
      res = await fetch(`${ctx.API}/api/agent`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages }), signal: ac.signal,
      });
    } catch {
      throw Object.assign(new Error("network"), { code: signal?.aborted ? "aborted" : ac.signal.aborted ? "upstream_timeout" : "network" });
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", stop); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || "error"), { code: data.error || "upstream_error", scope: data.scope, retryAfter: data.retryAfter });
    if (!data.message || data.message.role !== "assistant") throw Object.assign(new Error("bad reply"), { code: "upstream_error" });
    return data;
  }

  const cardHtml = (c) => `
    <li><a class="row" href="${esc(safeLink(c.link))}">
      <span class="grow"><div class="title">${c.lines.map((l) => ctx.badge(l)).join(" ")} ${esc(c.title)}</div>
      <div class="sub">${esc(c.sub)}${c.live ? " · live" : ""}</div></span>
      <span class="chev" aria-hidden="true">›</span>
    </a></li>`;

  // ---------- view ----------
  function suggestions() {
    const home = ctx.places.home();
    return [tr("When's the next bus near me?"), home ? tr("How do I get home?") : tr("How do I get from Trindade to the airport?"),
      tr("Which Metro goes to the airport?"), tr("Nearest pharmacy to me?")];
  }
  function turnHtml(t) {
    const cards = t.cards?.length ? `<ul class="card list ask-cards">${t.cards.map(cardHtml).join("")}</ul>` : "";
    const check = t.unverified?.length
      ? `<p class="ask-check">${tn(t.unverified.length, "Check the details: {list} isn't in the app's data for this answer.", "Check the details: {list} aren't in the app's data for this answer.", { list: t.unverified.map(esc).join(", ") })}</p>` : "";
    const locate = t.needsLocation ? `<button class="btn" data-act="locate">${tr("Use my location")}</button>` : "";
    return `<div class="msg user">${esc(t.question)}</div>
      <div class="msg assistant">${renderAnswer(t.answer)}</div>${check}${cards}${locate}`;
  }
  function logHtml() {
    let html = "";
    if (!chat.turns.length && !running) {
      html += `<div class="ask-intro"><p>${tr("Ask about buses (STCP and Unir), the Metro, stops, trips and places nearby in Porto. Answers come from the app's timetables, live buses, trip planner and OpenStreetMap.")}</p>
        <div class="ask-suggestions">${suggestions().map((q) => `<button class="ask-suggest" data-act="ask-suggest" data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div></div>`;
    }
    html += chat.turns.map(turnHtml).join("");
    if (running) html += `<div class="msg user">${esc(running.question)}</div><div class="ask-step" role="status"><span class="dots"></span>${esc(running.step)}</div>`;
    if (error) {
      const retry = error.code === "assistant_not_configured" || (error.code === "rate_limited" && error.scope !== "minute") ? "" : `<button class="btn" data-act="ask-retry">${tr("Try again")}</button>`;
      html += `<div class="ask-error" role="alert"><p>${esc(errorText(error))}</p>${retry}</div>`;
    }
    return html;
  }
  function footHtml() {
    const left = remaining != null && remaining <= 10 ? ` · ${tn(remaining, "{n} lookup left today", "{n} lookups left today")}` : "";
    return `${tr("AI answers can be wrong: tap the cards to check.")}${left}`;
  }
  function view() {
    return `<section class="ask">
      <div class="ask-head"><h2>${tr("Ask")}</h2>${chat.turns.length ? `<button class="h2link" data-act="ask-new">${tr("New chat")}</button>` : ""}</div>
      <div id="ask-log" class="ask-log" aria-live="polite">${logHtml()}</div>
      <form id="ask-form" class="ask-composer" autocomplete="off">
        <input id="ask-input" type="text" maxlength="1000" enterkeyhint="send" placeholder="${tr("Ask about getting around Porto…")}" aria-label="${tr("Your question")}" value="${esc(draft)}" ${running ? "disabled" : ""}>
        <button id="ask-send" type="submit" aria-label="${tr("Send")}" ${running ? "disabled" : ""}>${SEND_SVG}</button>
      </form>
      <p class="ask-foot">${footHtml()}</p>
    </section>`;
  }

  /** Update the open Ask page in place (keeps the input, focus and typing). */
  function refresh({ scroll = true } = {}) {
    const log = document.getElementById("ask-log");
    if (!log) return;
    log.innerHTML = logHtml();
    const head = document.querySelector(".ask-head");
    if (head) head.innerHTML = `<h2>${tr("Ask")}</h2>${chat.turns.length ? `<button class="h2link" data-act="ask-new">${tr("New chat")}</button>` : ""}`;
    const input = document.getElementById("ask-input"), send = document.getElementById("ask-send");
    if (input) { input.disabled = !!running; if (input.value !== draft) input.value = draft; }
    if (send) send.disabled = !!running;
    const foot = document.querySelector(".ask-foot");
    if (foot) foot.textContent = footHtml();
    if (scroll) mounted();
  }
  function mounted() {
    const view = document.getElementById("view");
    if (view && document.getElementById("ask-log")) view.scrollTop = view.scrollHeight;
  }

  // ---------- asking ----------
  async function ask(question) {
    question = String(question || "").trim().slice(0, 1000);
    if (!question || running) return;
    const id = ++runId;
    const controller = current = new AbortController();
    running = { question, step: tr("Thinking…") };
    error = null;
    draft = "";
    refresh();
    try {
      const r = await runAgent({
        history: chat.messages, question, callModel, tools: ctx.tools, signal: controller.signal,
        onStep: (name) => { if (id !== runId) return; running.step = tr(STEP_TEXT[name] || "Looking it up…"); refresh(); },
      });
      if (id !== runId) return;
      if (r.remainingToday != null) remaining = r.remainingToday;
      chat.messages = trimHistory(r.messages);
      chat.turns = [...chat.turns, {
        question, answer: r.answer, cards: cardsFrom(r.toolResults),
        unverified: unverified(r.answer, r.toolResults, knownLines()),
        needsLocation: r.toolResults.some((t) => t.result?.error === "location_unknown") && !ctx.state.me,
      }].slice(-MAX_TURNS);
      save();
    } catch (e) {
      if (id !== runId || e.code === "aborted") return;
      error = { code: e.code || "upstream_error", scope: e.scope, retryAfter: e.retryAfter, question };
      draft = question; // keep the question so it can be sent again
    } finally {
      if (current === controller) current = null;
      if (id === runId) { running = null; refresh(); }
    }
  }

  function onClick(e) {
    const el = e.target.closest("[data-act]");
    const act = el?.dataset.act;
    if (act === "ask-suggest") { ask(el.dataset.q); return true; }
    if (act === "ask-retry") { const q = error?.question || draft; error = null; ask(q); return true; }
    if (act === "ask-new") {
      current?.abort(); // stop the old question's lookups and model calls (each one costs)
      runId++; running = null; error = null; draft = "";
      chat = { messages: [], turns: [] };
      save();
      refresh();
      document.getElementById("ask-input")?.focus();
      return true;
    }
    return false;
  }
  function onSubmit(e) {
    if (e.target.id !== "ask-form") return false;
    e.preventDefault();
    const input = document.getElementById("ask-input");
    draft = input?.value || "";
    ask(draft);
    return true;
  }
  function onInput(e) {
    if (e.target.id !== "ask-input") return false;
    draft = e.target.value;
    return true;
  }

  return { view, mounted, refresh, onClick, onSubmit, onInput, ask };
}
