// capture-design.md §1, §7, §8: the page copy. A detached copy of the settled DOM, made without running
// any of the page's code (elements are created in an inert document, never cloned through their
// constructors): the widget's own nodes left out, computed styles inlined, form values and open state
// frozen, masking applied, images inlined or replaced by labelled boxes, then sanitised.
import { keptValue } from "@annotatie/core/page-copy";
import { blankedValues, type Blanked, fieldIsMasked, isEditor, isMaskedLive, MASK_ATTR } from "./blanked.js";
import { neededDeclarations, ODD_PARENT, setByTag, type TagDefaults } from "./declarations.js";
import { sanitizeTree } from "./sanitize.js";

export { fieldIsMasked, MASK_ATTR } from "./blanked.js";

export const INLINE_IMAGE_LIMIT = 50 * 1024;
export const MASKED_ATTR = "data-annotatie-masked";
export const TARGET_ATTR = "data-annotatie-target";

export interface MaskCounts {
  fields: number;
  elements: number;
}

export interface CloneOptions {
  /** The chosen part (marked `data-annotatie-target`); null for a whole-page report. */
  target?: Element | null;
  /** Privacy mode: every form field's text is left blank. */
  privacy?: boolean;
  /** Inline computed styles (needs a real layout engine; off in unit tests). */
  inlineStyles?: boolean;
  /** Fetches a same-origin image as a data URL if it is small enough; null otherwise. */
  inlineImage?: (url: string) => Promise<string | null>;
}

export interface PageClone {
  doc: Document;
  root: HTMLElement;
  /** The chosen part's copy, if any. */
  target: Element | null;
  masked: MaskCounts;
  /** Takes the blanked values out of anything else sent with the report. */
  blanked: Blanked;
  /** Resolves when images are inlined or replaced. */
  settled: Promise<void>;
}

const PSEUDO_PROPS = [
  "content", "display", "position", "top", "right", "bottom", "left", "width", "height", "min-width", "min-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left", "padding-top", "padding-right", "padding-bottom",
  "padding-left", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "background-color",
  "background-image", "background-size", "background-position", "background-repeat", "color", "font-family",
  "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-transform", "text-decoration",
  "transform", "opacity", "z-index", "box-shadow", "vertical-align", "white-space", "mask-image",
  "-webkit-mask-image", "mask-size", "-webkit-mask-size", "flex-shrink", "inset",
];

const FIELD_TAGS = new Set(["input", "textarea", "select"]);

/** Attributes the browser's own style sheet looks at: an element's defaults are read with these on it. */
const STYLED_BY = ["type", "hidden", "open", "multiple", "size", "rows", "cols", "dir", "align", "valign", "bgcolor", "nowrap", "border", "disabled", "popover"];

interface DefaultsProvider {
  for(el: Element): TagDefaults | null;
  dispose(): void;
}

/** Each kind of element's default computed style, read in an empty same-origin frame. */
function defaultsFrom(doc: Document): DefaultsProvider {
  let frame: HTMLIFrameElement | null = null;
  const cache = new Map<string, TagDefaults>();

  const open = (): Document => {
    if (!frame) {
      frame = doc.createElement("iframe");
      frame.setAttribute("data-rw", "defaults");
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:100px;height:100px;border:0;visibility:hidden";
      doc.documentElement.appendChild(frame);
      try {
        // An empty frame is in quirks mode, whose defaults differ (inputs are border-box); the copy is not.
        const d = frame.contentDocument!;
        d.open();
        d.write("<!doctype html><body></body>");
        d.close();
      } catch {
        // A page that forbids document.write: the quirks defaults are close.
      }
    }
    return frame.contentDocument!;
  };

  return {
    for(live) {
      const ns = live.namespaceURI;
      const tag = live.localName;
      const attrs = STYLED_BY.filter((n) => live.hasAttribute(n)).map((n) => [n, live.getAttribute(n)!] as const);
      if (live.hasAttribute("href")) attrs.push(["href", "#"]); // a link is styled as one wherever it goes
      const key = JSON.stringify([ns, tag, attrs]);
      const known = cache.get(key);
      if (known) return known;
      try {
        const fdoc = open();
        const el = ns && ns !== "http://www.w3.org/1999/xhtml" ? fdoc.createElementNS(ns, tag) : fdoc.createElement(tag);
        for (const [n, v] of attrs) el.setAttribute(n, v);
        const holder = ns === "http://www.w3.org/2000/svg" && tag !== "svg" ? fdoc.createElementNS(ns, "svg") : fdoc.createElement("div");
        holder.appendChild(el);
        fdoc.body.appendChild(holder);
        const view = frame!.contentWindow!;
        const cs = view.getComputedStyle(el);
        const snap = new Map<string, string>();
        for (let i = 0; i < cs.length; i++) snap.set(cs[i]!, cs.getPropertyValue(cs[i]!));
        holder.style.cssText = ODD_PARENT; // not setAttribute, which a strict style-src refuses
        const sets = setByTag(cs, view.getComputedStyle(holder));
        holder.remove();
        const found: TagDefaults = { getPropertyValue: (n) => snap.get(n) ?? "", sets: (n) => sets.has(n) };
        cache.set(key, found);
        return found;
      } catch {
        return null;
      }
    },
    dispose() {
      frame?.remove();
      frame = null;
    },
  };
}

