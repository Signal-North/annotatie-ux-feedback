// The widget end to end: open it, choose a part, comment, send with the capture, see the pin, open the
// thread, reply. Runs at 390×844 and 1280×800 (playwright.config.ts).
import { expect, test, type Page } from "@playwright/test";

const API = "http://127.0.0.1:4311";

// The widget's shadow root is closed; Playwright can only see into open ones. For the tests only, the
// page's attachShadow is told to make it open (in every tab of the context). The product code is unchanged.
test.beforeEach(async ({ context, request }) => {
  await request.post(`${API}/__test/reset`);
  await context.addInitScript(() => {
    const orig = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      return orig.call(this, { ...init, mode: "open" });
    };
  });
});

async function openWidget(page: Page) {
  await page.goto("/");
  const report = page.getByRole("button", { name: /^Report, / });
  await expect(report).toBeVisible();
  return report;
}

async function state(request: import("@playwright/test").APIRequestContext) {
  return (await request.get(`${API}/__test/state`)).json() as Promise<{ items: Array<{ id: string; number: number; status: string; reporter: { id: string; name: string }; capture: { confirmed: boolean; files: Record<string, { size: number }>; context: { method: string; masked?: { fields: number; elements: number } }; part?: { selector: string; label: string; outerHTML?: string } } }>; objects: string[]; users: Record<string, { toldAt: string; introAt: string | null }> }>;
}

