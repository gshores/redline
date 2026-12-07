import {
  type CodeTransition,
  type Custom3d,
  TRANSITIONS,
  TRANSITION_TYPES,
  type Transition,
  type TransitionType,
  transitionWithDefaults,
} from "./transitions";
import { child, type XmlNode } from "./xml";

// How each transition is written in a slide's XML: <p:transition> as
// ECMA-376 has it, with PowerPoint 2010's p14, 2013's p15 and 2016's p159
// additions. Every element and attribute here is what PowerPoint itself
// wrote when we set each of its transitions and saved.

const NAMESPACES = {
  p14: "http://schemas.microsoft.com/office/powerpoint/2010/main",
  p15: "http://schemas.microsoft.com/office/powerpoint/2012/main",
  p159: "http://schemas.microsoft.com/office/powerpoint/2015/09/main",
};
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
// Where Redline keeps the settings of its own transitions, which PowerPoint
// doesn't read, so its own export and import keep them.
const REDLINE = "urn:redline:transitions";
const REDLINE_EXT = "{6F1B2E5A-6C1E-4F0B-9E57-2B5D1C0A7E31}";

interface Element {
  tag: string;
  attrs: Record<string, string>;
}

// Attributes PowerPoint leaves out when they hold their default.
const DEFAULTS: Record<string, Record<string, string>> = {
  "p:fade": { thruBlk: "0" },
  "p:cut": { thruBlk: "0" },
  "p:push": { dir: "l" },
  "p:wipe": { dir: "l" },
  "p:cover": { dir: "l" },
  "p:pull": { dir: "l" },
  "p:split": { orient: "horz", dir: "out" },
  "p:randomBar": { dir: "horz" },
  "p:blinds": { dir: "horz" },
  "p:checker": { dir: "horz" },
  "p:comb": { dir: "horz" },
  "p:strips": { dir: "lu" },
  "p:zoom": { dir: "out" },
  "p:wheel": { spokes: "4" },
  "p14:vortex": { dir: "l" },
  "p14:ripple": { dir: "center" },
  "p14:glitter": { dir: "l", pattern: "diamond" },
  "p14:prism": { dir: "l", isContent: "0", isInverted: "0" },
  "p14:doors": { dir: "horz" },
  "p14:window": { dir: "horz" },
  "p14:ferris": { dir: "l" },
  "p14:gallery": { dir: "l" },
  "p14:conveyor": { dir: "l" },
  "p14:switch": { dir: "l" },
  "p14:flip": { dir: "l" },
  "p14:pan": { dir: "l" },
  "p14:warp": { dir: "out" },
  "p14:flythrough": { dir: "in", hasBounce: "0" },
  "p14:shred": { pattern: "strip", dir: "in" },
  "p14:reveal": { thruBlk: "0", dir: "l" },
  "p15:prstTrans": { prst: "", invX: "0" },
  "p159:morph": { option: "byObject" },
};

// Defaults PowerPoint writes all the same.
const ALWAYS_WRITTEN = new Set([
  "p14:ferris dir",
  "p14:gallery dir",
  "p14:conveyor dir",
  "p14:switch dir",
  "p14:flip dir",
  "p159:morph option",
]);

const PRISMS: Partial<Record<TransitionType, Record<string, string>>> = {
  cube: {},
  rotate: { isContent: "1" },
  box: { isInverted: "1" },
  orbit: { isContent: "1", isInverted: "1" },
};

const PRESETS: TransitionType[] = [
  "fallOver",
  "drape",
  "curtains",
  "wind",
  "prestige",
  "fracture",
  "crush",
  "peelOff",
  "pageCurlDouble",
  "pageCurlSingle",
  "airplane",
  "origami",
];

