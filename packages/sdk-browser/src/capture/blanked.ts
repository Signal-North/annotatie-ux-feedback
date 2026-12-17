// The values a report leaves blank, and taking them out wherever else the page repeats them: a title, a
// label, an address, a sentence. Blanking the field alone is not enough.
export const MASK_ATTR = "data-annotatie-mask";

const FIELD_TAGS = new Set(["input", "textarea", "select"]);
const TEXT_INPUT = /^(|text|search|email|tel|url|number|password|date|datetime-local|month|week|time|color|range)$/;
/** Autofill names for sign-in secrets and payment cards. */
const PRIVATE_AUTOFILL = /(^|\s)((current|new)-password|one-time-code|cc-(number|csc|exp|exp-month|exp-year|name))(\s|$)/i;
const MARK = "•••";
/** Shorter values ("no", "12") are part of too many other words to take out of them. */
const SHORTEST = 4;
const MOST = 400;

export const isMaskedLive = (el: Element): boolean => !!el.closest(`[${MASK_ATTR}]`);

/** An editor drawn by the page: in privacy mode its text is a field's text. */
export const isEditor = (el: Element): boolean => {
  const v = el.getAttribute("contenteditable");
  return v !== null && v.toLowerCase() !== "false";
};

/** Should this live field's text be left blank in the copy? */
export function fieldIsMasked(el: Element, privacy: boolean): boolean {
  const tag = el.localName;
  if (!FIELD_TAGS.has(tag)) return false;
  const type = (el.getAttribute("type") || "").toLowerCase();
  if (tag === "input" && (type === "password" || type === "hidden")) return true;
  // A password shown with "show password" is a text field for a moment.
  if (PRIVATE_AUTOFILL.test(el.getAttribute("autocomplete") ?? "") || (tag === "input" && TEXT_INPUT.test(type) && /passw(or)?d/i.test(`${el.getAttribute("name")} ${el.id}`))) return true;
  if (isMaskedLive(el)) return true;
  if (privacy) return tag !== "input" || TEXT_INPUT.test(type);
  return false;
}

export interface Blanked {
  /** For attributes, labels, titles and addresses: every blanked value taken out. */
  fromLabel(text: string): string;
  /** For the page's own sentences: only what was typed into a field the site or the browser marks private. */
  fromText(text: string): string;
  /** Does the page show a private value in this text? (A real screen picture is painted over there.) */
  shownIn(text: string): boolean;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/\s+/g, "\\s+");

function remover(values: Set<string>): RegExp | null {
  const forms = new Set<string>();
  for (const v of Array.from(values).slice(0, MOST)) {
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    try {
      const e = encodeURIComponent(v);
      forms.add(e);
      forms.add(e.replace(/%20/g, "+"));
    } catch {
      // Half a surrogate pair has no encoded form.
    }
  }
  if (!forms.size) return null;
  // Longest first, so a value inside a longer one does not leave the rest of it behind.
  return new RegExp(Array.from(forms).sort((a, b) => b.length - a.length).map(escape).join("|"), "gi");
}

export function blankedValues(doc: Document, privacy: boolean): Blanked {
  const typed = new Set<string>();
  const other = new Set<string>();
  const exact = new Set<string>();
  const add = (set: Set<string>, value: string | null | undefined) => {
    const v = (value ?? "").trim();
    if (!v) return;
    if (v.length < SHORTEST) exact.add(v.toLowerCase());
    else set.add(v);
  };
  const addLines = (set: Set<string>, value: string | null | undefined) => {
    add(set, value);
    if (value?.includes("\n")) value.split("\n").forEach((l) => add(set, l));
  };

  doc.querySelectorAll("input,textarea,select").forEach((el) => {
    if (el.closest("[data-rw]") || !fieldIsMasked(el, privacy)) return;
    const type = (el.getAttribute("type") || "").toLowerCase();
    const priv = fieldIsMasked(el, false) && type !== "hidden"; // private by itself, not only by privacy mode
    if (el.localName === "select") {
      for (const o of Array.from((el as HTMLSelectElement).options)) if (o.selected) [o.textContent, o.value].forEach((v) => add(other, v));
      return;
    }
    const field = el as HTMLInputElement;
    const set = priv && (el.localName === "textarea" || TEXT_INPUT.test(type)) ? typed : other;
    for (const v of [field.value, field.defaultValue, el.getAttribute("value")]) {
      // A hidden field often holds a plain word ("search") that the page uses everywhere; a long value is a key.
      if (type !== "hidden" || (v ?? "").length >= 12) addLines(set, v);
    }
  });
  doc.querySelectorAll(privacy ? `[${MASK_ATTR}],[contenteditable]` : `[${MASK_ATTR}]`).forEach((el) => {
    if (FIELD_TAGS.has(el.localName) || el.closest("[data-rw]") || (!el.hasAttribute(MASK_ATTR) && !isEditor(el))) return;
    const walk = doc.createTreeWalker(el, 4 /* SHOW_TEXT */);
    add(other, el.textContent?.replace(/\s+/g, " "));
    while (walk.nextNode()) add(other, walk.currentNode.nodeValue);
  });

  const everything = remover(new Set([...typed, ...other]));
  const private_ = remover(typed);
  return {
    fromLabel: (t) => (exact.has(t.trim().toLowerCase()) ? "" : everything ? t.replace(everything, MARK) : t),
    fromText: (t) => (private_ ? t.replace(private_, MARK) : t),
    shownIn: (t) => {
      if (!private_) return false;
      private_.lastIndex = 0;
      return private_.test(t);
    },
  };
}