test("report a part with its capture, see the pin, open the thread and reply", async ({ page, request }) => {
  const report = await openWidget(page);
  await expect(report).toHaveAttribute("aria-label", "Report, no reports on this page");

  // Report mode on.
  await report.click();
  await expect(report).toHaveAttribute("aria-pressed", "true");
  const modeBar = page.getByRole("region", { name: "Report mode" });
  await expect(modeBar).toBeVisible();

  // The capture layer: pressing a page control chooses it and does not run the page's own handler.
  const clicksBefore = await page.evaluate(() => (window as unknown as { fixtureClicks: number }).fixtureClicks);
  await page.locator("#export").click();
  expect(await page.evaluate(() => (window as unknown as { fixtureClicks: number }).fixtureClicks)).toBe(clicksBefore);

  const panel = page.getByRole("dialog", { name: "New report" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("About: button “Export this list”")).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Sent with your report" })).toBeVisible();
  await expect(panel.getByText(/^A screenshot and a copy of this page, [\d.]+ (KB|MB)$/)).toBeVisible({ timeout: 30_000 });
  await expect(panel.getByText(/Password fields and the fields this site marks as private are left blank\./)).toBeVisible();

  // "See what will be sent": the screenshot, then the sandboxed page copy.
  await panel.getByRole("button", { name: "See what will be sent" }).click();
  const viewer = page.getByRole("dialog", { name: "What will be sent" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("img", { name: /^Screenshot of Officials register/ })).toBeVisible();
  await viewer.getByRole("tab", { name: "Page copy" }).click();
  const frame = viewer.locator("iframe.copyframe");
  await expect(frame).toHaveAttribute("sandbox", "");
  await expect(viewer.getByText(/Copy of the page’s HTML/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await expect(panel).toBeVisible();

  // Send with an empty comment: the error summary.
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByRole("group", { name: "There is a problem" })).toBeVisible();
  await expect(page).toHaveTitle(/^Error: /);

  await panel.getByLabel("Comment").fill("Export this list opened nothing the first time I pressed it.");
  await panel.getByRole("radio", { name: "Question" }).check();
  await panel.getByRole("button", { name: "Send report" }).click();
  const sent = panel.getByText(/^Report \d+ sent$/);
  await expect(sent).toBeVisible();
  await expect(page).not.toHaveTitle(/^Error: /);
  const number = Number((await sent.textContent())!.match(/\d+/)![0]);

  // The files reached the fake S3 and were confirmed with their sizes and hashes.
  await expect.poll(async () => (await state(request)).items[0]?.capture.confirmed, { timeout: 15_000 }).toBe(true);
  const s = await state(request);
  const item = s.items[0]!;
  expect(Object.keys(item.capture.files).sort()).toEqual(["closeup", "html", "page", "pageMarked"]);
  expect(item.capture.context.method).toBe("dom");
  expect(item.capture.context.masked).toEqual({ fields: 1, elements: 1 });
  expect(item.capture.part?.label).toBe("button “Export this list”");
  expect(item.capture.part?.selector).toBe("#export");

  // Nothing masked is in the page copy; the part is marked; no script survives.
  const html = await (await request.get(`${API}/__test/html/${item.id}`)).text();
  expect(html).not.toContain("hunter2-fixture");
  expect(html).not.toContain("GB00 FIXT 1234 5678");
  expect(html).toContain("ellis@example.test");
  expect(html).toMatch(/<button[^>]*id="export"[^>]*data-annotatie-target|data-annotatie-target[^>]*id="export"/);
  expect(html).not.toMatch(/<script/i);
  expect(html).not.toMatch(/onsubmit=/i);
  expect(html).not.toContain('data-rw="annotatie"');

  // Primary buttons keep their own colours whatever the host page sets (the element reset never wins).
  const close = panel.getByRole("button", { name: "Close" }).last();
  await expect(close).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(close).toHaveCSS("font-weight", "500");
  // Close: report mode stays on, the new pin is on the page.
  await close.click();
  await expect(panel).toBeHidden();
  await expect(modeBar).toBeVisible();
  const pin = page.getByRole("button", { name: `Report ${number}, Open, Question, about button “Export this list”` });
  await expect(pin).toBeVisible();

  // Leave report mode; the page works again.
  await modeBar.getByRole("button", { name: "Done" }).click();
  await expect(modeBar).toBeHidden();
  await expect(report).toHaveAttribute("aria-label", "Report, 1 report on this page not yet resolved");

  // A reply from the team arrives; the thread shows it as Answered.
  await request.post(`${API}/__test/team-reply`, { data: { itemId: item.id, body: "Thank you. The first press was lost while the list loaded; fixed now." } });
  await pin.click();
  const thread = page.getByRole("dialog", { name: `Report ${number}` });
  await expect(thread).toBeVisible();
  await expect(thread.getByText("Answered: a reply is waiting for you.")).toBeVisible();
  await expect(thread.getByText("Export this list opened nothing the first time I pressed it.")).toBeVisible();
  await expect(thread.getByText(/The first press was lost/)).toBeVisible();
  await expect(thread.getByRole("heading", { name: "Sent with this report" })).toBeVisible();
  await expect(thread.getByText("Question · Officials register – Fixture · sent by Ellis Varnholt")).toBeVisible();

  // The thread's viewer loads the stored capture.
  await thread.getByRole("button", { name: "View", exact: true }).click();
  const stored = page.getByRole("dialog", { name: `Sent with Report ${number}` });
  await expect(stored.getByRole("img", { name: /^Screenshot of/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stored).toBeHidden();

  // Reply: empty first, then for real; the reporter's reply opens the report again.
  await thread.getByRole("button", { name: "Send reply" }).click();
  await expect(thread.getByRole("group", { name: "There is a problem" })).toBeVisible();
  await thread.getByLabel("Your reply").fill("It works now, thank you.");
  await thread.getByRole("button", { name: "Send reply" }).click();
  await expect(thread.getByText("Reply sent")).toBeVisible();
  await expect(thread.getByText(`Report ${number} is open again until it is answered.`)).toBeVisible();
  await expect(thread.locator(".msg .body").last()).toHaveText("It works now, thank you.");
  await page.keyboard.press("Escape");
  await expect(thread).toBeHidden();
});

test("the Reports panel, a whole-page report, failures kept, and pins across single-page navigation", async ({ page, request }) => {
  const report = await openWidget(page);
  await report.click();
  const modeBar = page.getByRole("region", { name: "Report mode" });

  // Empty list first.
  await modeBar.getByRole("button", { name: /^Reports/ }).click();
  const list = page.getByRole("dialog", { name: "Reports" });
  await expect(list.getByText("No reports on this page yet")).toBeVisible();
  await list.getByRole("button", { name: "Comment on the whole page" }).click();

  const panel = page.getByRole("dialog", { name: "New report" });
  await expect(panel.getByText("About: the whole page")).toBeVisible();
  await panel.getByLabel("Comment").fill("The page title runs under the menu at this width.");

  // The server fails once: the comment is kept, with the failure in words.
  await request.post(`${API}/__test/fail`, { data: { route: "POST items", status: 500 } });
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByRole("alert")).toContainText("Your report was not sent");
  await expect(panel.getByRole("alert")).toContainText(/send reference RPT-[A-Z0-9]{4} to the system team/);
  await expect(panel.getByLabel("Comment")).toHaveValue("The page title runs under the menu at this width.");
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByText(/^Report \d+ sent$/)).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).last().click();

  // The list now has it, as a report on the whole page, and My reports counts it.
  await modeBar.getByRole("button", { name: /^Reports/ }).click();
  await expect(list.getByText(/^1 report on Officials register – Fixture: 1 not yet resolved, 0 resolved\. As at /)).toBeVisible();
  await expect(list.getByRole("button", { name: /Report 1/ })).toContainText("Bug · on the whole page · Ellis Varnholt");
  await list.getByRole("tab", { name: /My reports/ }).click();
  await expect(list.getByText(/^1 report you sent, on 1 page\./)).toBeVisible();
  await list.getByRole("button", { name: "Close" }).click();

  // A part report on the register, then a single-page navigation away and back.
  await page.locator("#views").click();
  await panel.getByLabel("Comment").fill("Saved views opened an empty menu.");
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByText(/^Report \d+ sent$/)).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).last().click();
  await modeBar.getByRole("button", { name: "Done" }).click();
  const pin = page.getByRole("button", { name: /about button “Saved views”/ });
  await expect(pin).toBeVisible();

  await page.getByRole("link", { name: "Settings (single-page link)" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(pin).toHaveCount(0);
  await expect(report).toHaveAttribute("aria-label", "Report, no reports on this page");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Officials register" })).toBeVisible();
  // The browser restores the scroll position (the link was low on the page): the pin follows its part,
  // hidden while the part is scrolled away, shown again once it is back in view.
  await page.locator("#views").scrollIntoViewIfNeeded();
  await expect(page.getByRole("button", { name: /about button “Saved views”/ })).toBeVisible();
  await expect(report).toHaveAttribute("aria-label", "Report, 2 reports on this page not yet resolved");
});

test("a site in privacy mode: the form says no picture goes, and none does", async ({ page, request }) => {
  await page.route("**/api/w/me", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const me = await res.json();
    await route.fulfill({ response: res, json: { ...me, site: { ...me.site, privacyMode: true } } });
  });
  const report = await openWidget(page);
  await report.click();
  await page.locator("#export").click();
  const panel = page.getByRole("dialog", { name: "New report" });
  await expect(panel.getByText("This site sends no pictures or page copies. The words in the part you chose are not sent either.")).toBeVisible();
  await expect(panel.getByText("Your comment, the page’s address and title, the screen size and which part you chose")).toBeVisible();
  await expect(panel.getByRole("button", { name: /See what will be sent|screenshot|real screen capture/ })).toHaveCount(0);
  await expect(panel.locator(".thumb")).toHaveCount(0);
  const block = (await panel.locator(".cap").boundingBox())!;
  expect((await panel.locator(".cap .cap-t").boundingBox())!.width).toBeGreaterThan(block.width * 0.8);

  await panel.getByLabel("Comment").fill("Nothing happens when I press it.");
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByText(/^Report \d+ sent$/)).toBeVisible();
  const [item] = (await state(request)).items;
  expect(item!.capture.files).toEqual({});
  expect(item!.capture.context.method).toBe("none");
  expect(JSON.stringify(item)).not.toContain("Export this list");
  // Its pin is on the part all the same.
  await panel.getByRole("button", { name: "Close" }).last().click();
  await expect(page.getByRole("button", { name: /about button$/ })).toBeVisible();
});

