// Mobile end-to-end check of the real app. Needs `npm run dev` running.
//   npm run e2e                  (BASE_URL, CHROME, E2E_OUT can override defaults)
// Drives Chrome at phone sizes, checks layout and the trip planner flows,
// and saves screenshots to e2e-out/ for a human to look at.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE_URL || "http://localhost:8787/";
const OUT = process.env.E2E_OUT || "e2e-out";
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const FEUP = { latitude: 41.178, longitude: -8.598 };
mkdirSync(OUT, { recursive: true });

let failures = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.message.split("\n")[0]}`); }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ executablePath: CHROME });
for (const width of [360, 390]) {
  const ctx = await browser.newContext({ viewport: { width, height: 760 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    geolocation: FEUP, permissions: ["geolocation"] });
  // these checks read the English text; Portuguese (the default) has its own check below
  await ctx.addInitScript(() => { if (!localStorage.getItem("lang")) localStorage.setItem("lang", '"en"'); });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = (n) => page.screenshot({ path: `${OUT}/${width}-${n}.png` });
  const go = async (hash) => { await page.goto(BASE + hash, { waitUntil: "domcontentloaded" }); await page.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 }); };
  const noOverflow = async (n) => {
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(ov === 0, `${n}: horizontal overflow ${ov}px`);
  };
  const P = `[${width}px]`;

  for (const [n, hash] of [["nearby", "#/"], ["trip", "#/trip"], ["lines", "#/lines"], ["stop", "#/stop/0BLRB"], ["metro-stop", "#/stop/M5766"], ["train-station", "#/stop/C94_1008"], ["train-line", "#/line/CBraga"], ["map", "#/map"], ["ask", "#/ask"]]) {
    await check(`${P} ${n} screen fits the width`, async () => { await go(hash); await page.waitForTimeout(600); await noOverflow(n); await shot(n); });
  }

  await check(`${P} train station lists timetable departures with train numbers`, async () => {
    await go("#/stop/C94_1008");
    await page.waitForFunction(() => !/Loading timetable/.test(document.querySelector("#view").textContent), null, { timeout: 15000 });
    const txt = await page.textContent("#view");
    assert(/Train station|CP train station/.test(txt), "says it's a train station");
    assert(/train \d+/.test(txt) || /No more departures/.test(txt), "shows train numbers");
  });
  await check(`${P} trip São Bento → Braga uses the train`, async () => {
    await go("#/trip?from=stop:C94_2006&to=stop:C94_29157");
    await page.waitForFunction(() => document.querySelector(".badge.train") || /No trip found/.test(document.body.textContent), null, { timeout: 20000 });
    await shot("trip-train");
    assert(await page.$(".badge.train"), "a train badge in the options");
  });

  await check(`${P} bottom bar shows 5 tabs inside the viewport`, async () => {
    await go("#/");
    const tabs = await page.$$eval(".tabs a", (as) => as.filter((a) => a.offsetParent).map((a) => { const r = a.getBoundingClientRect(); return [a.textContent.trim(), r.left, r.right]; }));
    assert(tabs.length === 5, `expected 5 tabs, got ${tabs.map((t) => t[0])}`);
    assert(tabs.every(([, l, r]) => l >= 0 && r <= innerWidthOf(width)), `tab outside viewport: ${JSON.stringify(tabs)}`);
    assert(tabs.map((t) => t[0]).join(",") === "Nearby,Trip,Ask,Lines,Map", `tab order ${tabs.map((t) => t[0])}`);
  });

  await check(`${P} plan FEUP → Aliados through the UI`, async () => {
    await go("#/trip");
    await page.locator("#trip-to").tap();
    await page.locator("#pick-q").fill("Aliados");
    const metro = page.locator("#pick-results [data-act=choose]", { hasText: "Metro" }).first();
    await metro.waitFor({ timeout: 5000 });
    await metro.tap();
    await page.locator(".suggestion").first().waitFor({ timeout: 8000 });
    assert(await page.locator(".suggestion").count() >= 1, "no suggestions");
    assert((await page.locator("#trip-from").textContent()).includes("My location"), "from is not My location");
    await noOverflow("results");
    await shot("trip-results");
  });

  await check(`${P} open a suggestion, see the steps, show on map`, async () => {
    await page.locator(".suggestion").first().tap();
    await page.locator(".timeline").waitFor({ timeout: 5000 });
    await noOverflow("detail");
    await shot("trip-detail");
    await page.locator("a.mapbtn", { hasText: "Show on map" }).tap();
    await page.waitForTimeout(800);
    const lines = await page.locator("#map path.leaflet-interactive").count();
    assert(lines >= 1, "no trip lines drawn on the map");
    await shot("trip-map");
    await page.goBack();
    await page.locator(".timeline").waitFor({ timeout: 5000 });
  });

  await check(`${P} save destination as Home → chip on Trip and "Go home" on Nearby`, async () => {
    await page.locator("[data-act=save-dest]").tap();
    await page.locator("#save-name").waitFor();
    await page.locator("[data-icon=home]").tap();
    await page.locator("#save-form button[type=submit]").tap();
    await page.locator(".saved-chip", { hasText: "Home" }).waitFor({ timeout: 5000 });
    await go("#/");
    await page.locator("a", { hasText: "Go home" }).waitFor({ timeout: 8000 });
    await shot("nearby-gohome");
  });

  await check(`${P} swap from and to`, async () => {
    await go("#/trip?from=me&to=stop:M5766");
    const before = [await page.locator("#trip-from").textContent(), await page.locator("#trip-to").textContent()];
    await page.locator("#trip-swap").tap();
    await page.waitForTimeout(300);
    const after = [await page.locator("#trip-from").textContent(), await page.locator("#trip-to").textContent()];
    assert(after[0].includes("Aliados") && after[1].includes("My location"), `swap gave ${after} (was ${before})`);
  });

  await check(`${P} arrive by 18:00 gives trips arriving by 18:00`, async () => {
    const d = new Date(); const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    await go(`#/trip?from=ll:41.178,-8.598,FEUP&to=stop:M5766&when=arr:${day}T18:00`);
    await page.locator(".suggestion").first().waitFor({ timeout: 8000 });
    const arrivals = await page.$$eval(".suggestion [data-arrive]", (els) => els.map((e) => +e.dataset.arrive));
    assert(arrivals.length && arrivals.every((a) => a <= 18 * 3600), `arrivals ${arrivals}`);
    assert(await page.locator("#trip-when").inputValue() === "arr", "when selector not on Arrive by");
    await shot("trip-arrive-by");
  });

  if (width === 360) await check(`${P} leave now: suggestions don't reshuffle when live buses refresh`, async () => {
    await go("#/trip?from=ll:41.1844,-8.6963,Matosinhos&to=ll:41.1239,-8.6118,Gaia");
    await page.locator(".suggestion").first().waitFor({ timeout: 10000 });
    const read = () => page.$$eval(".suggestion", (els) => els.map((e) => ({ key: e.dataset.key, depart: +e.dataset.depart })));
    const before = await read();
    await page.waitForTimeout(35000); // two live refreshes (every 15 s)
    const after = await read();
    const nowSec = await page.evaluate(() => (Date.now() - new Date().setHours(0, 0, 0, 0)) / 1000);
    const departed = before[0].depart + 60 < nowSec; // a re-plan is expected once the first option has left
    assert(departed || JSON.stringify(before.map((x) => x.key)) === JSON.stringify(after.map((x) => x.key)),
      `options changed: ${before.map((x) => x.key).join(" / ")} → ${after.map((x) => x.key).join(" / ")}`);
  });

  await check(`${P} far-away destination says no trip found`, async () => {
    await go("#/trip?from=ll:41.178,-8.598,FEUP&to=ll:38.72,-9.14,Lisboa");
    await page.locator(".empty", { hasText: "No trip found" }).waitFor({ timeout: 8000 });
  });

  await check(`${P} same place says you're already there`, async () => {
    await go("#/trip?from=ll:41.178,-8.598,FEUP&to=ll:41.1781,-8.5981,FEUP");
    await page.locator(".empty", { hasText: "already there" }).waitFor({ timeout: 8000 });
  });

  await check(`${P} map sharing layer toggle shows spots`, async () => {
    await go("#/map");
    await page.locator(".sharing-toggle").tap();
    await page.waitForFunction(() => document.querySelectorAll(".sharing-spot").length > 0, null, { timeout: 8000 });
    await shot("map-sharing");
    await page.locator(".sharing-toggle").tap(); // leave it off for the next run
  });

  await check(`${P} stop page offers directions`, async () => {
    await go("#/stop/0BLRB");
    await page.locator("a", { hasText: "Directions to here" }).tap();
    await page.waitForFunction(() => location.hash.startsWith("#/trip") && location.hash.includes("to=stop%3A0BLRB"));
  });

  await check(`${P} GPS far from Porto: trip asks for a start address instead of planning`, async () => {
    // own session: the browser would otherwise reuse the earlier FEUP fix (maximumAge 30 s)
    const c2 = await browser.newContext({ viewport: { width, height: 760 }, isMobile: true, hasTouch: true,
      geolocation: { latitude: 38.72, longitude: -9.14 }, permissions: ["geolocation"] }); // Lisbon (IP-based guess)
    await c2.addInitScript(() => { if (!localStorage.getItem("lang")) localStorage.setItem("lang", '"en"'); });
    const p2 = await c2.newPage();
    p2.on("pageerror", (e) => errors.push(e.message));
    await p2.goto(BASE + "#/trip?from=me&to=stop:M5766", { waitUntil: "domcontentloaded" });
    await p2.locator("a", { hasText: "Enter a start address" }).waitFor({ timeout: 8000 });
    assert(await p2.locator(".suggestion").count() === 0, "planned from a bad fix");
    await p2.screenshot({ path: `${OUT}/${width}-trip-bad-gps.png` });
    await c2.close();
  });

  // ---------- Ask tab, with /api/agent mocked (no API key or model needed) ----------
  let agentMode = "ok";
  const agentBodies = [];
  await page.route("**/api/agent", async (route) => {
    const body = route.request().postDataJSON();
    agentBodies.push(body);
    if (agentMode === "limit") return route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "5400" }, body: JSON.stringify({ error: "rate_limited", scope: "visitor", retryAfter: 5400 }) });
    if (agentMode === "off") return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "assistant_not_configured" }) });
    const last = body.messages.at(-1);
    let message;
    if (last.role === "user") message = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "next_departures", arguments: JSON.stringify({ stop: "0BLRB" }) } }] };
    else {
      await new Promise((r) => setTimeout(r, 700)); // long enough to see the step line
      const data = JSON.parse(last.content);
      message = { role: "assistant", content: `**${data.stop}**: here are the next departures.\n- Check the card below <img src=x onerror="window.__xss=1">\n[Open stop](${data.link})` };
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ message, usage: { remainingToday: 70 } }) });
  });

  await check(`${P} Ask: a question runs a lookup and shows the answer with a stop card`, async () => {
    await go("#/ask");
    await page.locator(".ask-suggest").first().waitFor({ timeout: 5000 });
    await page.locator("#ask-input").fill("When is the next bus at Bolhão?");
    await page.locator("#ask-send").tap();
    await page.locator(".ask-step").waitFor({ timeout: 5000 });
    await page.locator(".msg.assistant").first().waitFor({ timeout: 8000 });
    const answer = await page.locator(".msg.assistant").first().innerText();
    assert(/BOLH/i.test(answer), `answer: ${answer}`);
    assert(await page.locator(".msg.assistant img").count() === 0, "HTML from the model was rendered");
    assert(await page.evaluate(() => window.__xss) === undefined, "script ran");
    assert(await page.locator('.ask-cards a[href^="#/stop/"]').count() >= 1, "no stop card");
    assert(await page.locator('.msg.assistant a[href="#/stop/0BLRB"]').count() === 1, "in-app link missing");
    const sent = agentBodies.at(-1).messages;
    assert(sent.at(-1).role === "tool" && sent.at(-1).tool_call_id === "c1", "tool result not sent back");
    assert(!sent.some((m) => m.role === "system"), "client sent a system message");
    await noOverflow("ask-answer");
    await shot("ask-answer");
  });

  await check(`${P} Ask: the chat survives a reload, New chat clears it`, async () => {
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator(".msg.assistant").first().waitFor({ timeout: 8000 });
    await page.locator("[data-act=ask-new]").tap();
    await page.locator(".ask-suggest").first().waitFor({ timeout: 5000 });
    assert(await page.locator(".msg").count() === 0, "messages left after New chat");
  });

  await check(`${P} home: one box to type in; a stop name shows the stop right away`, async () => {
    await go("#/");
    assert(!(await page.locator("#q").isVisible()), "header search shown on home");
    await page.locator("#home-ask-input").fill("bolh");
    await page.locator('#home-matches a[href^="#/stop/"]').first().waitFor({ timeout: 3000 });
    await page.locator("#home-ask-input").fill("");
    await go("#/lines");
    assert(await page.locator("#q").isVisible(), "header search hidden on Lines");
    const unir = page.locator('.linecell[href^="#/line/U"]');
    assert(await unir.count() > 50, "no Unir lines on Lines");
    await unir.first().tap();
    await page.locator('a.row[href^="#/stop/U%3A"]').first().waitFor({ timeout: 3000 });
    assert(await page.locator('a.row[href^="#/stop/U%3A"]').count() > 20, "Unir line page lists only nearby stops");
  });

  await check(`${P} home: typing in the Ask box opens the chat and asks`, async () => {
    await go("#/");
    await page.locator("#home-ask-input").fill("When is the next bus at Bolhão?");
    await page.locator("#home-ask button[type=submit]").tap();
    await page.locator(".msg.assistant").first().waitFor({ timeout: 8000 });
    assert((await page.evaluate(() => location.hash)) === "#/ask", "not on the Ask tab");
    assert(/Bolhão/.test(await page.locator(".msg.user").first().innerText()), "question not sent");
    await page.locator("[data-act=ask-new]").tap();
  });

  await check(`${P} Ask: daily limit shows when it resets`, async () => {
    agentMode = "limit";
    await page.locator("#ask-input").fill("Metro to the airport?");
    await page.locator("#ask-send").tap();
    const err = page.locator(".ask-error");
    await err.waitFor({ timeout: 5000 });
    const text = await err.innerText();
    assert(/limit/i.test(text) && /1 h 30 min/.test(text), `error text: ${text}`);
    assert(await page.locator("#ask-input").inputValue() === "Metro to the airport?", "question lost after an error");
    await shot("ask-limit");
  });

  await check(`${P} Ask: says when the assistant isn't set up`, async () => {
    agentMode = "off";
    await page.locator("#ask-send").tap();
    await page.locator(".ask-error", { hasText: "isn't set up" }).waitFor({ timeout: 5000 });
    agentMode = "ok";
  });

  await check(`${P} Ask: the live refresh doesn't wipe a half-typed question`, async () => {
    await page.locator("#ask-input").fill("half typed");
    await page.locator("#ask-input").blur();
    await page.waitForTimeout(16000); // one live bus refresh
    assert(await page.locator("#ask-input").inputValue() === "half typed", "draft wiped");
  });

  await check(`${P} no page errors`, async () => assert(!errors.length, errors.join(" | ")));
  await ctx.close();
}

