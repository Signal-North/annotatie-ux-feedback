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
});
