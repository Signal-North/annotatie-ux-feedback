// What an attribute of a page may carry into a report. The widget applies it as it copies the page, and
// the API again when the copy arrives, so a copy made by an older widget is held to the same rules.
// Names stay (they say how the page is built); values go when they can hold the page's data.

/** Frameworks' own attributes: state, bindings and inline code (`x-data`, `wire:click`, `v-model`, `hx-vals`). */
const FRAMEWORK = /^(data-)?(x|v|ng|wire|livewire|hx|up|unpoly|turbo|alpine|vue|svelte|react|ember|astro|inertia)-/;
/** Attributes that hand a component its data. */
const STATE = /^(data-)?(.+-)?(props?|page|params?|payload|store|model|snapshot|effects|initial|initial-.+|options|opts|config|settings|json|context|vals?|value|values)$/;
const PLAIN_NAME = /^[a-z_][\w.-]*$/i;
/** XML's own, written with a colon. */
const XML_OWN = /^(xmlns(:[\w-]+)?|xlink:[a-z]+|xml:(lang|space))$/;
/** A value that is an object or a list, plain or percent-encoded. */
const STRUCTURED = /^\s*(\{\s*(["'}]|[\w$]+\s*:)|\[\s*([[{"'\]]|-?\d)|%7b%22|%5b(%7b|%22))/i;
/** Never data, and their values often start with a bracket or are needed to draw the page. */
const DRAWN = new Set(["class", "style", "id", "d", "points", "transform", "viewbox", "value"]);

const ADDRESSES = new Set(["href", "xlink:href", "src", "action", "formaction", "cite", "poster", "data", "background"]);
/** Parts of an address that stand for a sign-in, a permission or a secret. */
const SENSITIVE_PARAM = /(^|[_.-])(token|code|password|passwd|pwd|pass|secret|key|apikey|signature|sig|hmac|hash|auth|jwt|session|sid|otp|nonce|credential|ticket|state)$|^x-amz-/i;

const META_KEPT = /^(viewport|theme-color|color-scheme|description|generator|application-name|robots)$/i;
const BUTTON = /^(button|submit|reset)$/i;

/** In privacy mode only these keep their values. */
const PRIVACY_KEPT = new Set(
  (
    "id class style role type name for lang dir hidden open checked selected disabled readonly required multiple tabindex charset " +
    "colspan rowspan scope headers align valign bgcolor nowrap border width height size rows cols maxlength start reversed " +
    "href src action method target rel data-testid data-test data-cy data-state data-theme " +
    "aria-atomic aria-busy aria-checked aria-colcount aria-colindex aria-colspan aria-controls aria-current aria-describedby " +
    "aria-disabled aria-expanded aria-haspopup aria-hidden aria-invalid aria-labelledby aria-level aria-live aria-modal " +
    "aria-multiselectable aria-orientation aria-owns aria-pressed aria-readonly aria-required aria-rowcount aria-rowindex " +
    "aria-rowspan aria-selected aria-sort " +
    "xmlns xmlns:xlink xlink:href viewbox preserveaspectratio d points x y x1 x2 y1 y2 cx cy r rx ry dx dy fx fy offset transform " +
    "gradientunits gradienttransform spreadmethod patternunits patterntransform clippathunits maskunits clip-path clip-rule mask " +
    "fill fill-opacity fill-rule stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit " +
    "stroke-opacity stroke-width opacity stop-color stop-opacity color font-family font-size font-weight text-anchor " +
    "dominant-baseline alignment-baseline vector-effect marker-start marker-mid marker-end refx refy orient markerwidth markerheight"
  ).split(" "),
);

/** `--name: value` in a style: the page's own variables, already worked out in the styles the copy has. */
const CUSTOM_PROPERTY = /(^|;)\s*--[\w-]+\s*:(?:"[^"]*"|'[^']*'|[^;"'])*(?=;|$)/g;

function cleanParams(params: string, privacy: boolean): string {
  return params
    .split("&")
    .map((p) => {
      const eq = p.indexOf("=");
      // A lone word is a flag; in privacy mode it may as well be a value.
      if (eq < 0) return privacy ? "" : p;
      let name = p.slice(0, eq);
      try {
        name = decodeURIComponent(name);
      } catch {
        // Not valid percent-encoding: judged as written.
      }
      return privacy || SENSITIVE_PARAM.test(name.replace(/\[\w*\]$/, "")) ? p.slice(0, eq + 1) : p;
    })
    .join("&");
}

/**
 * An address without what it may carry: the values of sign-in and permission parameters, a user name and
 * password, and in privacy mode every parameter's value. The path stays: it says which page it was.
 */
export function cleanAddress(url: string, privacy = false): string {
  if (/^\s*data:/i.test(url)) return url;
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  let hash = hashAt < 0 ? "" : url.slice(hashAt + 1);
  const queryAt = beforeHash.indexOf("?");
  const base = (queryAt < 0 ? beforeHash : beforeHash.slice(0, queryAt)).replace(/^([a-z][a-z\d+.-]*:)?\/\/[^/@]*@/i, "$1//");
  const query = queryAt < 0 ? "" : `?${cleanParams(beforeHash.slice(queryAt + 1), privacy)}`;
  // "#/list?token=…" and "#access_token=…" carry parameters; "#section" does not.
  const inHash = hash.indexOf("?");
  if (inHash >= 0) hash = `${hash.slice(0, inHash)}?${cleanParams(hash.slice(inHash + 1), privacy)}`;
  else if (hash.includes("=")) hash = cleanParams(hash, privacy);
  return base + query + (hashAt < 0 ? "" : `#${hash}`);
}

/** What every screen says where a picture or a page copy would be. */
export const NO_CAPTURE_WORDS = "This site sends no pictures or page copies.";

/** A part's label without the page's words: "button “Save”" is a "button". For sites in privacy mode. */
export function kindOnly(label: string): string {
  const kind = label.split("“")[0]!.trim();
  return /^[a-z]+( [a-z]+){0,2}$/.test(kind) ? kind : "part";
}

/** A selector without steps that quote a label of the page. */
export const wordlessSelector = (selector: string): string => selector.replace(/\[aria-label="(?:\\.|[^"\\])*"\]/g, "");

export interface AttributeOwner {
  /** Lower case. */
  tag: string;
  get(name: string): string | null;
}

/** The value this attribute may keep: the same, a shorter one, or "" with only its name left. */
export function keptValue(owner: AttributeOwner, attribute: string, value: string, privacy = false): string {
  if (!value) return value;
  const name = attribute.toLowerCase();
  if (name.startsWith("data-annotatie")) return value;
  if (!PLAIN_NAME.test(name) && !XML_OWN.test(name)) return ""; // `@click`, `:value`, `wire:model`, `[value]`
  if (name.startsWith("xmlns")) return /^http:\/\/www\.w3\.org\/[\w/.-]+$/.test(value) ? value : "";
  if (name === "value") {
    const type = (owner.get("type") ?? "").toLowerCase();
    if (owner.tag === "input") {
      if (type === "hidden" || type === "password") return "";
      return privacy && !BUTTON.test(type) ? "" : value;
    }
    return privacy || owner.tag.includes("-") ? "" : value;
  }
  if (name === "style") return value.includes("--") ? value.replace(CUSTOM_PROPERTY, "").replace(/^[;\s]+/, "") : value;
  if (owner.tag === "meta" && name === "content") return META_KEPT.test(owner.get("name") ?? "") ? value : "";
  if (FRAMEWORK.test(name) || (STATE.test(name) && !DRAWN.has(name))) return "";
  if (!DRAWN.has(name) && STRUCTURED.test(value)) return "";
  if (privacy && !PRIVACY_KEPT.has(name)) return "";
  return ADDRESSES.has(name) ? cleanAddress(value, privacy) : value;
}