test("without a token from the host, nothing is drawn", async ({ page, context }) => {
  await context.route("**/annotatie/token", (route) => route.fulfill({ status: 403, body: '{"error":"forbidden"}' }));
  await page.goto("/");
  await page.waitForTimeout(1000);
  await expect(page.locator('[data-rw="annotatie"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Report/ })).toHaveCount(0);
});

test("the Send report button stays inside the window when the screenshot arrives", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1280", "on a phone the card is a bottom sheet");
  const report = await openWidget(page);
  await report.click();
  await page.locator("#export").click();
  const panel = page.getByRole("dialog", { name: "New report" });
  await expect(panel.getByText(/^A screenshot and a copy of this page, [\d.]+ (KB|MB)$/)).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator(".thumb img")).toBeVisible();
  const send = (await panel.getByRole("button", { name: "Send report" }).boundingBox())!;
  expect(send.y).toBeGreaterThanOrEqual(0);
  expect(send.y + send.height).toBeLessThanOrEqual(800);
  expect(send.x).toBeGreaterThanOrEqual(0);
  expect(send.x + send.width).toBeLessThanOrEqual(1280);
});

test("the Send report button stays inside the window when the chosen part has moved far below it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1280", "on a phone the card is a bottom sheet");
  const report = await openWidget(page);
  await report.click();
  // Chosen and moved in one go, so the screenshot always arrives after the move and places the card again.
  await page.locator("#export").evaluate((el: HTMLElement) => {
    el.click();
    el.style.cssText = "position:relative;top:3000px";
  });
  const panel = page.getByRole("dialog", { name: "New report" });
  await expect(panel.getByText(/^A screenshot and a copy of this page, [\d.]+ (KB|MB)$/)).toBeVisible({ timeout: 30_000 });
  const send = (await panel.getByRole("button", { name: "Send report" }).boundingBox())!;
  expect(send.y).toBeGreaterThanOrEqual(0);
  expect(send.y + send.height).toBeLessThanOrEqual(800);
});

