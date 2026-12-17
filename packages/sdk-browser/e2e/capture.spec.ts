// The page copy and the picture drawn from it, in a real browser: unit tests have no XML parser, no layout
// and no default styles to check them against. Each page is drawn and compared with a true screenshot of it.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../src/capture");

// Screens smooth text with coloured pixels and a canvas does not: off, so that a difference is a real one.
test.use({ launchOptions: { args: ["--disable-lcd-text"] } });

let bundle = "";

test.beforeAll(async () => {
  const out = await build({
    stdin: { contents: `export * from "./clone.js"; export * from "./render.js"; export * from "./index.js";`, resolveDir: SRC, loader: "ts" },
    bundle: true, write: false, format: "iife", globalName: "cap", target: "es2020",
  });
  bundle = out.outputFiles[0]!.text;
});

type Cap = typeof import("../src/capture/clone.js") & typeof import("../src/capture/render.js") & typeof import("../src/capture/index.js");
declare const cap: Cap;

async function show(page: Page, body: string, css = "") {
  await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title><style>body{font:16px/1.5 Arial,sans-serif}${css}</style></head><body>${body}</body></html>`);
  await page.addScriptTag({ content: bundle });
}

/** Draws the page as the widget does. `fault` is what the browser's XML parser says, or null. */
async function draw(page: Page) {
  return page.evaluate(async () => {
    const clone = cap.clonePage(document);
    await clone.settled;
    const copy = cap.serializeCopy(clone);
    const viewport = { width: innerWidth, height: innerHeight };
    const svg = cap.viewportSvg(clone, viewport, { x: scrollX, y: scrollY });
    const fault = new DOMParser().parseFromString(svg, "image/svg+xml").querySelector("parsererror")?.textContent ?? null;
    const png = fault ? "" : (await cap.drawSvg(svg, viewport, 1)).toDataURL("image/png");
    return { copy, copyAfter: cap.serializeCopy(clone), svg, fault, png };
  });
}

/** Pixels that clearly differ between the drawn picture and a true screenshot. */
async function differing(page: Page, png: string): Promise<number> {
  const real = `data:image/png;base64,${(await page.screenshot({ scale: "css" })).toString("base64")}`;
  return page.evaluate(async ([a, b]) => {
    const read = async (src: string) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = innerWidth;
      c.height = innerHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height).data;
    };
    const [x, y] = [await read(a!), await read(b!)];
    let n = 0;
    for (let i = 0; i < x.length; i += 4) if (Math.max(Math.abs(x[i]! - y[i]!), Math.abs(x[i + 1]! - y[i + 1]!), Math.abs(x[i + 2]! - y[i + 2]!)) > 64) n++;
    return n;
  }, [png, real]);
}

const NAMES = ["x-on:click", "wire:poll.15s", "@click", ":class", "v-on:click", "(click)", "[value]", "#ref", "*ngif", "{name}", "1st", "a:b:c", "&amp", "é:x", "xmlns", "xmlns:wire"];

for (const name of NAMES) {
  test(`an attribute named ${name} does not stop the picture, and its name stays in the page copy`, async ({ page }) => {
    await show(page, `<button ${name}="open = true">Account</button>`);
    const { copy, copyAfter, fault, png } = await draw(page);
    expect(fault).toBeNull();
    expect(copy).toContain(`${name}=""`);
    expect(copy).not.toContain("open = true");
    expect(copyAfter).toBe(copy);
    expect(await differing(page, png)).toBeLessThan(10);
  });
}

test("a drawing saved by an editor, with a namespace of its own, is drawn", async ({ page }) => {
  await show(page, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:ed="http://editor.test/ns" ed:name="x" width="40" height="40"><rect width="40" height="40" fill="#0a0"/></svg>`);
  await page.evaluate(() => {
    const svg = document.querySelector("svg")!;
    svg.setAttributeNS("http://www.w3.org/2000/xmlns/", "xmlns:own", "http://editor.test/own");
  });
  const { fault, png } = await draw(page);
  expect(fault).toBeNull();
  expect(await differing(page, png)).toBeLessThan(10);
});

