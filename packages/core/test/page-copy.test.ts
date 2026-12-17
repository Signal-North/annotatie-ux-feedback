import { describe, expect, it } from "vitest";
import { cleanAddress, keptValue } from "../src/page-copy.js";

const on = (tag: string, attrs: Record<string, string> = {}) => ({ tag, get: (n: string) => attrs[n] ?? null });
const kept = (tag: string, name: string, value: string, privacy = false, attrs = {}) => keptValue(on(tag, attrs), name, value, privacy);

describe("the value an attribute keeps in a page copy", () => {
  it.each([
    "wire:snapshot", "wire:effects", "wire:click", "x-data", "x-on:click", "@click", ":class", "v-model", "v-bind:value", "[value]", "(click)", "#ref", "*ngif", "{name}",
    "ng-init", "hx-vals", "hx-headers", "data-hx-vals", "data-page", "data-props", "data-react-props", "data-initial-state", "data-params", "data-viewer-ref-value", "props", "opts",
  ])("keeps only the name of %s", (name) => expect(kept("div", name, "x = 1")).toBe(""));

  it.each(['{"a":1}', "{a: 1}", '[{"a":1}]', '["a"]', "[1,2]", "%7B%22a%22%3A1%7D"])("keeps no structured data: %s", (v) => expect(kept("div", "data-anything", v)).toBe(""));

  it.each([
    ["div", "class", "[&>p]:mt-2 flex"], ["div", "style", "color:red"], ["path", "d", "M0 0"], ["svg", "viewBox", "0 0 1 1"], ["svg", "xmlns:xlink", "http://www.w3.org/1999/xlink"],
    ["button", "title", "Opens a menu"], ["div", "data-state", "open"], ["div", "data-testid", "list"], ["input", "placeholder", "Search"], ["input", "value", "typed"], ["a", "href", "/list?page=2#top"],
  ])("keeps %s %s", (tag, name, value) => expect(kept(tag, name, value)).toBe(value));

  it("keeps a namespace only when it is one of the W3C's", () => {
    expect(kept("svg", "xmlns", "http://www.w3.org/2000/svg")).toBe("http://www.w3.org/2000/svg");
    for (const n of ["xmlns", "xmlns:wire", "xmlns:ed"]) expect(kept("svg", n, "http://other.test/x")).toBe("");
  });

  it("keeps a style without the custom properties in it", () => {
    expect(kept("div", "style", "--ref: 'x; y'; color:red;--b:2;margin:0")).toBe("color:red;margin:0");
  });

  it("keeps no hidden field, password or unknown meta value", () => {
    expect(kept("input", "value", "x", false, { type: "hidden" })).toBe("");
    expect(kept("input", "value", "x", false, { type: "Password" })).toBe("");
    expect(kept("meta", "content", "x", false, { name: "csrf-token" })).toBe("");
    expect(kept("meta", "content", "width=device-width", false, { name: "viewport" })).toBe("width=device-width");
  });

  it("in privacy mode keeps only the known-safe ones", () => {
    for (const n of ["title", "alt", "placeholder", "aria-label", "aria-valuetext", "data-user", "custom", "content"]) expect(kept("div", n, "x", true), n).toBe("");
    for (const n of ["id", "class", "role", "for", "aria-expanded", "data-testid", "colspan", "fill"]) expect(kept("div", n, "x", true), n).toBe("x");
    expect(kept("input", "value", "x", true)).toBe("");
    expect(kept("input", "value", "Save", true, { type: "submit" })).toBe("Save");
    expect(kept("a", "href", "/r/1?q=x#s", true)).toBe("/r/1?q=#s");
  });
});

describe("an address in a report", () => {
  it.each([
    ["https://h.test/a?page=2&sort=name#part", "https://h.test/a?page=2&sort=name#part"],
    ["https://h.test/a?token=x&page=2", "https://h.test/a?token=&page=2"],
    ["/a?access_token=x&X-Amz-Signature=y&api_key=z&user%5Bpassword%5D=q", "/a?access_token=&X-Amz-Signature=&api_key=&user%5Bpassword%5D=q"],
    ["https://user:pw@h.test/a", "https://h.test/a"],
    ["https://h.test/a#access_token=x&state=y", "https://h.test/a#access_token=&state="],
    ["https://h.test/a#/list?token=x", "https://h.test/a#/list?token="],
    ["data:image/png;base64,AA==", "data:image/png;base64,AA=="],
  ])("%s", (from, to) => expect(cleanAddress(from)).toBe(to));

  it("in privacy mode keeps no parameter's value", () => {
    expect(cleanAddress("https://h.test/a?q=x&word#/b?c=d", true)).toBe("https://h.test/a?q=&#/b?c=");
    expect(cleanAddress("https://h.test/a#part", true)).toBe("https://h.test/a#part");
  });
});
