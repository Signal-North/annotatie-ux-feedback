// @vitest-environment happy-dom
// The module as it is served: bundled as scripts/build.mjs does, loaded as if from a deployment's address.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const DEPLOYMENT = "https://feedback.example.test";
let start: typeof import("../src/module.js").start;

beforeAll(async () => {
  // This package's types leave Node out, and esbuild refuses to run inside happy-dom: it gets its own process.
  const { execFileSync } = await import(/* @vite-ignore */ "node:child_process" as string);
  const code: string = execFileSync("node_modules/.bin/esbuild", [
    "packages/sdk-browser/src/module.ts", "--bundle", "--format=esm", "--target=es2020", "--platform=browser",
    `--define:import.meta.url="${DEPLOYMENT}/sdk/v1/annotatie-widget.mjs"`,
  ], { encoding: "utf8" });
  ({ start } = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`));
}, 60_000);

afterEach(() => vi.unstubAllGlobals());

/** Starts and stops the widget, and gives the origins it called. */
async function originsCalled(options: { base?: string }): Promise<string[]> {
  const called = new Set<string>();
  vi.stubGlobal("fetch", async (url: string) => {
    called.add(new URL(url).origin);
    return new Response("{}", { status: 500 });
  });
  const widget = await start({ siteId: "site_1", getToken: async () => ({ access_token: "t", expires_in: 300 }), ...options });
  widget?.stop();
  return [...called];
}

describe("the widget module", () => {
  it("talks to the origin it was loaded from", async () => {
    expect(await originsCalled({})).toEqual([DEPLOYMENT]);
  });

  it("talks to `base` when it is given", async () => {
    expect(await originsCalled({ base: "https://other.example.test/" })).toEqual(["https://other.example.test"]);
  });

  it("two starts at once give one widget, and stopping it leaves none", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const drawn = () => document.querySelectorAll('[data-rw="annotatie"]').length;
    const options = { siteId: "site_1", getToken: async () => ({ access_token: "t", expires_in: 300 }) };
    const [, second] = await Promise.all([start(options), start(options)]);
    expect(drawn()).toBe(1);
    second!.stop();
    expect(drawn()).toBe(0);
    // Settled: the next start is a new one.
    const again = await start(options);
    expect(drawn()).toBe(1);
    again!.stop();
  });

  it("a start for the next person, made while the last one's is under way, is the one that counts", async () => {
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response("{}", { status: 500 });
    });
    const as = (access_token: string) => ({ siteId: "site_1", getToken: async () => ({ access_token, expires_in: 300 }) });
    const [, second] = await Promise.all([start(as("first")), start(as("second"))]);
    expect(sent.at(-1)).toBe("Bearer second");
    second!.stop();
    // The next person may not report: nothing is left of the first.
    const [, none] = await Promise.all([start(as("first")), start({ siteId: "site_1", getToken: async () => null })]);
    expect(none).toBeNull();
    expect(document.querySelectorAll('[data-rw="annotatie"]').length).toBe(0);
  });

  it("the next person's start does not wait for one that is stuck", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    let answer!: (t: { access_token: string; expires_in: number }) => void;
    const stuck = start({ siteId: "site_1", getToken: () => new Promise((r) => (answer = r)) });
    const next = await start({ siteId: "site_1", getToken: async () => ({ access_token: "second", expires_in: 300 }) });
    expect(document.querySelectorAll('[data-rw="annotatie"]').length).toBe(1);
    answer({ access_token: "first", expires_in: 300 });
    expect(await stuck).toBeNull();
    expect(document.querySelectorAll('[data-rw="annotatie"]').length).toBe(1);
    next!.stop();
  });

  it("a later start with no site stops one under way", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    let answer!: (t: { access_token: string; expires_in: number }) => void;
    const first = start({ siteId: "site_1", getToken: () => new Promise((r) => (answer = r)) });
    expect(await start({ siteId: "" })).toBeNull();
    answer({ access_token: "first", expires_in: 300 });
    expect(await first).toBeNull();
    expect(document.querySelector('[data-rw="annotatie"]')).toBeNull();
  });

  it("can be stopped while the page's reports are still loading, and then leaves the page's saved state alone", async () => {
    let items!: (r: Response) => void;
    vi.stubGlobal("fetch", (url: string) => (url.includes("/api/w/items") ? new Promise<Response>((r) => (items = r)) : Promise.resolve(new Response("{}", { status: 500 }))));
    sessionStorage.setItem("annotatie:open", "itm_1");
    const widget = await start({ siteId: "site_1", getToken: async () => ({ access_token: "t", expires_in: 300 }) });
    expect(document.querySelector('[data-rw="annotatie"]')).not.toBeNull();
    widget!.stop();
    expect(document.querySelector('[data-rw="annotatie"]')).toBeNull();
    items(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(sessionStorage.getItem("annotatie:open")).toBe("itm_1");
    sessionStorage.clear();
  });

  it("a widget that cannot be made leaves no token refresh running", async () => {
    vi.useFakeTimers();
    try {
      const options = { siteId: "site_1", theme: "none such" as never, getToken: async () => ({ access_token: "t", expires_in: 300 }) };
      await expect(start(options)).rejects.toThrow();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a start that fails leaves nothing behind, and the next one works", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const getToken = vi.fn(async () => ({ access_token: "t", expires_in: 300 }));
    const refuse = vi.spyOn(document.documentElement, "appendChild").mockImplementationOnce(() => {
      throw new Error("refused");
    });
    await expect(start({ siteId: "site_1", getToken })).rejects.toThrow("refused");
    refuse.mockRestore();
    const widget = await start({ siteId: "site_1", getToken });
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('[data-rw="annotatie"]').length).toBe(1);
    widget!.stop();
  });

  it("a handle stops its own widget only, however often it is called", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const options = { siteId: "site_1", getToken: async () => ({ access_token: "t", expires_in: 300 }) };
    const old = await start(options);
    const same = await start(options);
    old!.stop();
    const next = await start(options);
    // What an open dialogue of the new widget puts on the page.
    document.body.setAttribute("data-rw-inert", "");
    old!.stop();
    same!.stop();
    expect(document.querySelectorAll('[data-rw="annotatie"]').length).toBe(1);
    expect(document.body.hasAttribute("data-rw-inert")).toBe(true);
    next!.stop();
    expect(document.body.hasAttribute("data-rw-inert")).toBe(false);
  });
});
