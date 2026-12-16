// Which of an element's computed styles the page copy has to write down. A value is left out only when the
// copy would come to the same value without it, which is not the same as "equal to the tag's default":
// a default can depend on another property (a border's width on its style, its colour on the text's), on the
// parent (anything inherited), on an attribute (`href`, `type`) or on what is inside (a box's height).

/** Inherited CSS properties: written where they differ from the parent's, or where the browser's own style sets them. */
const INHERITED = new Set([
  "accent-color", "border-collapse", "border-spacing", "caption-side", "clip-rule", "color", "color-interpolation",
  "color-scheme", "cursor", "direction", "empty-cells", "fill", "fill-opacity", "fill-rule", "font-family",
  "font-feature-settings", "font-kerning", "font-language-override", "font-optical-sizing", "font-palette",
  "font-size", "font-size-adjust", "font-stretch", "font-style", "font-synthesis-small-caps", "font-synthesis-style",
  "font-synthesis-weight", "font-variant", "font-variant-ligatures", "font-variant-numeric", "font-variation-settings",
  "font-weight", "hyphenate-character", "hyphenate-limit-chars", "hyphens", "image-orientation", "image-rendering",
  "letter-spacing", "line-break", "line-height", "list-style-image", "list-style-position", "list-style-type",
  "marker-end", "marker-mid", "marker-start", "orphans", "overflow-wrap", "quotes", "ruby-position",
  "shape-rendering", "stroke", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin",
  "stroke-miterlimit", "stroke-opacity", "stroke-width", "tab-size", "text-align", "text-align-last", "text-anchor",
  "text-decoration-skip-ink", "text-emphasis-color", "text-emphasis-position", "text-emphasis-style", "text-indent",
  "text-justify", "text-orientation", "text-rendering", "text-shadow", "text-size-adjust", "text-transform",
  "text-underline-offset", "text-underline-position", "text-wrap-mode", "text-wrap-style", "visibility",
  "white-space", "white-space-collapse", "widows", "word-break", "word-spacing", "word-wrap", "writing-mode",
  "-webkit-border-horizontal-spacing", "-webkit-border-vertical-spacing", "-webkit-font-smoothing",
  "-webkit-line-break", "-webkit-text-fill-color", "-webkit-text-orientation", "-webkit-text-security",
  "-webkit-text-stroke-color", "-webkit-text-stroke-width", "-webkit-writing-mode",
]);

/** Properties never copied: motion, and what only matters to a live page. */
const SKIP = /^(transition|animation|will-change|view-transition|scroll-|overscroll|caret|user-select|-webkit-user|pointer-events|touch-action|content-visibility|contain-intrinsic|interpolate-size)/;

/** A drawn line: its width means nothing without its style, and its colour is the text's unless set. */
const LINE = /^(border-(?:top|right|bottom|left)|outline|column-rule)-(width|color)$/;

export interface Style {
  getPropertyValue(name: string): string;
}

/** What the browser's own style sheet gives an element, before the page's styles. */
export interface TagDefaults extends Style {
  /** True where that style sheet sets an inherited property itself, so the parent's value would not arrive. */
  sets(name: string): boolean;
}

/** Inherited values no browser style sheet uses, to see which ones a tag sets for itself. */
export const ODD_PARENT =
  "color:#010203;font:oblique 300 7px/5px fantasy;font-stretch:condensed;font-kerning:none;letter-spacing:3px;word-spacing:3px;" +
  "cursor:wait;direction:rtl;list-style:square inside;quotes:none;tab-size:3;text-align:right;text-align-last:right;text-indent:3px;" +
  "text-transform:uppercase;text-shadow:1px 1px #010203;text-rendering:optimizeLegibility;visibility:hidden;white-space:pre-line;" +
  "word-break:break-all;overflow-wrap:anywhere;hyphens:none;border-collapse:collapse;border-spacing:3px;caption-side:bottom;" +
  "empty-cells:hide;color-scheme:dark;accent-color:#010203;-webkit-text-fill-color:#010203";

export function setByTag(own: Style, oddParent: Style): Set<string> {
  return new Set(Array.from(INHERITED).filter((n) => own.getPropertyValue(n) !== oddParent.getPropertyValue(n)));
}

/** The `name:value` pairs the copy needs so that it computes to `cs`. */
export function neededDeclarations(
  cs: Style & ArrayLike<string>,
  parent: Style | null,
  def: TagDefaults | null,
  hasAttribute: (name: string) => boolean = () => false,
): string[] {
  const out: string[] = [];
  const inFlexOrGrid = /flex|grid/.test(parent?.getPropertyValue("display") ?? "");

  /** Would leaving this value out still give it, going by the tag's own default? */
  const defaultHolds = (name: string, value: string): boolean => {
    if (!def || def.getPropertyValue(name) !== value) return false;
    const line = LINE.exec(name);
    if (line) {
      const style = cs.getPropertyValue(`${line[1]}-style`);
      if (!style || style === "none") return true;
      // A line the browser itself draws (a plain button's): naming any of it would lose the native look.
      if (def.getPropertyValue(`${line[1]}-style`) !== "none") return true;
      return line[2] === "color" && value === cs.getPropertyValue("color");
    }
    if (name === "text-decoration-color") return cs.getPropertyValue("text-decoration-line") === "none" || value === cs.getPropertyValue("color");
    if (name === "width" || name === "height") return value === "auto"; // the default came from an empty box
    if (name === "min-width" || name === "min-height") return !inFlexOrGrid; // there the default is the content's size
    return true;
  };

  for (let i = 0; i < cs.length; i++) {
    const name = cs[i]!;
    if (name.startsWith("--") || SKIP.test(name)) continue;
    const value = cs.getPropertyValue(name);
    if (!value) continue;
    if (!hasAttribute(name)) { // fill="…" on a shape counts as set by the tag
      if (INHERITED.has(name) && parent) {
        if (value === parent.getPropertyValue(name) && !def?.sets(name)) continue;
      } else if (defaultHolds(name, value)) continue;
    }
    out.push(`${name}:${value}`);
  }
  return out;
}
