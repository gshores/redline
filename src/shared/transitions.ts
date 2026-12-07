import type { Slide, SlideElement } from "./deck";

// What plays as a slide comes on. Every type but "custom3d" and "letters" is
// one of PowerPoint's, with the effect options PowerPoint offers, and
// exports as itself (see transitionXml.ts). Those two are Redline's own:
// PowerPoint can't play them, so each exports as the PowerPoint transition
// it names.

type Group = "Subtle" | "Exciting" | "Dynamic content" | "Redline only";

// [the option's token, what the editor calls it]. The first is the default.
type Options = readonly (readonly [string, string])[];

interface Info {
  label: string;
  group: Group;
  options: Options;
  // PowerPoint's default length, in ms.
  duration: number;
}

// The four sides name where the new slide comes from; the token is the
// way it moves, as PowerPoint writes it.
const SIDES: Options = [
  ["l", "From right"],
  ["u", "From bottom"],
  ["r", "From left"],
  ["d", "From top"],
];
const EIGHT: Options = [
  ...SIDES,
  ["lu", "From bottom right"],
  ["ru", "From bottom left"],
  ["ld", "From top right"],
  ["rd", "From top left"],
];
const CORNERS: Options = EIGHT.slice(4);
const LEFT_RIGHT: Options = [
  ["l", "Left"],
  ["r", "Right"],
];
const RIGHT_LEFT: Options = [
  ["r", "Right"],
  ["l", "Left"],
];
const ACROSS: Options = [
  ["horz", "Horizontal"],
  ["vert", "Vertical"],
];
const SPOKES: Options = [
  ["1", "1 spoke"],
  ["2", "2 spokes"],
  ["3", "3 spokes"],
  ["4", "4 spokes"],
  ["8", "8 spokes"],
];
const NONE: Options = [];

const info = (
  label: string,
  group: Group,
  options: Options,
  duration: number,
): Info => ({ label, group, options, duration });