await check("[pt] Portuguese by default; PT | EN switches and is remembered", async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true, geolocation: FEUP, permissions: ["geolocation"] });
  const p = await c.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  await p.goto(BASE + "#/", { waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  assert(await p.locator('.tabs [data-tab="near"]').innerText() === "Perto", "tab not in Portuguese");
  assert(await p.locator("html").getAttribute("lang") === "pt", "html lang not pt");
  assert(/Usar a minha localização|Perto de si|A partir perto de si/.test(await p.locator("#view").innerText()), "page not in Portuguese");
  await p.locator("#lang").click();
  assert(await p.locator('.tabs [data-tab="near"]').innerText() === "Nearby", "didn't switch to English");
  await p.reload({ waitUntil: "domcontentloaded" });
  await p.waitForFunction(() => !document.querySelector(".skeleton"), null, { timeout: 15000 });
  assert(await p.locator('.tabs [data-tab="near"]').innerText() === "Nearby", "English not remembered");
  await p.goto(BASE + "#/trip");
  await p.locator("#lang").click();
  await p.waitForTimeout(300);
  assert(/Para onde\?/.test(await p.locator("#view").innerText()), "trip screen not in Portuguese");
  assert(!errs.length, errs.join(" | "));
  await c.close();
});
await browser.close();
function innerWidthOf(w) { return w; }
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