function placeholderBox(copy: Document, label: string, w: number, h: number, display = "inline-block"): HTMLElement {
  const box = copy.createElement("span");
  box.setAttribute("data-annotatie-placeholder", "");
  box.setAttribute("style", `display:${display === "inline" ? "inline-block" : display};box-sizing:border-box;width:${Math.round(w)}px;height:${Math.round(h)}px;border:1px dashed #95a3b4;background:#f3f5f8;color:#495565;font:12px/16px system-ui,sans-serif;padding:4px;overflow:hidden;vertical-align:middle;`);
  box.textContent = label;
  return box;
}

function sameOrigin(url: string, doc: Document): boolean {
  try {
    const u = new URL(url, doc.baseURI);
    return u.origin === (doc.defaultView?.location.origin ?? "") || u.protocol === "blob:" || u.protocol === "data:";
  } catch {
    return false;
  }
}

/** Reads a same-origin image (from the cache when it can) and returns it as a data URL if ≤ 50 KB. */
export async function fetchImageAsDataUrl(url: string, limit = INLINE_IMAGE_LIMIT): Promise<string | null> {
  try {
    if (url.startsWith("data:")) return url.length <= limit * 1.4 ? url : null;
    const res = await fetch(url, { cache: "force-cache", credentials: "same-origin", mode: "same-origin" });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.size > limit || !/^image\//.test(blob.type)) return null;
    return await new Promise<string | null>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/**
 * Makes the page copy. Synchronous up to `settled` (images), so it shows the page exactly as it was when
 * the part was chosen.
 */
export function clonePage(doc: Document, opts: CloneOptions = {}): PageClone {
  const privacy = !!opts.privacy;
  const inlineStyles = opts.inlineStyles ?? true;
  const win = doc.defaultView;
  const copy = doc.implementation.createHTMLDocument("");
  const masked: MaskCounts = { fields: 0, elements: 0 };
  const blanked = blankedValues(doc, privacy);
  /** The words on a box that stands for something left out. */
  const boxLabel = (el: Element, words: string | null, otherwise: string) => (privacy || isMaskedLive(el) || !words ? otherwise : blanked.fromLabel(words) || otherwise);
  const defaults = inlineStyles ? defaultsFrom(doc) : null;
  const pseudoRules: string[] = [];
  const pending: Array<Promise<void>> = [];
  const inlineImage = opts.inlineImage ?? ((u: string) => fetchImageAsDataUrl(u));
  let targetCopy: Element | null = null;
  let pseudoN = 0;

  const styleText = (el: Element, parentCs: CSSStyleDeclaration | null): { text: string; cs: CSSStyleDeclaration | null } => {
    if (!inlineStyles || !win) return { text: "", cs: null };
    const cs = win.getComputedStyle(el);
    const out = neededDeclarations(cs, parentCs, defaults!.for(el), (n) => el.hasAttribute(n));
    return { text: out.join(";"), cs };
  };

  const pseudo = (el: Element, which: "::before" | "::after"): string | null => {
    if (!inlineStyles || !win) return null;
    const ps = win.getComputedStyle(el, which);
    const content = ps.getPropertyValue("content");
    if (!content || content === "none" || content === "normal") return null;
    if (isMaskedLive(el)) return null;
    const decl = PSEUDO_PROPS.map((p) => [p, ps.getPropertyValue(p)] as const)
      .filter(([, v]) => v && v !== "auto" && v !== "none" && v !== "normal")
      .map(([p, v]) => `${p}:${v}`);
    if (!decl.some((d) => d.startsWith("content:"))) decl.unshift(`content:${content}`);
    return blanked.fromLabel(decl.join(";"));
  };

  const copyAttrs = (from: Element, to: Element) => {
    const owner = { tag: from.localName, get: (n: string) => from.getAttribute(n) };
    const strict = privacy || isMaskedLive(from);
    for (const a of Array.from(from.attributes)) {
      try {
        // The node itself, not setAttribute: some browsers refuse there names their own parser allows (`@click`).
        const own = copy.importNode(a, true);
        own.value = keptValue(owner, a.name, a.value, strict);
        to.setAttributeNode(own);
      } catch {
        // An attribute the copy refuses: leave it out.
      }
    }
  };

  const walk = (el: Element, parentCs: CSSStyleDeclaration | null): Node | null => {
    if (el.hasAttribute("data-rw")) return null;
    const tag = el.localName;
    if (tag === "script" || tag === "noscript" || tag === "template" || tag === "link" || tag === "base") return null;
    if (tag === "style" && inlineStyles) return null;
    if (tag === "meta" && el.hasAttribute("http-equiv")) return null;
    const rect = el.getBoundingClientRect();
    // Hidden parts stay in the copy (hidden rows matter to reviewers), with their styles.
    const liveCs = inlineStyles && win ? win.getComputedStyle(el) : null;

    // Frames, objects and media: a sized box naming what was there.
    if (["iframe", "frame", "object", "embed", "video", "audio", "canvas"].includes(tag)) {
      if (tag === "canvas" && !isMaskedLive(el)) {
        try {
          const data = (el as HTMLCanvasElement).toDataURL("image/png");
          if (data.length <= INLINE_IMAGE_LIMIT * 1.4) {
            const img = copy.createElement("img");
            img.setAttribute("src", data);
            img.setAttribute("alt", boxLabel(el, el.getAttribute("aria-label"), ""));
            img.setAttribute("style", `${styleText(el, parentCs).text};width:${rect.width}px;height:${rect.height}px`);
            return img;
          }
        } catch {
          // A tainted canvas: fall through to the box.
        }
      }
      const word = tag === "video" ? "Video" : tag === "audio" ? "Audio" : tag === "canvas" ? "Picture" : "Embedded content";
      const label = boxLabel(el, el.getAttribute("title") || el.getAttribute("aria-label"), word);
      const box = placeholderBox(copy, label, rect.width, rect.height, liveCs?.display);
      return box;
    }

    const ns = el.namespaceURI;
    const out = ns && ns !== "http://www.w3.org/1999/xhtml" ? copy.createElementNS(ns, el.tagName) : copy.createElement(tag);
    copyAttrs(el, out);
    if (inlineStyles) out.removeAttribute("style"); // the computed ones replace it
    out.removeAttribute("inert");
    if (el === opts.target) {
      out.setAttribute(TARGET_ATTR, "");
      targetCopy = out;
    }

    let { text: style, cs } = tag === "head" || tag === "title" || tag === "meta" ? { text: "", cs: null } : styleText(el, parentCs);

    // Masked elements (not fields): their contents are left out, the box keeps its size.
    const masksSelf = (el.hasAttribute(MASK_ATTR) || (privacy && isEditor(el))) && !FIELD_TAGS.has(tag);
    if (masksSelf && !el.parentElement?.closest(`[${MASK_ATTR}]`)) {
      masked.elements++;
      out.setAttribute(MASKED_ATTR, "");
      const hatch = "background:repeating-linear-gradient(45deg,#e5e7eb 0 6px,#ffffff 6px 12px);overflow:hidden";
      out.setAttribute("style", `${style}${style ? ";" : ""}width:${Math.round(rect.width)}px;height:${Math.round(rect.height)}px;box-sizing:border-box;${hatch}`);
      return out;
    }

    // Freeze form state.
    if (tag === "input") {
      const input = el as HTMLInputElement;
      const type = (input.type || "text").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        if (fieldIsMasked(el, privacy)) {
          // Which way it was set is the value.
          out.removeAttribute("checked");
          out.setAttribute("value", "");
          out.setAttribute(MASKED_ATTR, "");
          masked.fields++;
        } else if (input.checked) out.setAttribute("checked", "");
        else out.removeAttribute("checked");
      } else if (type !== "file") {
        if (fieldIsMasked(el, privacy)) {
          out.setAttribute("value", "");
          out.setAttribute(MASKED_ATTR, "");
          if (type !== "hidden" && (input.value || type === "password")) masked.fields++;
        } else out.setAttribute("value", keptValue({ tag, get: (n) => el.getAttribute(n) }, "value", input.value, privacy));
      }
    } else if (tag === "textarea") {
      const ta = el as HTMLTextAreaElement;
      if (fieldIsMasked(el, privacy)) {
        out.textContent = "";
        out.setAttribute(MASKED_ATTR, "");
        if (ta.value) masked.fields++;
      } else out.textContent = ta.value;
      if (style) out.setAttribute("style", style);
      return out;
    } else if (tag === "select") {
      const sel = el as HTMLSelectElement;
      if (fieldIsMasked(el, privacy)) {
        out.setAttribute(MASKED_ATTR, "");
        const o = copy.createElement("option");
        o.setAttribute("selected", "");
        out.appendChild(o);
        masked.fields++;
        if (style) out.setAttribute("style", style);
        return out;
      }
      void sel; // its options carry the frozen choice (below)
    } else if (tag === "datalist" && privacy) {
      return out; // its suggestions are field text
    } else if (tag === "option") {
      if ((el as HTMLOptionElement).selected) out.setAttribute("selected", "");
      else out.removeAttribute("selected");
    } else if (tag === "details") {
      if ((el as HTMLDetailsElement).open) out.setAttribute("open", "");
    } else if (tag === "dialog") {
      if ((el as HTMLDialogElement).open) out.setAttribute("open", "");
    }

    // Images: same-origin and small → inline; anything else → a box labelled by its alt text.
    if (tag === "img") {
      const img = el as HTMLImageElement;
      const src = img.currentSrc || img.src || el.getAttribute("src") || "";
      out.removeAttribute("srcset");
      out.removeAttribute("sizes");
      out.removeAttribute("loading");
      if (!src || !sameOrigin(src, doc) || isMaskedLive(el)) {
        const box = placeholderBox(copy, boxLabel(el, el.getAttribute("alt"), "Image"), rect.width, rect.height, liveCs?.display);
        return box;
      }
      out.setAttribute("src", "");
      const fixed = `${style}${style ? ";" : ""}width:${rect.width}px;height:${rect.height}px`;
      out.setAttribute("style", fixed);
      pending.push(
        inlineImage(src).then((data) => {
          if (data) out.setAttribute("src", data);
          else out.replaceWith(placeholderBox(copy, boxLabel(el, el.getAttribute("alt"), "Image"), rect.width, rect.height, liveCs?.display));
        }),
      );
      return out;
    }
    if (tag === "source") return null;
    if (tag === "image" || tag === "use") {
      for (const a of ["href", "xlink:href"]) {
        const v = el.getAttribute(a);
        if (v && !v.startsWith("#") && !v.startsWith("data:image/")) out.removeAttribute(a);
      }
    }

    // Background images in the inlined style.
    if (style && /url\(/.test(style)) {
      const urls = Array.from(style.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)).map((m) => m[2]!);
      for (const u of urls) {
        if (u.startsWith("data:")) continue;
        if (!sameOrigin(u, doc)) {
          style = style.split(`url("${u}")`).join("none").split(`url(${u})`).join("none");
          continue;
        }
        pending.push(
          inlineImage(new URL(u, doc.baseURI).href).then((data) => {
            const cur = out.getAttribute("style") || "";
            out.setAttribute("style", cur.split(`url("${u}")`).join(data ? `url("${data}")` : "none").split(`url(${u})`).join(data ? `url("${data}")` : "none"));
          }),
        );
      }
    }

    // Pseudo-elements become rules in the copy's own <style>.
    if (inlineStyles && win) {
      const before = pseudo(el, "::before");
      const after = pseudo(el, "::after");
      if (before || after) {
        const cls = `ann-p${pseudoN++}`;
        out.setAttribute("class", `${out.getAttribute("class") || ""} ${cls}`.trim());
        if (before) pseudoRules.push(`.${cls}::before{${before}}`);
        if (after) pseudoRules.push(`.${cls}::after{${after}}`);
      }
    }

    if (style) out.setAttribute("style", style);

    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) {
        const c = walk(child as Element, cs);
        if (c) out.appendChild(c);
      } else if (child.nodeType === 3) {
        out.appendChild(copy.createTextNode(child.nodeValue ?? ""));
      }
    }
    return out;
  };

  const root = walk(doc.documentElement, null) as HTMLElement;
  defaults?.dispose();
  copy.removeChild(copy.documentElement);
  copy.appendChild(root);

  // The copy's own head: charset, a strict CSP, the pseudo-element rules and the marks reviewers see.
  let head = root.querySelector("head");
  if (!head) {
    head = copy.createElement("head");
    root.insertBefore(head, root.firstChild);
  }
  const meta = copy.createElement("meta");
  meta.setAttribute("charset", "utf-8");
  head.insertBefore(meta, head.firstChild);
  const style = copy.createElement("style");
  style.setAttribute("data-annotatie", "");
  style.textContent =
    `[${TARGET_ATTR}]{outline:3px solid #ba0e17 !important;outline-offset:2px}` +
    `input[${MASKED_ATTR}],textarea[${MASKED_ATTR}],select[${MASKED_ATTR}]{background-image:repeating-linear-gradient(45deg,#e5e7eb 0 6px,#ffffff 6px 12px)}` +
    pseudoRules.join("");
  head.appendChild(style);

  sanitizeTree(root);
  takeOut(root, blanked);
  const settled = Promise.all(pending).then(() => undefined);
  return { doc: copy, root, target: targetCopy, masked, blanked, settled };
}