export const TRANSITIONS = {
  none: info("None", "Subtle", NONE, 0),
  morph: info(
    "Morph",
    "Subtle",
    [
      ["byObject", "Objects"],
      ["byWord", "Words"],
      ["byChar", "Characters"],
    ],
    2000,
  ),
  fade: info(
    "Fade",
    "Subtle",
    [
      ["smooth", "Smoothly"],
      ["black", "Through black"],
    ],
    700,
  ),
  push: info("Push", "Subtle", SIDES, 1000),
  wipe: info("Wipe", "Subtle", SIDES, 1000),
  split: info(
    "Split",
    "Subtle",
    [
      ["vert-out", "Vertical out"],
      ["vert-in", "Vertical in"],
      ["horz-out", "Horizontal out"],
      ["horz-in", "Horizontal in"],
    ],
    1500,
  ),
  reveal: info(
    "Reveal",
    "Subtle",
    [
      ["smooth-l", "Smoothly from right"],
      ["smooth-r", "Smoothly from left"],
      ["black-l", "Through black from right"],
      ["black-r", "Through black from left"],
    ],
    2000,
  ),
  cut: info(
    "Cut",
    "Subtle",
    [
      ["plain", "Plain"],
      ["black", "Through black"],
    ],
    0,
  ),
  randomBar: info("Random bars", "Subtle", ACROSS, 1000),
  circle: info("Shape: circle", "Subtle", NONE, 2000),
  diamond: info("Shape: diamond", "Subtle", NONE, 2000),
  plus: info("Shape: plus", "Subtle", NONE, 2000),
  zoom: info(
    "Shape: box",
    "Subtle",
    [
      ["out", "Out"],
      ["in", "In"],
    ],
    2000,
  ),
  pull: info("Uncover", "Subtle", EIGHT, 1000),
  cover: info("Cover", "Subtle", EIGHT, 1000),
  flash: info("Flash", "Subtle", NONE, 1000),
  strips: info("Strips", "Subtle", CORNERS, 1000),
  wedge: info("Wedge", "Subtle", NONE, 1000),
  wheel: info("Wheel", "Subtle", SPOKES, 1000),
  newsflash: info("Newsflash", "Subtle", NONE, 1000),
  fallOver: info("Fall over", "Exciting", LEFT_RIGHT, 2000),
  drape: info("Drape", "Exciting", LEFT_RIGHT, 2000),
  curtains: info("Curtains", "Exciting", NONE, 2000),
  wind: info("Wind", "Exciting", RIGHT_LEFT, 2000),
  prestige: info("Prestige", "Exciting", NONE, 2000),
  fracture: info("Fracture", "Exciting", NONE, 2000),
  crush: info("Crush", "Exciting", NONE, 2000),
  peelOff: info("Peel off", "Exciting", LEFT_RIGHT, 1000),
  pageCurlDouble: info("Page curl", "Exciting", LEFT_RIGHT, 1000),
  pageCurlSingle: info("Page curl, single", "Exciting", LEFT_RIGHT, 1000),
  airplane: info("Airplane", "Exciting", RIGHT_LEFT, 2000),
  origami: info("Origami", "Exciting", RIGHT_LEFT, 2000),
  dissolve: info("Dissolve", "Exciting", NONE, 1200),
  checker: info("Checkerboard", "Exciting", ACROSS, 1500),
  blinds: info("Blinds", "Exciting", ACROSS, 1500),
  wheelReverse: info("Clock, counterclockwise", "Exciting", NONE, 2000),
  ripple: info(
    "Ripple",
    "Exciting",
    [
      ["center", "Center"],
      ["lu", "From bottom right"],
      ["ru", "From bottom left"],
      ["ld", "From top right"],
      ["rd", "From top left"],
    ],
    1400,
  ),
  honeycomb: info("Honeycomb", "Exciting", NONE, 3000),
  glitter: info(
    "Glitter",
    "Exciting",
    [
      ["diamond-l", "Diamonds from right"],
      ["diamond-u", "Diamonds from bottom"],
      ["diamond-r", "Diamonds from left"],
      ["diamond-d", "Diamonds from top"],
      ["hexagon-l", "Hexagons from right"],
      ["hexagon-u", "Hexagons from bottom"],
      ["hexagon-r", "Hexagons from left"],
      ["hexagon-d", "Hexagons from top"],
    ],
    2000,
  ),
  vortex: info("Vortex", "Exciting", SIDES, 3000),
  shred: info(
    "Shred",
    "Exciting",
    [
      ["strip-in", "Strips in"],
      ["strip-out", "Strips out"],
      ["rectangle-in", "Particles in"],
      ["rectangle-out", "Particles out"],
    ],
    2000,
  ),
  switch: info("Switch", "Exciting", RIGHT_LEFT, 1250),
  flip: info("Flip", "Exciting", RIGHT_LEFT, 1250),
  gallery: info("Gallery", "Exciting", RIGHT_LEFT, 1600),
  cube: info("Cube", "Exciting", SIDES, 1250),
  doors: info(
    "Doors",
    "Exciting",
    [
      ["vert", "Vertical"],
      ["horz", "Horizontal"],
    ],
    1400,
  ),
  box: info("Box", "Exciting", SIDES, 1600),
  comb: info("Comb", "Exciting", ACROSS, 1000),
  warp: info(
    "Zoom",
    "Exciting",
    [
      ["in", "In"],
      ["out", "Out"],
    ],
    1600,
  ),
  random: info("Random", "Exciting", NONE, 2000),
  pan: info("Pan", "Dynamic content", SIDES, 1000),
  ferris: info("Ferris wheel", "Dynamic content", RIGHT_LEFT, 2000),
  conveyor: info("Conveyor", "Dynamic content", RIGHT_LEFT, 1250),
  rotate: info("Rotate", "Dynamic content", SIDES, 1250),
  window: info(
    "Window",
    "Dynamic content",
    [
      ["vert", "Vertical"],
      ["horz", "Horizontal"],
    ],
    1250,
  ),
  orbit: info("Orbit", "Dynamic content", SIDES, 1250),
  flythrough: info(
    "Fly through",
    "Dynamic content",
    [
      ["in", "In"],
      ["out", "Out"],
      ["in-bounce", "In with bounce"],
      ["out-bounce", "Out with bounce"],
    ],
    1000,
  ),
  custom3d: info("Custom 3D", "Redline only", NONE, 1500),
  letters: info("3D letters", "Redline only", NONE, 3700),
} satisfies Record<string, Info>;

