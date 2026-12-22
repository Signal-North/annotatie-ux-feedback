// @vitest-environment happy-dom
// Agents and tokens: the all-sites choice in the token form, and how the rows name it.
import { afterEach, describe, expect, it } from "vitest";
import { render } from "preact";
import { createApi } from "../src/api";
import type { Auth } from "../src/auth";
import { AgentsScreen } from "../src/screens/Agents";
import { StoreProvider } from "../src/store";

const site = (id: string, name: string) => ({ id, name, role: "owner" });
const base = { scopes: ["read"], createdAt: "2026-12-01T00:00:00.000Z" };
const expiresAt = "2027-01-01T00:00:00.000Z";
const ANSWERS: Record<string, unknown> = {
  "/api/me": { user: { id: "u1", name: "Riley Chen" }, sites: [site("s1", "Acme Shop"), site("s2", "Blog")], preferences: {} },
  "/api/attention": { drafts: [], decisions: [], newFromUsers: [], unanswered: [] },
  "/api/agents": {
    agents: [
      { ...base, grantId: "g1", clientId: "c1", clientName: "Every agent", sites: [], allSites: true },
      { ...base, grantId: "g2", clientId: "c2", clientName: "One agent", sites: ["s1"] },
      { ...base, grantId: "g3", clientId: "c3", clientName: "Old agent" },
    ],
  },
  "/api/tokens": {
    tokens: [
      { ...base, id: "t1", name: "every-token", sites: [], allSites: true, expiresAt },
      { ...base, id: "t2", name: "one-token", sites: ["s2"], expiresAt },
      { ...base, id: "t3", name: "empty-token", sites: [], expiresAt },
    ],
  },
};

let root: HTMLElement;
let posted: unknown[];

const button = (text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const box = (text: string) => [...root.querySelectorAll("label.check")].find((l) => l.textContent?.includes(text))?.querySelector("input") as HTMLInputElement;
const row = (name: string) => [...root.querySelectorAll(".set")].find((s) => s.querySelector("b")?.textContent === name)?.textContent;

async function until(ok: () => boolean) {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
}

async function show() {
  posted = [];
  const api = createApi(async (path, init = {}) => {
    if (init.method === "POST") posted.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(init.method === "POST" ? { token: "made", pat: {} } : ANSWERS[path]));
  });
  root = document.createElement("div");
  document.body.append(root);
  render(
    <StoreProvider api={api} auth={{} as Auth}>
      <AgentsScreen />
    </StoreProvider>,
    root,
  );
  await until(() => !!row("One agent") && !!row("one-token") && !button("Make a token").disabled);
}

async function openForm() {
  button("Make a token").click();
  await until(() => !!root.querySelector("#tok-name"));
  const name = root.querySelector<HTMLInputElement>("#tok-name")!;
  name.value = "nightly";
  name.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  render(null, root);
  root.remove();
});

describe("all sites", () => {
  it("rows say all your sites, or name the sites on the list", async () => {
    await show();
    expect(row("Every agent")).toContain("All your sites, including new ones · read");
    expect(row("every-token")).toContain("All your sites, including new ones · read");
    expect(row("One agent")).toContain("Acme Shop · read");
    expect(row("one-token")).toContain("Blog · read");
  });

  it("a record with no site list, or an empty one, says No sites", async () => {
    await show();
    expect(row("Old agent")).toContain("No sites · read");
    expect(row("empty-token")).toContain("No sites · read");
  });

  it("the form sends allSites and no sites, and is not chosen by default", async () => {
    await show();
    await openForm();
    expect(box("All my sites, including ones I add later")?.checked).toBe(false);
    box("Acme Shop").click();
    await until(() => box("Acme Shop").checked);
    box("All my sites, including ones I add later").click();
    await until(() => box("Acme Shop").disabled);
    button("Make the token").click();
    await until(() => !!root.querySelector("[data-testid=new-token]"));
    expect(posted).toEqual([{ name: "nightly", allSites: true, scopes: ["read", "reply"], expiresInDays: 90 }]);
    expect(root.textContent).toContain("Anyone with it can act as you on all your sites, including new ones.");
  });

  it("a list is sent as before, and one site or all sites is needed", async () => {
    await show();
    await openForm();
    button("Make the token").click();
    await until(() => !!root.textContent?.includes("Choose at least one site"));
    expect(posted).toEqual([]);
    box("Blog").click();
    await until(() => box("Blog").checked);
    button("Make the token").click();
    await until(() => !!root.querySelector("[data-testid=new-token]"));
    expect(posted).toEqual([{ name: "nightly", sites: ["s2"], scopes: ["read", "reply"], expiresInDays: 90 }]);
    expect(root.textContent).toContain("Anyone with it can act as you on Blog.");
  });
});
