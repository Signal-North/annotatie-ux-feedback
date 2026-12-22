// @vitest-environment happy-dom
// Stopping the widget while its first request, who the person is, is still open.
import { expect, it } from "vitest";
import type { Api, Me } from "../src/api.js";
import { Widget } from "../src/ui/widget.js";

it("stop() during the first identity request: nothing is drawn afterwards", async () => {
  let answer = (_: Me) => {};
  const me = new Promise<Me>((r) => (answer = r));
  const api = { me: () => me, itemsOnPage: async () => ({ items: [] }), updates: () => Promise.reject(new Error("not asked")) };
  const widget = new Widget({ api: api as unknown as Api, theme: "neutral" });
  const started = widget.start();
  widget.stop();
  answer({ user: { id: "u1", name: "Riley Chen" }, site: { id: "s1", name: "Acme Shop", privacyMode: false } });
  await started;
  expect(document.querySelector("[data-rw]")).toBeNull();
});