export type TransitionType = keyof typeof TRANSITIONS;
export const TRANSITION_TYPES = Object.keys(TRANSITIONS) as TransitionType[];

// What PowerPoint plays in place of one of Redline's own transitions.
export type Fallback = Exclude<TransitionType, "custom3d" | "letters" | "none">;
export const FALLBACK_TYPES = TRANSITION_TYPES.filter(
  (type): type is Fallback =>
    type !== "custom3d" && type !== "letters" && type !== "none",
);

// The pose a custom 3D transition brings the new slide in from; the old
// slide leaves to the mirror of it.
export interface Custom3d {
  // Degrees.
  rotateX: number;
  rotateY: number;
  rotateZ: number;
  // Px toward the viewer; negative is away.
  depth: number;
  // What PowerPoint plays instead, with its default option.
  fallback: Fallback;
}

// The old slide crumples into tiles that tumble together into solid 3D
// letters spelling a word, the word turns, then it bursts and the tiles
// unfold into the new slide.
export interface Letters {
  // Up to 12 characters; "" spells the first word of the deck's title.
  text: string;
  // Hex colors the letters take in turn; none takes them from the slides.
  colors: string[];
  // How deep the letters are, in px of the 960 px slide.
  depth: number;
  // Each tile's edge, in px of the 960 px slide.
  tile: number;
  // Each phase's length, in ms.
  crumple: number;
  hold: number;
  expand: number;
  // What PowerPoint plays instead, with its default option.
  fallback: Fallback;
}

export interface Transition {
  type: TransitionType;
  // One of the type's option tokens, or "" when it has none.
  option: string;
  // Ms. PowerPoint allows up to 59.99 s.
  duration: number;
  custom?: Custom3d;
  letters?: Letters;
}

export const MAX_DURATION = 59_990;
// Turns 90° on Y, like a page in a book, and PowerPoint flips instead.
export const DEFAULT_CUSTOM: Custom3d = {
  rotateX: 0,
  rotateY: -90,
  rotateZ: 0,
  depth: -200,
  fallback: "flip",
};
export const DEFAULT_LETTERS: Letters = {
  text: "",
  colors: [],
  depth: 60,
  tile: 24,
  crumple: 1400,
  hold: 900,
  expand: 1400,
  fallback: "crush",
};
export const MAX_LETTERS = 12;
// Each phase, so the three together stay under PowerPoint's limit.
export const MAX_PHASE = 19_990;
export const NO_TRANSITION: Transition = {
  type: "none",
  option: "",
  duration: 0,
};

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

function fields<T>(value: unknown) {
  return (typeof value === "object" && value !== null ? value : {}) as Partial<
    Record<keyof T, unknown>
  >;
}

const fallbackOr = (value: unknown, fallback: Fallback): Fallback =>
  (FALLBACK_TYPES as unknown[]).includes(value)
    ? (value as Fallback)
    : fallback;

function customWithDefaults(custom: unknown): Custom3d {
  const c = fields<Custom3d>(custom);
  const angle = (value: unknown, fallback: number) =>
    isNumber(value) ? clamp(value, -720, 720) : fallback;
  return {
    rotateX: angle(c.rotateX, DEFAULT_CUSTOM.rotateX),
    rotateY: angle(c.rotateY, DEFAULT_CUSTOM.rotateY),
    rotateZ: angle(c.rotateZ, DEFAULT_CUSTOM.rotateZ),
    depth: isNumber(c.depth)
      ? clamp(c.depth, -2000, 2000)
      : DEFAULT_CUSTOM.depth,
    fallback: fallbackOr(c.fallback, DEFAULT_CUSTOM.fallback),
  };
}

// Control characters can't go in the exported XML, and spaces would only
// leave gaps in the word.
function letterText(text: unknown): string {
  if (typeof text !== "string") return DEFAULT_LETTERS.text;
  return [...text.replace(/[\p{C}\s]/gu, "")].slice(0, MAX_LETTERS).join("");
}