/** Names other parts of the page refer to: only a private field's own value is taken out of these. */
const REFERRED_TO = new Set(["id", "for", "name", "role", "type", "list", "form", "headers"]);

/** Takes the blanked values out of every sentence, label and address in the copy. */
function takeOut(root: Element, blanked: Blanked): void {
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const a of Array.from(el.attributes)) {
      if (!a.value || a.name === "style" || a.name === "class" || a.name.startsWith("data-annotatie")) continue;
      const kept = REFERRED_TO.has(a.name) || a.name.startsWith("aria-") && a.name !== "aria-label" ? blanked.fromText(a.value) : blanked.fromLabel(a.value);
      if (kept !== a.value) a.value = kept;
    }
    const label = /^(title|desc)$/.test(el.localName);
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType !== 3 || !n.nodeValue || el.localName === "style") continue;
      const kept = label ? blanked.fromLabel(n.nodeValue) : blanked.fromText(n.nodeValue);
      if (kept !== n.nodeValue) n.nodeValue = kept;
    }
  }
}

const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

/** The page copy as a standalone HTML document, with a CSP that lets it fetch nothing. */
export function serializeCopy(clone: PageClone): string {
  const head = clone.root.querySelector("head");
  let csp = head?.querySelector('meta[http-equiv="Content-Security-Policy"]');
  if (head && !csp) {
    csp = clone.doc.createElement("meta");
    csp.setAttribute("http-equiv", "Content-Security-Policy");
    csp.setAttribute("content", CSP);
    head.insertBefore(csp, head.firstChild?.nextSibling ?? null);
  }
  return `<!doctype html>\n${clone.root.outerHTML}`;
}