// ---------------------------------------------------------------- the module, on a static page with a bearer sign-in

type StaticPage = { signIn(session: string): Promise<boolean>; signOut(): void };
const signIn = (page: Page, session: string) => page.evaluate((s) => (window as unknown as StaticPage).signIn(s), session);

async function sendReport(page: Page, comment: string) {
  await page.getByRole("button", { name: /^Report, / }).click();
  await page.locator("#export").click();
  const panel = page.getByRole("dialog", { name: "New report" });
  await panel.getByLabel("Comment").fill(comment);
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByText(/^Report \d+ sent$/)).toBeVisible();
}

test("the module: a static page with a bearer sign-in sends a report, and stop then start changes the person", async ({ page, request }) => {
  await page.goto("/static");
  const host = page.locator('[data-rw="annotatie"]');
  await expect(host).toHaveCount(0);
  expect(await signIn(page, "session-ellis")).toBe(true);
  await sendReport(page, "Export this list opened nothing.");
  await expect.poll(async () => (await state(request)).items[0]?.capture.confirmed, { timeout: 15_000 }).toBe(true);

  // Signed out, with report mode on and the card open: all of it goes, and the page works again.
  await page.evaluate(() => (window as unknown as StaticPage).signOut());
  await expect(host).toHaveCount(0);
  const clicks = () => page.evaluate(() => (window as unknown as { fixtureClicks: number }).fixtureClicks);
  const before = await clicks();
  await page.locator("#export").click();
  expect(await clicks()).toBe(before + 1);

  expect(await signIn(page, "session-mika")).toBe(true);
  await expect(host).toHaveCount(1);
  await sendReport(page, "It opens nothing for me either.");
  expect((await state(request)).items.map((i) => i.reporter.name)).toEqual(["Ellis Varnholt", "Mika Tarrowby"]);
});