test("an element name and characters XML refuses do not stop the picture", async ({ page }) => {
  await show(page, `<p>Pasted <o:p style="color:red">from Word</o:p> <span id="t"></span></p><svg width="20" height="20" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><defs><rect id="r" width="20" height="20"/></defs><use xlink:href="#r"/></svg>`);
  await page.evaluate(() => {
    document.getElementById("t")!.textContent = "a\u0001b\u000cc\ud800d";
    document.getElementById("t")!.title = "e\u0002f";
  });
  const { copy, fault, svg } = await draw(page);
  expect(fault).toBeNull();
  expect(copy).toContain("<o:p");
  expect(svg).toContain("from Word");
});

const PAGES: Record<string, [body: string, css?: string]> = {
  "border: 0 solid draws no border": [`<h1>Title</h1><p>One</p><ul><li>two</li></ul><button>three</button>`, `*,::before,::after{box-sizing:border-box;border:0 solid}`],
  "real borders, outlines and column rules are kept": [
    `<p>One</p><div>a<br>b<br>c<br>d</div>`,
    `*{border:0 solid}p{border:2px solid #c00;border-left-width:8px;outline:4px solid #00c;margin:20px}div{columns:2;column-rule:6px solid #080}`,
  ],
  "a black border on coloured text stays black": [`<p>Red text</p>`, `p{color:#e00;border:6px solid #000;text-decoration:underline #000 4px}`],
  "links, headings, buttons and fields that take the page's font and colour": [
    `<h1>Heading</h1><p><a href="/x">A link</a></p><button>Button</button> <input value="typed"> <input type="checkbox">`,
    `*{margin:0;padding:0;border:0 solid;box-sizing:border-box}a{color:inherit;text-decoration:inherit}h1{font-size:inherit;font-weight:inherit}button,input{font:inherit;color:inherit;background:#eee}input:not([type=checkbox]){padding:10px;width:200px}`,
  ],
  "wrapping turned back on inside a nowrap parent": [`<div><p>one two three four five six</p></div>`, `div{white-space:nowrap;width:90px}p{white-space:normal}`],
  "a nested list without markers": [`<ul><li>one<ul><li>two</li></ul></li></ul>`, `ul{list-style:none}`],
  "a closed box with contents, and a squeezed flex item": [
    `<div class="shut"><p>hidden text</p></div><div class="row"><span>longwordlongword</span><i>b</i></div>`,
    `.shut{height:0;overflow:hidden}.row{display:flex;width:80px}span{min-width:0;overflow:hidden}`,
  ],
  "shapes coloured by the page's own styles": [
    `<svg width="60" height="60"><rect width="30" height="30" fill="#0a0"/><circle cx="45" cy="45" r="12"/></svg>`,
    `svg{fill:#e00}rect{fill:#00c}circle{fill:#000}`,
  ],
};

for (const [name, [body, css]] of Object.entries(PAGES)) {
  test(`the picture matches the page: ${name}`, async ({ page }) => {
    await show(page, body, css);
    const { fault, png } = await draw(page);
    expect(fault).toBeNull();
    expect(await differing(page, png)).toBeLessThan(10);
  });
}

test("a page with a strict style policy is drawn as it is", async ({ page }) => {
  await page.route("http://strict.test/", (r) =>
    r.fulfill({
      contentType: "text/html",
      headers: { "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'nonce-a'; img-src data:" },
      body: `<!doctype html><html><head><title>Strict</title><style nonce="a">*{border:0 solid}h1{font-size:inherit}</style></head><body><h1>Strict</h1><p>One</p></body></html>`,
    }),
  );
  await page.goto("http://strict.test/");
  await page.evaluate(bundle);
  const { fault, copy, png } = await draw(page);
  expect(fault).toBeNull();
  expect(copy).toContain("border-top-width:0px");
  expect(await differing(page, png)).toBeLessThan(10);
});

test("fields stay blank, frames and closed shadow roots stay out, and a long page is drawn", async ({ page }) => {
  const rows = Array.from({ length: 1500 }, (_, i) => `<tr wire:key="r${i}"><td>Row ${i}</td><td><a href="/r/${i}" x-on:click="go">open</a></td></tr>`).join("");
  await show(page, `<form><input id="pw" type="password" x-model="pw"><input id="iban" data-annotatie-mask wire:model="iban"></form>
    <div id="host">light</div><iframe srcdoc="<p>inside the frame</p>" width="200" height="40"></iframe><table>${rows}</table>`);
  await page.evaluate(() => {
    (document.getElementById("pw") as HTMLInputElement).value = "hunter2-fixture";
    (document.getElementById("iban") as HTMLInputElement).value = "GB00 FIXT 1234";
    document.getElementById("host")!.attachShadow({ mode: "closed" }).innerHTML = "<b>in the closed root</b>";
  });
  const { copy, svg, fault, png } = await draw(page);
  expect(fault).toBeNull();
  expect(png).toMatch(/^data:image\/png/);
  for (const secret of ["hunter2-fixture", "GB00 FIXT 1234", "inside the frame", "in the closed root"]) {
    expect(copy).not.toContain(secret);
    expect(svg).not.toContain(secret);
  }
  expect(svg).toContain("Row 1499");
});

