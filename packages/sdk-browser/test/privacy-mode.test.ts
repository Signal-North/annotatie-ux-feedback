// @vitest-environment happy-dom
// @vitest-environment-options { "url": "https://host.example.test/register?q=typed-Fixture&page=2", "settings": { "disableIframePageLoading": true, "disableCSSFileLoading": true, "disableJavaScriptFileLoading": true, "disableJavaScriptEvaluation": true } }
// A site in privacy mode sends no picture and no page copy, and of the chosen part only what finds it again.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildAnchor, findAnchor } from "../src/anchor.js";
import { CaptureJob } from "../src/capture/index.js";

beforeEach(() => {
  document.head.innerHTML = "<title>Register</title>";
  document.body.innerHTML = `<main id="m"><h1>Officials</h1><section aria-label="Details for Ellis"><table><tr><td>Ellis Varnholt</td><td class="amount">Owes 40</td></tr></table>
    <button aria-label="Remove Ellis">Remove Ellis</button><button>Save</button></section></main>`;
});

describe("a report from a site in privacy mode", () => {
  it("takes and holds no picture and no page copy", async () => {
    const drawn = vi.spyOn(XMLSerializer.prototype, "serializeToString");
    const iframes = vi.spyOn(document.documentElement, "appendChild");
    const job = new CaptureJob(document, { target: document.querySelector(".amount"), privacy: true });
    await job.shotDone;
    expect(job.sendsCapture).toBe(false);
    expect(job.files()).toEqual({});
    expect([job.html, job.htmlText, job.shot]).toEqual([null, null, null]);
    expect(job.context).toMatchObject({ method: "none", privacyMode: true });
    expect(drawn).not.toHaveBeenCalled();
    expect(iframes).not.toHaveBeenCalled();
    expect(await job.useScreen(() => {}, () => {})).toBe(false);
  });

  it.each([".amount", "button", "section", "h1"])("sends no words of the chosen part (%s), and still finds it", (sel) => {
    const el = document.querySelector(sel)!;
    const job = new CaptureJob(document, { target: el, privacy: true });
    const anchor = buildAnchor(el, undefined, true);
    const sent = JSON.stringify({ part: job.part, context: job.context, anchor });
    for (const word of ["Ellis", "Varnholt", "Owes", "Remove", "Officials", "typed-Fixture"]) expect(sent).not.toContain(word);
    expect(Object.keys(job.part!).sort()).toEqual(expect.arrayContaining(["box", "label", "selector"]));
    for (const k of ["text", "name", "outerHTML", "ancestors", "styles"]) expect(job.part).not.toHaveProperty(k);
    expect(findAnchor(anchor)).toBe(el);
  });

  it("does not pin another part when the part has gone", () => {
    const anchor = buildAnchor(document.querySelector("button")!, undefined, true);
    document.body.innerHTML = `<main id="m"><p>New page</p><footer><button></button></footer></main>`;
    expect(findAnchor(anchor)).toBeNull();
  });
});

describe("a report from any other site", () => {
  it("carries its capture as before", () => {
    const job = new CaptureJob(document, { target: document.querySelector(".amount"), privacy: false });
    expect(job.sendsCapture).toBe(true);
    expect(job.context).not.toHaveProperty("privacyMode");
    expect(job.part).toMatchObject({ text: "Owes 40" });
  });
});