test("signing out while a report is being sent leaves the page working, with no widget", async ({ page }) => {
  await page.goto("/static");
  expect(await signIn(page, "session-ellis")).toBe(true);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/w/items", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await page.getByRole("button", { name: /^Report, / }).click();
  await page.locator("#export").click();
  const panel = page.getByRole("dialog", { name: "New report" });
  await panel.getByLabel("Comment").fill("Export this list opened nothing.");
  const isSend = (r: import("@playwright/test").Request) => r.method() === "POST" && r.url().endsWith("/api/w/items");
  const asked = page.waitForRequest(isSend);
  const answered = page.waitForResponse((r) => isSend(r.request()));
  await panel.getByRole("button", { name: "Send report" }).click();
  await asked;
  await page.evaluate(() => (window as unknown as StaticPage).signOut());
  release();
  await (await answered).finished();
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => document.body.inert)).toBe(false);
  await expect(page.locator('[data-rw="annotatie"]')).toHaveCount(0);
});

test("the module draws nothing when getToken returns null or throws", async ({ page }) => {
  await page.goto("/static");
  expect(await signIn(page, "session-unknown")).toBe(false);
  await page.route("**/host-api/annotatie-token", (route) => route.abort());
  expect(await signIn(page, "session-ellis")).toBe(false);
  await page.waitForTimeout(1000);
  await expect(page.locator('[data-rw="annotatie"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Report/ })).toHaveCount(0);
});

// ---------------------------------------------------------------- once a session: first use, and updates

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ELLIS = { kind: "user", id: "u-ellis", name: "Ellis Varnholt" };
const REGISTER = { url: "http://127.0.0.1:4310/", path: "/", title: "Officials register – Fixture" };
const seedItem = (n: number, title: string, status: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id: `itm_${n}`, siteId: "site_fixture", number: n, kind: "report", title, status, page: REGISTER, reporter: ELLIS,
  labels: [], links: [], counts: { messages: 1, drafts: 0 }, createdAt, updatedAt: createdAt, ...extra,
});
const seedMsg = (n: number, author: object, body: string, at: string) => ({
  id: `msg_${n}_${at}`, itemId: `itm_${n}`, siteId: "site_fixture", author, body, visibility: "user", state: "published", createdAt: at, publishedAt: at, releaseAt: at,
});

/** Two of Ellis's reports changed since they were last shown updates, an hour ago. */
async function seedUpdates(request: import("@playwright/test").APIRequestContext) {
  await request.post(`${API}/__test/seed`, {
    data: {
      items: [
        seedItem(4, "Bug: Saved views opened an empty menu", "answered", ago(300)),
        seedItem(5, "Bug: Export this list opened nothing", "resolved", ago(240), { resolvedAt: ago(10) }),
      ],
      messages: [
        seedMsg(4, ELLIS, "Saved views opened an empty menu.", ago(300)),
        seedMsg(4, { kind: "team", id: "t-sam", name: "Sam Okafor" }, "We have found the cause.", ago(30)),
        seedMsg(4, { kind: "team", id: "t-lav", name: "Lavanya Kodandaram" }, "Does it happen with every saved view?", ago(20)),
        seedMsg(5, ELLIS, "Export this list opened nothing.", ago(240)),
      ],
    },
  });
  await request.post(`${API}/__test/user`, { data: { sub: "u-ellis", toldAt: ago(60) } });
}

/** Counts the widget's checks for updates on a page, so a spec can tell "not asked" from "asked, nothing new". */
function countChecks(page: Page) {
  const seen = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "GET" && r.url().endsWith("/api/w/updates")) seen.n++;
  });
  return seen;
}