for (const privacy of [false, true]) {
  test(`a whole report carries no blanked value, with privacy mode ${privacy ? "on" : "off"}`, async ({ page }) => {
    const S = "QX77-Fixture";
    await page.route("http://host.test/**", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><title>Register ${S}</title><style>.tag::before{content:attr(data-ref)}input{border:1px solid #888}</style></head>
          <body><main wire:snapshot='{"ref":"${S}"}' x-data="{ref:'${S}'}" style="--ref:'${S}'"><h1>Officials register</h1>
          <section id="sec" aria-label="For ${S}"><label>Reference <input id="ref" data-annotatie-mask @input="save('${S}')" placeholder="${S}" value="${S}"></label>
          <input type="password" value="${S}"><input type="hidden" value="${S}-hidden"><input type="radio" data-annotatie-mask checked>
          <span class="tag" data-ref="${S}" style="--ref:${S}">tag</span><p id="echo">Saved ${S} just now</p><canvas data-annotatie-mask width="40" height="20"></canvas>
          <svg width="80" height="20"><title>${S}</title><text x="0" y="14">${S}</text></svg><button wire:click="go('${S}')">Export</button></section></main></body></html>`,
      }),
    );
    await page.goto(`http://host.test/register?ref=${S}&token=tok-Fixture&page=2`);
    await page.evaluate(`${bundle};window.cap = cap`);
    const sent = await page.evaluate(async (privacy) => {
      const job = new cap.CaptureJob(document, { target: document.getElementById("sec"), privacy });
      await job.shotDone;
      const clone = cap.clonePage(document, { target: null, privacy });
      const svg = cap.viewportSvg(clone, { width: innerWidth, height: innerHeight }, { x: 0, y: 0 });
      return { copy: job.htmlText ?? "", svg, record: JSON.stringify({ context: job.context, part: job.part }), stage: job.shotStage, files: Object.keys(job.files()).sort() };
    }, privacy);
    expect(sent.stage).toBe("ready");
    expect(sent.files).toEqual(privacy ? [] : ["closeup", "html", "page", "pageMarked"]);
    for (const where of ["copy", "svg", "record"] as const) for (const s of [S, "tok-Fixture"]) expect(sent[where], `${s} in ${where}`).not.toContain(s);
    if (!privacy) for (const kept of ["Officials register", "wire:snapshot", "Export", "just now"]) expect(sent.copy).toContain(kept);
  });
}

test("a real screen picture is painted over wherever the page shows a private value", async ({ page }) => {
  await show(page, `<input data-annotatie-mask value="QX77-Fixture"><p id="echo">Saved QX77-Fixture just now</p><p id="other">Another line</p>`);
  const [echo, covered] = await page.evaluate(() => {
    const r = document.getElementById("echo")!.getBoundingClientRect();
    return [r.top, cap.maskedBoxes(document, false).map((b) => b.y)];
  });
  expect(covered).toHaveLength(2);
  expect(Math.abs(covered[1]! - echo)).toBeLessThan(8);
});

test("a drawing that fails says why, without anything from the page", async ({ page }) => {
  await show(page, `<p>ellis@example.test</p>`);
  const said: string[] = [];
  page.on("console", (m) => said.push(m.text()));
  const notes = await page.evaluate(async () => {
    const serialize = XMLSerializer.prototype.serializeToString;
    XMLSerializer.prototype.serializeToString = function (n) {
      return serialize.call(this, n).replace("<p", `<p @click="ellis@example.test"`);
    };
    const job = new cap.CaptureJob(document, { target: null, privacy: false });
    await job.shotDone;
    return job.context.notes;
  });
  expect(notes).toEqual([expect.stringMatching(/^The screenshot could not be drawn: the page copy is not valid XML \(line \d+, column \d+\)\.$/)]);
  expect(said).toEqual([`[annotatie] ${notes![0]}`]);
});
