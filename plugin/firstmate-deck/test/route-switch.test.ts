/// <reference lib="dom" />
// The To: First mate | Crew switch in Lavish's comment pop-up, in a real browser. The pop-up is a stand-in with the DOM shape
// Lavish 0.1.100 draws (an open shadow root `.lavish-annotation-root` holding `.lavish-annotation-card`); the real one is
// exercised in the isolated demo. Needs Chrome for Testing in ~/.cache/ms-playwright; one browser at a time.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { ROUTE_JS } from "../server/route-switch.ts";
import { parseRoutePrefix } from "../server/direct.ts";

function chromeForTesting(): string | undefined {
  const dir = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(dir)) return undefined;
  const builds = readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  return builds.map((d) => join(dir, d, "chrome-linux64", "chrome")).find((p) => existsSync(p));
}
let browser: Browser;
before(async () => {
  const xdg = join(tmpdir(), "deck-route-xdg");
  mkdirSync(xdg, { recursive: true });
  browser = await chromium.launch({ executablePath: chromeForTesting(), env: { ...process.env, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME ?? xdg } as Record<string, string> });
});
after(async () => { await browser?.close(); });

const PAGE = `<!doctype html><html><body>
<article class="task" id="t-live" data-crew="ok"><p id="live-p">live crew card</p></article>
<article class="task" id="t-gone" data-crew-off="crew gone"><p id="gone-p">gone crew card</p></article>
<article class="task" id="t-q" data-crew="ok"><p id="card-p" data-pop>plain card text</p>
<div class="askbox raw" id="a-q-c-1"><p id="cq" data-pop>crew canvas question</p></div>
<div class="askbox" id="a-q-a1"><p id="ra" data-pop>registry ask</p></div></article>
<article class="task" id="t-qgone" data-crew-off="crew gone"><div class="askbox raw"><p id="cq-gone" data-pop>question, crew gone</p></div></article>
<p id="elsewhere">not on a card</p>
<script>${ROUTE_JS}
window.__queued=[];fdRouteSwitch(document);
document.addEventListener("click",function(e){var t=e.target.closest&&e.target.closest("[data-pop]");if(t)window.annotate(t)});
// Lavish's pop-up, as drawn by showAnnotationCard: queue = read the box, close
window.annotate=function(el,restore){var host=document.querySelector(".lavish-annotation-root");
  if(!host){host=document.createElement("div");host.className="lavish-annotation-root";document.documentElement.appendChild(host);host.attachShadow({mode:"open"})}
  var sh=host.shadowRoot;[].slice.call(sh.querySelectorAll(".lavish-annotation-card")).forEach(function(c){c.remove()});
  [].slice.call(document.querySelectorAll("[style*=lavish-annotate-outline]")).forEach(function(o){o.style.outline=""});
  el.style.outline="var(--lavish-annotate-outline,2px solid #f4c95d)";
  var card=document.createElement("div");card.className="lavish-annotation-card";
  card.innerHTML='<div class="lavish-heading">Annotate &lt;p&gt;</div><textarea placeholder="Tell the agent what to change..."></textarea><div class="lavish-attachments" data-attachments hidden></div><div class="lavish-hint">Enter to queue</div><div class="lavish-row"><button class="lavish-cancel" type="button">Cancel</button><button class="lavish-send" type="button">Queue</button></div>';
  sh.appendChild(card);var ta=card.querySelector("textarea");if(restore)ta.value=restore;
  function queue(){var t=ta.value.trim();if(t){window.__queued.push(t);card.remove()}}
  card.querySelector(".lavish-send").onclick=queue;
  ta.addEventListener("keydown",function(e){if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();queue()}})};
</script></body></html>`;

async function open(): Promise<Page> {
  const dir = mkdtempSync(join(tmpdir(), "deck-route-"));
  writeFileSync(join(dir, "p.html"), PAGE);
  const page = await browser.newPage();
  page.on("pageerror", (e) => { throw e; });
  await page.goto("file://" + join(dir, "p.html"));
  return page;
}
const pop = (page: Page, sel = "textarea") => page.locator(`.lavish-annotation-card ${sel}`);
const annotate = (page: Page, id: string, restore?: string) => page.evaluate(([i, r]) => (window as any).annotate(document.getElementById(i), r), [id, restore ?? ""] as const);
const queued = (page: Page) => page.evaluate(() => (window as any).__queued as string[]);

test("a card with a live crew: default first mate, the switch flips the words around the box, the sent text carries the stamp", async () => {
  const page = await open();
  await annotate(page, "live-p");
  assert.equal(await pop(page, '.fd-to button[aria-pressed="true"]').textContent(), "First mate");
  assert.match(await pop(page).getAttribute("placeholder") ?? "", /Tell the first mate/);
  assert.match(await pop(page, ".lavish-send").textContent() ?? "", /Queue → first mate/);
  await pop(page, '.fd-to button[data-to="crew"]').click();
  assert.match(await pop(page).getAttribute("placeholder") ?? "", /Tell the crew/);
  assert.match(await pop(page, ".lavish-send").textContent() ?? "", /Queue → crew/);
  await pop(page).fill("rerun the iPad e2e");
  await pop(page, ".lavish-send").click();
  assert.deepEqual(await queued(page), ["→ crew: rerun the iPad e2e"]);
  // the server takes the stamp off again
  assert.deepEqual(parseRoutePrefix((await queued(page))[0]), { to: "crew", text: "rerun the iPad e2e" });
  await page.close();
});

