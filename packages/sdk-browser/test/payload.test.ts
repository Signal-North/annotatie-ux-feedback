// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://host.example.test/register", "settings": { "disableIframePageLoading": true, "disableCSSFileLoading": true, "disableJavaScriptFileLoading": true, "disableJavaScriptEvaluation": true, "handleDisabledFileLoadingAsSuccess": true } }
// What leaves the page with a report: the page copy, what the picture is drawn from, the part record and
// its label. A blanked field's value is in none of them, and the report is still useful.
import { beforeEach, describe, expect, it } from "vitest";
import { buildAnchor, readableLabel } from "../src/anchor.js";
import { clonePage, serializeCopy, viewportSvg } from "../src/capture/clone.js";
import { partRecord } from "../src/capture/index.js";

const TYPED = "QX77-Fixture";
const BOXED = "ZK88 Fixture";
const PASS = "pw9-Fixture";
const CARD = "4000-Fixture";

const PAGE = `
  <header><nav aria-label="Main"><a href="/register?tab=mine&token=tok-Fixture#top">Register</a></nav></header>
  <main id="content" x-data="{ ref: '${TYPED}', open: true }" wire:snapshot='{"data":{"ref":"${TYPED}","pass":"${PASS}"}}' wire:effects='{"returns":["${TYPED}"]}' wire:id="c1">
    <h1 class="title">Officials register</h1>
    <section id="sec" data-page='{"props":{"ref":"${TYPED}"}}' data-props="ref=${TYPED}" data-viewer-ref-value="${TYPED}" data-ref="${TYPED}" title="Ref ${TYPED}" aria-label="Details for ${TYPED}">
      <label for="ref">Reference</label>
      <input id="ref" data-annotatie-mask wire:model="ref" x-on:change="save('${TYPED}')" @input="save('${TYPED}')" :value="'${TYPED}'" value="${TYPED}" placeholder="like ${TYPED}" title="${TYPED}" aria-label="Reference ${TYPED}" list="seen">
      <datalist id="seen"><option value="${TYPED}">${TYPED}</option></datalist>
      <input id="pw" type="password" value="${PASS}"><input id="shown" type="text" autocomplete="current-password" value="${PASS}">
      <input id="card" type="text" autocomplete="cc-number" value="${CARD}">
      <input id="hid" type="hidden" name="_token" value="hid-Fixture">
      <textarea id="note" data-annotatie-mask>${TYPED}</textarea>
      <select id="sel" data-annotatie-mask><option>Alpha-Fixture</option><option selected>Beta-Fixture</option></select>
      <input id="yes" type="checkbox" data-annotatie-mask checked value="yes-Fixture">
      <div id="box" data-annotatie-mask title="${BOXED}" data-ref="${BOXED}" aria-label="Balance ${BOXED}"><b>${BOXED}</b></div>
      <p id="echo">Saved ${TYPED} just now</p>
      <a id="lnk" href="/r/${encodeURIComponent(BOXED)}?ref=${TYPED}">Open</a>
      <img src="https://cdn.test/${TYPED}.png" alt="Scan of ${TYPED}">
      <svg viewBox="0 0 10 10"><title>${TYPED}</title><text x="1" y="2">${TYPED}</text></svg>
      <button id="go" aria-expanded="true" data-testid="export" wire:click="export('${TYPED}')">Export this list</button>
      <script type="application/json" id="__NEXT_DATA__">{"ref":"${TYPED}"}</script>
      <template><p>${TYPED}</p></template>
    </section>
  </main>`;

const SECRETS = [TYPED, BOXED, encodeURIComponent(BOXED), PASS, CARD, "hid-Fixture", "csrf-Fixture", "Alpha-Fixture", "Beta-Fixture", "yes-Fixture", "tok-Fixture"];

async function payload(privacy: boolean, target = "#sec") {
  const el = document.querySelector(target)!;
  const clone = clonePage(document, { target: el, privacy, inlineStyles: false, inlineImage: async () => null });
  await clone.settled;
  const part = partRecord(el, clone.target, { x: 0, y: 0, width: 10, height: 10 }, { x: 0, y: 0 }, 1, privacy);
  return { clone, copy: serializeCopy(clone), svg: viewportSvg(clone, { width: 800, height: 600 }, { x: 0, y: 0 }), part, anchor: buildAnchor(el, undefined, privacy) };
}