test("first use: the explanation shows once, and Start a report turns report mode on", async ({ page, context, request }) => {
  await request.post(`${API}/__test/user`, { data: { sub: "u-ellis", introAt: null } });
  const checks = countChecks(page);
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: "Report a problem, idea or question" });
  await expect(intro).toBeVisible();
  await expect(intro.getByRole("heading", { name: "Report a problem, idea or question" })).toBeFocused();
  await expect(intro.getByText("Choose Bug, Feature or Question, say what you expected and what you saw, and press Send report.")).toBeVisible();
  await expect(intro.getByText(/Password fields and the fields this site marks as private are left blank, and you can check what is sent first\.$/)).toBeVisible();
  await expect(intro.getByText("Others who can report on this site can see your reports and the replies.")).toBeVisible();

  await intro.getByRole("button", { name: "Start a report" }).click();
  await expect(intro).toBeHidden();
  const report = page.getByRole("button", { name: /^Report, / });
  await expect(report).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Report mode" })).toBeVisible();
  await expect.poll(async () => (await state(request)).users["u-ellis"]?.introAt).toBeTruthy();

  // The same tab does not ask again; a new session asks, and is not shown it again.
  await page.reload();
  await expect(report).toBeVisible();
  await page.waitForTimeout(500);
  expect(checks.n).toBe(1);
  await expect(intro).toBeHidden();
  const other = await context.newPage();
  const asked = other.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await other.goto("/");
  await asked;
  await other.waitForTimeout(300);
  await expect(other.getByRole("dialog")).toHaveCount(0);
});

test("updates: a report closed from them no longer asks to be checked", async ({ page, request }) => {
  await seedUpdates(request);
  await page.goto("/");
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await updates.getByRole("button", { name: "Report 5, Resolved: check it is sorted." }).click();
  const thread = page.getByRole("dialog", { name: "Report 5" });
  await thread.getByRole("button", { name: "It’s sorted: close the report" }).click();
  await expect(thread.getByRole("button", { name: "It’s sorted: close the report" })).toHaveCount(0);
  await thread.getByRole("button", { name: "All updates" }).click();
  const row = updates.getByRole("button", { name: "Report 5", exact: true });
  await expect(row).toContainText("Closed");
  await expect(row).not.toContainText("check it is sorted");
});

test("updates: a report closed from them no longer asks to be checked, even if it cannot be read again", async ({ page, request }) => {
  await seedUpdates(request);
  await page.goto("/");
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await updates.getByRole("button", { name: "Report 5, Resolved: check it is sorted." }).click();
  const thread = page.getByRole("dialog", { name: "Report 5" });
  const close = thread.getByRole("button", { name: "It’s sorted: close the report" });
  await expect(close).toBeVisible();
  await page.route("**/api/w/items/itm_5", (r) => r.abort());
  await close.click();
  await expect(close).toHaveCount(0);
  await thread.getByRole("button", { name: "All updates" }).click();
  await expect(updates.getByRole("button", { name: "Report 5", exact: true })).toContainText("Closed");
});

