// The API's own clean-up of what a widget sends: the same rules, whatever the widget's version.
import { describe, expect, it } from "vitest";
import { privateReport, sanitisePageCopy, sanitiseReport } from "../src/captures.js";

const S = "QX77-Fixture";
const SENT = `<!doctype html><html><head><title>Register</title><meta name="csrf-token" content="${S}"><meta name="viewport" content="width=device-width"></head>
  <body><main id="m" wire:snapshot='{"data":{"ref":"${S}"}}' wire:effects="[]" x-data="{ ref: '${S}' }" data-page="${S}" data-any='{"a":"${S}"}'>
  <h1 class="title">Officials register</h1>
  <input type="hidden" name="_token" value="${S}"><input type="password" value="${S}">
  <input id="ref" data-annotatie-mask value="" placeholder="${S}" title="${S}" @input="save('${S}')"><input id="yes" type="checkbox" data-annotatie-mask checked value="${S}">
  <div data-annotatie-mask title="${S}"><b>${S}</b></div><template><p>${S}</p></template><!-- ${S} -->
  <script type="application/json">{"ref":"${S}"}</script>
  <a href="/list?page=2&amp;token=${S}">List</a><button data-annotatie-target aria-expanded="true" wire:click="go('${S}')">Export</button></main></body></html>`;

describe("the page copy an older widget sends", () => {
  it.each([false, true])("keeps no framework state or blanked value, with privacy mode %s", (privacy) => {
    const out = sanitisePageCopy(SENT, privacy);
    expect(out).not.toContain(S);
    for (const kept of ["Officials register", 'class="title"', "wire:snapshot", "x-data", "wire:click", "data-annotatie-target", 'aria-expanded="true"', "/list?page=", "Export"]) expect(out).toContain(kept);
    expect(out).not.toMatch(/\schecked/);
  });

  it("in privacy mode keeps no field's text", () => {
    const out = sanitisePageCopy(`<body><input value="${S}"><textarea>${S}</textarea><select><option>${S}</option></select><datalist><option>${S}</option></datalist><div contenteditable="true">${S}</div><p title="${S}">Page text</p></body>`, true);
    expect(out).not.toContain(S);
    expect(out).toContain("Page text");
  });

  it("gives the same result when cleaned again", () => {
    const once = sanitisePageCopy(SENT);
    expect(sanitisePageCopy(once)).toBe(once);
  });
});

describe("the report's record", () => {
  const report = (outerHTML: string) => ({
    body: "It broke",
    page: { url: `https://h.test/a?token=${S}&page=2`, path: "/a" },
    capture: { context: { url: `https://h.test/a?token=${S}&page=2` }, part: { selector: "#m", outerHTML }, files: { html: { size: 1 } } },
  });

  it.each([false, true])("is held to the same rules, with privacy mode %s", (privacy) => {
    const out = sanitiseReport(report(`<button wire:click="go('${S}')" x-data="{a:'${S}'}">Export</button>`), privacy);
    expect(JSON.stringify(out)).not.toContain(S);
    expect(out).toMatchObject({ body: "It broke", page: { path: "/a" }, capture: { files: { html: { size: 1 } } } });
    expect(out.capture.part.outerHTML).toBe('<button wire:click="" x-data="">Export</button>');
    expect(out.page.url).toMatch(/^https:\/\/h\.test\/a\?token=&page=2?$/);
  });

  it("for a site in privacy mode, has no words of the part and no files", () => {
    const sent = {
      ...report(`<button>${S}</button>`),
      anchor: { selector: `main > section[aria-label="For \\"${S}\\""] > button`, label: `button “${S}” in the row “${S}”`, offset: { x: 0.5, y: 0.5 } },
    };
    Object.assign(sent.capture.part, { label: `button “${S}”`, name: S, text: S, ancestors: [S], styles: { color: S }, role: "button", box: { page: {}, screenshot: {} } });
    Object.assign(sent.capture.context, { method: "dom", title: "Register" });
    const out = privateReport(sent);
    expect(JSON.stringify(out)).not.toContain(S);
    expect(out.anchor).toEqual({ selector: "main > section > button", label: "button", offset: { x: 0.5, y: 0.5 } });
    expect(out.capture).toEqual({ context: expect.objectContaining({ method: "none", privacyMode: true, title: "Register" }), part: { selector: "#m", label: "button", role: "button", box: { page: {}, screenshot: {} } }, files: {} });
    expect(out.body).toBe("It broke");
    for (const odd of [{}, { capture: null }, { anchor: 3, capture: { context: 1, part: "x" } }]) expect(() => privateReport(odd)).not.toThrow();
  });

  it("holds when the part was cut off anywhere at 8,192 characters", () => {
    const whole = `<div id="m" wire:snapshot="{&quot;ref&quot;:&quot;${S}&quot;}" x-data='{ref:"${S}"}'><input type="password" value="${S}"><p>Text</p></div>`;
    for (let n = 1; n <= whole.length; n++) expect(JSON.stringify(sanitiseReport(report(whole.slice(0, n)), false)), String(n)).not.toMatch(/QX77/);
  });

  it("keeps table parts, and leaves a body it cannot read for validation to refuse", () => {
    expect(sanitiseReport(report(`<tr><td>One</td></tr>`), false).capture.part.outerHTML).toBe("<tr><td>One</td></tr>");
    for (const odd of [{}, { capture: null }, { capture: { context: 1, part: "x" } }, { page: { url: 4 } }]) expect(sanitiseReport(odd, false)).toEqual(odd);
  });
});