/** A name that HTML and XML both read the same way: no prefix, none of the signs frameworks use (`@`, `:`, `[`). */
const XML_NAME = /^[A-Za-z_][\w.-]*$/;
/** Characters an XML document cannot hold, even escaped: most controls, two non-characters, half a surrogate pair. */
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff\ud800-\udfff]/gu;

/**
 * Makes a tree fit for XML, in place. HTML allows attribute and element names that XML refuses
 * (`x-on:click`, `wire:poll`, `@click`, `<o:p>`), and one of them anywhere makes the browser refuse the
 * whole picture. Nothing drawn depends on such attributes: the styles are already inlined.
 */
function fitForXml(root: HTMLElement): void {
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    for (const a of Array.from(el.attributes)) {
      // A namespaced attribute (xlink:href) is declared by the serialiser; a plain `xmlns` would be written twice.
      if (!a.namespaceURI && (!XML_NAME.test(a.name) || a.name === "xmlns")) el.removeAttributeNode(a);
      // A prefix may not be bound to nothing: an editor's own namespace, its address left out.
      else if (a.name.startsWith("xmlns") && !a.value) el.removeAttributeNode(a);
    }
    if (!XML_NAME.test(el.tagName) && el !== root) {
      const ns = el.namespaceURI;
      const plain = el.ownerDocument.createElementNS(ns, ns === "http://www.w3.org/2000/svg" ? "g" : "span");
      for (const a of Array.from(el.attributes)) plain.setAttributeNS(a.namespaceURI, a.name, a.value);
      plain.append(...Array.from(el.childNodes));
      el.replaceWith(plain);
    }
  }
}

/**
 * The copy as XHTML inside an SVG foreignObject, showing the viewport the reporter saw (C4: the visible
 * part only). Fixed elements stay where they were; the rest moves up by the scroll position. It works on
 * its own copy of the tree: the page copy keeps every attribute.
 */
export function viewportSvg(clone: PageClone, viewport: { width: number; height: number }, scroll: { x: number; y: number }): string {
  const root = clone.root.cloneNode(true) as HTMLElement;
  const own = root.getAttribute("style");
  root.setAttribute("style", `${own ? `${own};` : ""}position:relative;top:${-scroll.y}px;left:${-scroll.x}px;margin:0;overflow:hidden`);
  root.querySelector('head meta[http-equiv="Content-Security-Policy"]')?.remove();
  fitForXml(root);
  const xhtml = new XMLSerializer().serializeToString(root).replace(NOT_XML, "");
  const { width, height } = viewport;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
}