test("updates: shown on the first page of a session, a report opened from them, and not shown again", async ({ page, context, request }) => {
  await seedUpdates(request);
  const checks = countChecks(page);
  await page.goto("/");
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await expect(updates).toBeVisible();
  await expect(updates.getByRole("heading", { name: "Updates on your reports" })).toBeFocused();
  await expect(updates.getByText(/^2 reports have changed since \d+ \w{3} \d{4} at \d\d:\d\d UTC\.$/)).toBeVisible();
  // Resolved first: it asks something of the person.
  const rows = updates.getByRole("button", { name: /^Report \d+,/ });
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAccessibleName("Report 5, Resolved: check it is sorted.");
  await expect(rows.nth(1)).toHaveAccessibleName("Report 4, 2 new replies. The latest is from Lavanya Kodandaram.");
  await expect(rows.nth(1)).toContainText("Does it happen with every saved view?");

  // A row opens the thread: what arrived since is marked New; the back link returns to the row.
  await rows.nth(1).click();
  const thread = page.getByRole("dialog", { name: "Report 4" });
  await expect(thread.getByText("Does it happen with every saved view?")).toBeVisible();
  await expect(thread.locator(".msg .tag", { hasText: "New" })).toHaveCount(2);
  await thread.getByRole("button", { name: "All updates" }).click();
  await expect(updates).toBeVisible();
  await expect(rows.nth(1)).toBeFocused();
  await expect(rows.nth(1)).toContainText("· Opened");

  // Leaving marks them shown.
  await page.keyboard.press("Escape");
  await expect(updates).toBeHidden();
  await expect(page.getByRole("button", { name: /^Report, / })).toBeFocused();
  await expect.poll(async () => Date.parse((await state(request)).users["u-ellis"]!.toldAt)).toBeGreaterThan(Date.parse(ago(5)));

  // The next page of the session does not ask; a new session asks and finds nothing new...
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /^Report, / })).toBeVisible();
  await page.waitForTimeout(500);
  expect(checks.n).toBe(1);
  await expect(updates).toBeHidden();
  const next = await context.newPage();
  const asked = next.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await next.goto("/");
  await asked;
  await next.waitForTimeout(300);
  await expect(next.getByRole("dialog")).toHaveCount(0);

  // ...until the team replies again.
  await request.post(`${API}/__test/team-reply`, { data: { itemId: "itm_4", body: "It is fixed now." } });
  const later = await context.newPage();
  await later.goto("/");
  const again = later.getByRole("dialog", { name: "Updates on your reports" });
  await expect(again).toBeVisible();
  await expect(again.getByRole("button", { name: /^Report \d+,/ })).toHaveCount(1);
  await expect(again.getByRole("button", { name: "Report 4, New reply from Sam Okafor." })).toBeVisible();

  // All my reports: the reports that were in the updates are tagged.
  await again.getByRole("button", { name: "All my reports" }).click();
  const list = later.getByRole("dialog", { name: "Reports" });
  await expect(list.getByRole("tab", { name: /My reports/ })).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("button", { name: /^Report 4/ })).toContainText("Updated");
  await expect(list.getByRole("button", { name: /^Report 5/ })).not.toContainText("Updated");
});

test("updates wait while the person is typing on the page, and show on the next page", async ({ page, request }) => {
  await seedUpdates(request);
  // The check answers late, after the person has started typing.
  await page.route("**/api/w/updates", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Report, / })).toBeVisible();
  await page.locator("#email").click();
  await page.keyboard.type("x");
  await answered;
  await page.waitForTimeout(300);
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await expect(updates).toBeHidden();
  await expect(page.locator("#email")).toBeFocused();
  await expect(page.locator("#email")).toHaveValue("ellis@example.testx");

  await page.unroute("**/api/w/updates");
  await page.goto("/settings");
  await expect(updates).toBeVisible();
});

test("updates wait when the page was pressed before the widget knew who the person is", async ({ page, request }) => {
  await seedUpdates(request);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/w/me", async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest((r) => r.url().endsWith("/api/w/me"));
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await page.goto("/");
  await asked;
  await page.locator("#views").click();
  release();
  await answered;
  await expect(page.getByRole("button", { name: /^Report, / })).toBeVisible();
  await page.waitForTimeout(500);
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await expect(updates).toBeHidden();

  await page.goto("/settings");
  await expect(updates).toBeVisible();
});