test("typing @crew flips the switch live; the switch can go back without touching the words; the stamp replaces the typed @", async () => {
  const page = await open();
  await annotate(page, "live-p");
  await pop(page).pressSequentially("@crew ping");
  assert.equal(await pop(page, '.fd-to button[aria-pressed="true"]').textContent(), "Crew");
  await pop(page, '.fd-to button[data-to="fm"]').click();
  assert.equal(await pop(page).inputValue(), "@crew ping");  // the box keeps the words until Queue
  await pop(page).press("Enter");
  assert.deepEqual(await queued(page), ["→ first mate: ping"]);
  await page.close();
});

test("a crew that cannot take it: Crew greyed with the reason, a typed @crew does not flip it, the stamp says first mate", async () => {
  const page = await open();
  await annotate(page, "gone-p");
  const crew = pop(page, '.fd-to button[data-to="crew"]');
  assert.equal(await crew.isDisabled(), true);
  assert.equal(await crew.getAttribute("title"), "crew gone");
  assert.match(await pop(page, ".fd-to-note").textContent() ?? "", /crew gone.*first mate/);
  await pop(page).pressSequentially("@crew hello");
  assert.equal(await pop(page, '.fd-to button[aria-pressed="true"]').textContent(), "First mate");
  await pop(page).press("Enter");
  assert.deepEqual(await queued(page), ["→ first mate: hello"]);
  await page.close();
});

test("not on a card: no switch, a quiet first-mate line, the text goes as typed", async () => {
  const page = await open();
  await annotate(page, "elsewhere");
  assert.equal(await pop(page, ".fd-to button").count(), 0);
  assert.equal(await pop(page, ".fd-to-note").textContent(), "→ first mate");
  await pop(page).fill("fix this");
  await pop(page, ".lavish-send").click();
  assert.deepEqual(await queued(page), ["fix this"]);
  await page.close();
});

test("editing a queued note: its stamp is taken off the box and sets the switch, then put back on send", async () => {
  const page = await open();
  await annotate(page, "live-p", "→ crew: earlier words");
  assert.equal(await pop(page).inputValue(), "earlier words");
  assert.equal(await pop(page, '.fd-to button[aria-pressed="true"]').textContent(), "Crew");
  await pop(page, ".lavish-send").click();
  assert.deepEqual(await queued(page), ["→ crew: earlier words"]);
  await page.close();
});

test("an empty box is not stamped into a comment", async () => {
  const page = await open();
  await annotate(page, "live-p");
  await pop(page, ".lavish-send").click();
  assert.deepEqual(await queued(page), []);
  assert.equal(await pop(page).inputValue(), "");
  await page.close();
});

const side = (page: Page) => pop(page, '.fd-to button[aria-pressed="true"]').textContent();

test("the pop-up opens on Crew for a crew canvas question and on First mate for a registry ask and a plain card", async () => {
  const page = await open();
  await page.click("#cq");
  assert.equal(await side(page), "Crew");
  await page.click("#ra");
  assert.equal(await side(page), "First mate");
  await page.click("#card-p");
  assert.equal(await side(page), "First mate");
  await page.close();
});

test("Shift on the opening click flips the default; a plain click does not", async () => {
  const page = await open();
  await page.click("#cq", { modifiers: ["Shift"] });
  assert.equal(await side(page), "First mate");
  await page.click("#ra", { modifiers: ["Shift"] });
  assert.equal(await side(page), "Crew");
  await page.click("#card-p", { modifiers: ["Shift"] });
  assert.equal(await side(page), "Crew");
  await page.click("#cq");
  assert.equal(await side(page), "Crew");
  await page.close();
});

test("with the pop-up open, Shift (key or mouse) changes nothing; the switch and @fm still do", async () => {
  const page = await open();
  await page.click("#cq");
  await page.keyboard.down("Shift");
  await page.mouse.move(5, 5);
  await page.mouse.move(40, 40);
  assert.equal(await side(page), "Crew");
  await page.keyboard.up("Shift");
  await pop(page, '.fd-to button[data-to="fm"]').click({ modifiers: ["Shift"] });
  assert.equal(await side(page), "First mate");
  await pop(page, '.fd-to button[data-to="crew"]').click();
  assert.equal(await side(page), "Crew");
  await pop(page).pressSequentially("@fm ok");
  assert.equal(await side(page), "First mate");
  await page.close();
});

test("crew gone: a Shift-click on a canvas question still opens on First mate with Crew greyed", async () => {
  const page = await open();
  await page.click("#cq-gone", { modifiers: ["Shift"] });
  assert.equal(await side(page), "First mate");
  assert.equal(await pop(page, '.fd-to button[data-to="crew"]').isDisabled(), true);
  await page.close();
});