// The element for one type and option, leaving out defaults as PowerPoint
// does, or null for "none" and Redline's own, which have none of their own.
function elementFor(type: TransitionType, option: string): Element | null {
  const [first, second] = option.split("-");
  const black = (thruBlk: boolean): Record<string, string> =>
    thruBlk ? { thruBlk: "1" } : {};
  let tag: string;
  let attrs: Record<string, string> = {};
  switch (type) {
    case "none":
    case "custom3d":
    case "code":
      return null;
    case "fade":
    case "cut":
      tag = `p:${type}`;
      attrs = black(option === "black");
      break;
    case "split":
      tag = "p:split";
      attrs = { orient: first, dir: second };
      break;
    case "wheel":
      tag = "p:wheel";
      attrs = { spokes: option };
      break;
    case "wheelReverse":
      // PowerPoint's counterclockwise clock.
      tag = "p14:wheelReverse";
      attrs = { spokes: "1" };
      break;
    case "glitter":
      tag = "p14:glitter";
      attrs = { dir: second, pattern: first };
      break;
    case "shred":
      tag = "p14:shred";
      attrs = { pattern: first, dir: second };
      break;
    case "reveal":
      tag = "p14:reveal";
      attrs = { ...black(first === "black"), dir: second };
      break;
    case "flythrough":
      tag = "p14:flythrough";
      attrs = { dir: first, ...(second ? { hasBounce: "1" } : {}) };
      break;
    case "morph":
      tag = "p159:morph";
      attrs = { option };
      break;
    case "cube":
    case "rotate":
    case "box":
    case "orbit":
      tag = "p14:prism";
      attrs = { dir: option, ...PRISMS[type] };
      break;
    default:
      if (PRESETS.includes(type)) {
        // The first option is the preset's own way; the other mirrors it.
        const flipped =
          option !== "" && option !== TRANSITIONS[type].options[0][0];
        tag = "p15:prstTrans";
        attrs = { prst: type, ...(flipped ? { invX: "1" } : {}) };
      } else {
        const classic = [
          "push",
          "wipe",
          "cover",
          "pull",
          "randomBar",
          "blinds",
          "checker",
          "comb",
          "strips",
          "zoom",
          "dissolve",
          "circle",
          "diamond",
          "plus",
          "wedge",
          "newsflash",
          "random",
        ].includes(type);
        tag = `${classic ? "p" : "p14"}:${type}`;
        if (option) attrs = { dir: option };
      }
  }
  const defaults = DEFAULTS[tag] ?? {};
  for (const [key, value] of Object.entries(attrs))
    if (value === defaults[key] && !ALWAYS_WRITTEN.has(`${tag} ${key}`))
      delete attrs[key];
  return { tag, attrs };
}

const escapeAttr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

function write({ tag, attrs }: Element): string {
  const list = Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${escapeAttr(value)}"`)
    .join("");
  return `<${tag}${list}/>`;
}

// PowerPoint's speeds, which older readers use: fast is 0.5 s or less,
// medium 0.75 s or less, slow anything longer. Fast is the default.
function speed(duration: number): string {
  if (duration <= 500) return "";
  return duration <= 750 ? ' spd="med"' : ' spd="slow"';
}

const escapeText = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Redline's settings, as `<rl:custom3d .../>`, or `<rl:code ...>` with the
// code as its text.
function redlineExt(settings: Custom3d | CodeTransition): string {
  const { source, ...rest } = { source: undefined, ...settings };
  const tag = source === undefined ? "custom3d" : "code";
  const attrs = Object.entries(rest)
    .map(([key, value]) => ` ${key}="${escapeAttr(String(value))}"`)
    .join("");
  const element =
    source === undefined
      ? `<rl:${tag} xmlns:rl="${REDLINE}"${attrs}/>`
      : `<rl:${tag} xmlns:rl="${REDLINE}"${attrs}>${escapeText(source)}</rl:${tag}>`;
  return `<p:extLst><p:ext uri="${REDLINE_EXT}">${element}</p:ext></p:extLst>`;
}