test("updates for someone other than the person the widget knows: nothing is shown and nothing is marked", async ({ page, request }) => {
  await seedUpdates(request);
  const before = (await state(request)).users["u-ellis"]!.toldAt;
  await page.route("**/api/w/updates", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), user: "u-mika" } });
  });
  let marks = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/w/updates/seen")) marks++;
  });
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await page.goto("/");
  await (await answered).finished();
  await expect(page.getByRole("button", { name: /^Report, / })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(marks).toBe(0);
  expect((await state(request)).users["u-ellis"]!.toldAt).toBe(before);

  // Not taken as done for this session either: the next page asks again.
  await page.unroute("**/api/w/updates");
  await page.goto("/settings");
  await expect(page.getByRole("dialog", { name: "Updates on your reports" })).toBeVisible();
});

test("going to another page while the check is still running: the updates show there", async ({ page, request }) => {
  await seedUpdates(request);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/w/updates", async (route) => {
    await held;
    await route.continue();
  });
  const asked = page.waitForRequest((r) => r.url().endsWith("/api/w/updates"));
  await page.goto("/");
  await asked;
  await page.getByRole("navigation").getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  release();
  await expect(page.getByRole("dialog", { name: "Updates on your reports" })).toBeVisible();
});

test("two overlapping checks show the updates once, and leaving them says who they were for", async ({ page, request }) => {
  await seedUpdates(request);
  // The first page's reports answer late, so its check is still to be shown when the next page makes its own.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/api\/w\/items\?path=%2F$/, async (route) => {
    await held;
    await route.continue();
  });
  const checks = countChecks(page);
  const first = page.waitForResponse((r) => r.url().endsWith("/api/w/updates"));
  await page.goto("/");
  await (await first).finished();
  await page.waitForTimeout(300);
  await page.getByRole("navigation").getByRole("link", { name: "Settings" }).click();
  const updates = page.getByRole("dialog", { name: "Updates on your reports" });
  await expect(updates).toBeVisible();
  expect(checks.n).toBe(2);
  const seen = page.waitForRequest((r) => r.url().endsWith("/api/w/updates/seen"));
  await page.keyboard.press("Escape");
  await expect(updates).toBeHidden();
  const { user } = (await seen).postDataJSON() as { user?: string };

  const late = page.waitForResponse((r) => r.url().endsWith("/api/w/items?path=%2F"));
  release();
  await (await late).finished();
  await page.waitForTimeout(500);
  await expect(updates).toBeHidden();
  expect(user).toBe("u-ellis");
});

test("the team resolves a report; the person who sent it closes it", async ({ page, request }) => {
  const report = await openWidget(page);
  await report.click();
  const modeBar = page.getByRole("region", { name: "Report mode" });
  await modeBar.getByRole("button", { name: /^Reports/ }).click();
  const list = page.getByRole("dialog", { name: "Reports" });
  await list.getByRole("button", { name: "Comment on the whole page" }).click();
  const panel = page.getByRole("dialog", { name: "New report" });
  await panel.getByLabel("Comment").fill("The filters take a fifth of the screen.");
  await panel.getByRole("button", { name: "Send report" }).click();
  await expect(panel.getByText(/^Report \d+ sent$/)).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).last().click();

  const [item] = (await state(request)).items;
  await request.post(`${API}/__test/team-reply`, { data: { itemId: item!.id, body: "The filters are smaller now.", resolves: true } });

  await modeBar.getByRole("button", { name: /^Reports/ }).click();
  await list.getByRole("button", { name: new RegExp(`Report ${item!.number}`) }).click();
  const thread = page.getByRole("dialog", { name: `Report ${item!.number}` });
  await expect(thread.getByText(/^Resolved on .*If it is sorted for you, close the report\. If not, reply and it opens again\.$/)).toBeVisible();
  await thread.getByRole("button", { name: "It’s sorted: close the report" }).click();
  await expect(thread.getByText(`Report ${item!.number} closed`)).toBeVisible();
  await expect(thread.getByRole("button", { name: "It’s sorted: close the report" })).toHaveCount(0);
  await expect(thread.getByText(/^Closed on /)).toBeVisible();
  expect((await state(request)).items[0]!.status).toBe("closed");
});