describe.each([false, true])("what leaves the page, with privacy mode %s", (privacy) => {
  beforeEach(() => {
    document.head.innerHTML = `<title>Register ${TYPED}</title><meta name="csrf-token" content="csrf-Fixture"><meta name="viewport" content="width=device-width">`;
    document.body.innerHTML = PAGE;
  });

  it.each(["#sec", "#ref", "#box", "#echo", "#lnk", "#sel"])("carries no blanked value when the part is %s", async (target) => {
    const p = await payload(privacy, target);
    const all = { copy: p.copy, svg: p.svg, part: JSON.stringify(p.part), anchor: JSON.stringify(p.anchor) };
    for (const [where, text] of Object.entries(all))
      for (const s of SECRETS) expect(text.toLowerCase().includes(s.toLowerCase()), `${s} in ${where}`).toBe(false);
  });

  it("does not say which way a blanked checkbox was set", async () => {
    const { clone } = await payload(privacy);
    expect(clone.root.querySelector("#yes")!.hasAttribute("checked")).toBe(false);
    expect(clone.root.querySelector("#yes")!.hasAttribute("data-annotatie-masked")).toBe(true);
  });

  it("still makes a useful report", async () => {
    const { clone, copy, part, anchor } = await payload(privacy, "#go");
    const r = clone.root;
    expect(copy).toContain("Officials register");
    expect(r.querySelector("h1")!.className).toBe("title");
    expect(r.querySelector("a")!.getAttribute("href")).toMatch(/^\/register\?tab=\w*&token=#top$/);
    expect(r.querySelector("#ref")!.getAttribute("type") ?? "text").toBe("text");
    expect(r.querySelector("label")!.getAttribute("for")).toBe("ref");
    // The framework's names stay, so a reader knows what the part is wired to.
    for (const name of ["x-data", "wire:snapshot", "wire:id"]) expect(r.querySelector("main")!.getAttribute(name)).toBe("");
    const go = r.querySelector("#go")!;
    expect(go.getAttribute("wire:click")).toBe("");
    expect(go.getAttribute("aria-expanded")).toBe("true");
    expect(go.getAttribute("data-testid")).toBe("export");
    expect(go.hasAttribute("data-annotatie-target")).toBe(true);
    expect(part).toMatchObject({ selector: "#go", label: "button “Export this list”", name: "Export this list", text: "Export this list", role: "button" });
    expect(anchor).toMatchObject({ selector: "#go", label: privacy ? "button" : "button “Export this list”" });
    expect(r.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 10 10");
    expect(r.querySelector("#echo")!.textContent).toMatch(/^Saved .+ just now$/);
  });
});

describe("pictures inside the page", () => {
  it("sends no copy of a canvas the site marks private", async () => {
    document.body.innerHTML = `<canvas id="a" data-annotatie-mask title="sig-Fixture"></canvas><canvas id="b"></canvas>`;
    for (const c of Array.from(document.querySelectorAll("canvas"))) c.toDataURL = () => `data:image/png;base64,${c.id}Fixture`;
    const { copy } = await payload(false, "body");
    expect(copy).not.toContain("aFixture");
    expect(copy).not.toContain("sig-Fixture");
    expect(copy).toContain("bFixture");
  });
});

describe("with privacy mode off", () => {
  it("keeps what people wrote for people, and plain values the page holds", async () => {
    document.head.innerHTML = "<title>Register</title>";
    document.body.innerHTML = `<button title="Opens a menu" aria-label="Menu" data-state="open" data-theme="dark">M</button><input id="q" placeholder="Search" value="typed here">`;
    const { copy } = await payload(false, "button");
    for (const kept of ['title="Opens a menu"', 'aria-label="Menu"', 'data-state="open"', 'data-theme="dark"', 'placeholder="Search"', 'value="typed here"']) expect(copy).toContain(kept);
    expect(readableLabel(document.querySelector("button")!)).toBe("button “Menu”");
  });
});

describe("with privacy mode on", () => {
  it("leaves no field's text anywhere but in the page's own words", async () => {
    document.head.innerHTML = "<title>Profile of typed-Fixture</title>";
    document.body.innerHTML = `<h1>Profile</h1><input id="q" value="typed-Fixture" title="typed-Fixture"><input type="range" value="37"><div id="ed" contenteditable="true">edited-Fixture</div>
      <button data-user="typed-Fixture" aria-label="Save typed-Fixture" custom="anything">Save</button><a href="/find?q=typed-Fixture">Again</a>`;
    const p = await payload(true, "button");
    const all = p.copy + JSON.stringify(p.part) + JSON.stringify(p.anchor);
    for (const s of ["typed-Fixture", "edited-Fixture", "anything", 'value="37"']) expect(all).not.toContain(s);
    expect(p.copy).toContain("custom=");
    expect(p.copy).toContain("Profile");
  });
});

describe("a part named by a lot of text", () => {
  it("sends a name no longer than the server keeps (300 characters)", async () => {
    document.head.innerHTML = "<title>Race</title>";
    document.body.innerHTML = `<main><section id="desk">${"<p>Boat 7 NZL 3rd 1.2 kn faster</p>".repeat(40)}</section></main>`;
    const p = await payload(false, "#desk");
    expect(p.part.name!.length).toBeGreaterThan(200);
    expect(p.part.name!.length).toBeLessThanOrEqual(300);
  });
});