// The slide XML for a transition, to go after <p:clrMapOvr>, or "" for
// none. Like PowerPoint, it's wrapped so a reader that doesn't know the
// newer transitions plays the fallback: the same transition without its
// exact length, or a fade.
export function transitionXml(transition: Transition): string {
  const t = transitionWithDefaults(transition);
  const own = t.custom ?? t.code;
  const type = own ? own.fallback : t.type;
  const option = own ? (TRANSITIONS[type].options[0]?.[0] ?? "") : t.option;
  const element = elementFor(type, option);
  if (!element) return "";
  const ns = element.tag.split(":")[0] as "p" | keyof typeof NAMESPACES;
  const spd = speed(t.duration);
  const ext = own ? redlineExt(own) : "";
  const inner = `${write(element)}${ext}`;
  const p14 = `xmlns:p14="${NAMESPACES.p14}"`;
  const requires = ns === "p" ? "p14" : ns;
  const choice =
    ns === "p" || ns === "p14"
      ? `<mc:Choice ${p14} Requires="p14"><p:transition${spd} p14:dur="${t.duration}">${inner}</p:transition></mc:Choice>`
      : `<mc:Choice xmlns:${ns}="${NAMESPACES[ns]}" Requires="${requires}"><p:transition${spd} ${p14} p14:dur="${t.duration}">${inner}</p:transition></mc:Choice>`;
  const fallback = ns === "p" ? write(element) : "<p:fade/>";
  return `<mc:AlternateContent xmlns:mc="${MC}">${choice}<mc:Fallback><p:transition${spd}>${fallback}</p:transition></mc:Fallback></mc:AlternateContent>`;
}

// Every type and option, and the element each is written as, to read
// elements back by.
const ALL = TRANSITION_TYPES.flatMap((type) =>
  (TRANSITIONS[type].options.length
    ? TRANSITIONS[type].options.map(([token]) => token)
    : [""]
  ).flatMap((option) => {
    const element = elementFor(type, option);
    return element ? [{ type, option, element }] : [];
  }),
);

function same(a: Element, b: Element): boolean {
  if (a.tag !== b.tag) return false;
  const defaults = DEFAULTS[a.tag] ?? {};
  return Object.keys(defaults).every(
    (key) =>
      (a.attrs[key] ?? defaults[key]) === (b.attrs[key] ?? defaults[key]),
  );
}

function durationOf(node: XmlNode): number {
  const dur = Number(node.attrs["p14:dur"]);
  if (node.attrs["p14:dur"] !== undefined && Number.isFinite(dur)) return dur;
  const spd = node.attrs.spd;
  return spd === "slow" ? 1000 : spd === "med" ? 750 : 500;
}

// One of Redline's own transitions from its settings, if it has them.
// transitionWithDefaults checks every value.
function readRedline(node: XmlNode): Transition | null {
  const settings = node.children
    .find((c) => c.name === "p:extLst")
    ?.children.find((c) => c.attrs.uri === REDLINE_EXT)?.children[0];
  const type = settings?.name.split(":").pop();
  if (!settings || (type !== "custom3d" && type !== "code")) return null;
  const { attrs } = settings;
  const duration = durationOf(node);
  return type === "code"
    ? transitionWithDefaults({
        type,
        duration,
        code: { ...attrs, source: settings.text },
      })
    : transitionWithDefaults({
        type,
        duration,
        custom: Object.fromEntries(
          Object.entries(attrs).map(([key, value]) => [
            key,
            key === "fallback" ? value : Number(value),
          ]),
        ),
      });
}

// What one <p:transition> is, or null if it's one Redline doesn't know.
function readTransition(node: XmlNode): Transition | null {
  const own = readRedline(node);
  if (own) return own;
  for (const c of node.children) {
    const found = ALL.find((one) =>
      same({ tag: c.name, attrs: c.attrs }, one.element),
    );
    if (found)
      return transitionWithDefaults({
        type: found.type,
        option: found.option,
        duration: durationOf(node),
      });
  }
  return null;
}

// A slide's transition from its XML root: the newest one Redline knows,
// from PowerPoint's alternatives, or none.
export function slideTransition(slide: XmlNode | undefined): Transition {
  const candidates: XmlNode[] = [];
  for (const c of slide?.children ?? []) {
    if (c.name === "p:transition") candidates.push(c);
    if (c.name !== "mc:AlternateContent") continue;
    for (const alt of c.children) {
      const t = child(alt, "p:transition");
      if (t && (alt.name === "mc:Choice" || alt.name === "mc:Fallback"))
        candidates.push(t);
    }
  }
  for (const node of candidates) {
    const t = readTransition(node);
    if (t) return t;
  }
  return transitionWithDefaults(null);
}