function lettersWithDefaults(letters: unknown): Letters {
  const l = fields<Letters>(letters);
  const number = (key: keyof Letters, min: number, max: number) => {
    const value = l[key];
    return isNumber(value)
      ? Math.round(clamp(value, min, max))
      : (DEFAULT_LETTERS[key] as number);
  };
  return {
    text: letterText(l.text),
    colors: Array.isArray(l.colors)
      ? l.colors
          .filter(
            (c): c is string =>
              typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
          )
          .slice(0, MAX_LETTERS)
      : DEFAULT_LETTERS.colors,
    depth: number("depth", 0, 200),
    tile: number("tile", 12, 80),
    crumple: number("crumple", 0, MAX_PHASE),
    hold: number("hold", 0, MAX_PHASE),
    expand: number("expand", 0, MAX_PHASE),
    fallback: fallbackOr(l.fallback, DEFAULT_LETTERS.fallback),
  };
}

// A transition as the deck holds it. Anyone can write anything into the
// shared document, and slides made before transitions have none, so
// anything that isn't one reads as no transition, and a bad option or
// length reads as the type's default.
export function transitionWithDefaults(value: unknown): Transition {
  const t = fields<Transition>(value);
  if (!(TRANSITION_TYPES as unknown[]).includes(t.type)) return NO_TRANSITION;
  const type = t.type as TransitionType;
  if (type === "none") return NO_TRANSITION;
  if (type === "letters") {
    // Its length is its phases'.
    const letters = lettersWithDefaults(t.letters);
    const duration = letters.crumple + letters.hold + letters.expand;
    return { type, option: "", duration, letters };
  }
  const { options, duration } = TRANSITIONS[type];
  const option = options.some(([token]) => token === t.option)
    ? (t.option as string)
    : (options[0]?.[0] ?? "");
  return {
    type,
    option,
    duration: isNumber(t.duration)
      ? Math.round(clamp(t.duration, 0, MAX_DURATION))
      : duration,
    ...(type === "custom3d" ? { custom: customWithDefaults(t.custom) } : {}),
  };
}

// A new transition of this type with PowerPoint's defaults.
export function defaultTransition(type: TransitionType): Transition {
  return transitionWithDefaults({ type });
}

export function sameTransition(a: Transition, b: Transition): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// "Cube, from left, 1.25 s", for lists and the review panel.
export function describeTransition(t: Transition): string {
  if (t.type === "none") return "None";
  const { label, options } = TRANSITIONS[t.type];
  const option = options.find(([token]) => token === t.option)?.[1];
  const word = t.letters?.text ? ` "${t.letters.text}"` : "";
  const parts = [label + word, ...(option ? [option.toLowerCase()] : [])];
  parts.push(`${+(t.duration / 1000).toFixed(2)} s`);
  const fallback = t.custom?.fallback ?? t.letters?.fallback;
  if (fallback)
    parts.push(`plays as ${TRANSITIONS[fallback].label} in PowerPoint`);
  return parts.join(", ");
}

// The word a letters transition spells when it names none: the first word
// of the deck's title, the first text on the first slide.
export function deckWord(slides: Slide[]): string {
  const title = slides[0]?.elements.find(
    (el) => el.type === "text" && el.text.trim(),
  );
  const word = (title?.text.trim().split(/\s+/)[0] ?? "").replace(
    /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,
    "",
  );
  return letterText(word) || "REDLINE";
}

// Morph pairs a box on one slide with one on the next: two with the same
// name, or else two of the same type and text, the way PowerPoint matches
// what's left unnamed. Each box is in one pair at most.
export function morphPairs(
  from: Slide,
  to: Slide,
): [SlideElement, SlideElement][] {
  const pairs: [SlideElement, SlideElement][] = [];
  const used = new Set<string>();
  const onlyName = (slide: Slide, name: string) =>
    slide.elements.filter((el) => el.name === name).length === 1;
  for (const a of from.elements) {
    if (!a.name || !onlyName(from, a.name)) continue;
    const b = to.elements.find((el) => el.name === a.name);
    if (b && onlyName(to, a.name)) {
      pairs.push([a, b]);
      used.add(a.id).add(b.id);
    }
  }
  for (const a of from.elements) {
    if (used.has(a.id) || a.name) continue;
    const b = to.elements.find(
      (el) =>
        !used.has(el.id) &&
        !el.name &&
        el.type === a.type &&
        el.text === a.text,
    );
    if (b) {
      pairs.push([a, b]);
      used.add(a.id).add(b.id);
    }
  }
  return pairs;
}
