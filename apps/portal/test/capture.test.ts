import { describe, expect, it } from "vitest";
import type { Item } from "@annotatie/core";
import { tabsFor } from "../src/components/Capture";

const item = (privacyMode?: true) =>
  ({ capture: { context: { url: "https://h.test/", viewport: { width: 1, height: 1 }, devicePixelRatio: 1, scroll: { x: 0, y: 0 }, capturedAt: "", method: "none", ...(privacyMode ? { privacyMode } : {}) }, files: {}, confirmed: false } }) as Pick<Item, "capture">;

describe("the tabs of \u201cPage when reported\u201d", () => {
  it("leaves out the picture and the page copy for a site that sends neither", () => {
    expect(tabsFor(item(true)).map(([k]) => k)).toEqual(["part", "det"]);
  });
  it("shows all four for any other site", () => {
    expect(tabsFor(item()).map(([k]) => k)).toEqual(["shot", "copy", "part", "det"]);
  });
});
