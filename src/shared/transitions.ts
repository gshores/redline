import type { Slide, SlideElement } from "./deck";

// What plays as a slide comes on. Every type but "custom3d" is one of
// PowerPoint's, with the effect options PowerPoint offers, and exports as
// itself (see transitionXml.ts). "custom3d" is Redline's own: PowerPoint
// can't play it, so it exports as the PowerPoint transition it names.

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
} satisfies Record<string, Info>;

export type TransitionType = keyof typeof TRANSITIONS;
export const TRANSITION_TYPES = Object.keys(TRANSITIONS) as TransitionType[];

// What PowerPoint plays in place of a custom 3D transition.
export const FALLBACK_TYPES = TRANSITION_TYPES.filter(
  (type) => type !== "custom3d" && type !== "none",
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
  fallback: Exclude<TransitionType, "custom3d" | "none">;
}

export interface Transition {
  type: TransitionType;
  // One of the type's option tokens, or "" when it has none.
  option: string;
  // Ms. PowerPoint allows up to 59.99 s.
  duration: number;
  custom?: Custom3d;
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
export const NO_TRANSITION: Transition = {
  type: "none",
  option: "",
  duration: 0,
};

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));

function customWithDefaults(custom: unknown): Custom3d {
  const c = (
    typeof custom === "object" && custom !== null ? custom : {}
  ) as Partial<Record<keyof Custom3d, unknown>>;
  const angle = (value: unknown, fallback: number) =>
    isNumber(value) ? clamp(value, -720, 720) : fallback;
  return {
    rotateX: angle(c.rotateX, DEFAULT_CUSTOM.rotateX),
    rotateY: angle(c.rotateY, DEFAULT_CUSTOM.rotateY),
    rotateZ: angle(c.rotateZ, DEFAULT_CUSTOM.rotateZ),
    depth: isNumber(c.depth)
      ? clamp(c.depth, -2000, 2000)
      : DEFAULT_CUSTOM.depth,
    fallback: (FALLBACK_TYPES as unknown[]).includes(c.fallback)
      ? (c.fallback as Custom3d["fallback"])
      : DEFAULT_CUSTOM.fallback,
  };
}

// A transition as the deck holds it. Anyone can write anything into the
// shared document, and slides made before transitions have none, so
// anything that isn't one reads as no transition, and a bad option or
// length reads as the type's default.
export function transitionWithDefaults(value: unknown): Transition {
  const t = (
    typeof value === "object" && value !== null ? value : {}
  ) as Partial<Record<keyof Transition, unknown>>;
  if (!(TRANSITION_TYPES as unknown[]).includes(t.type)) return NO_TRANSITION;
  const type = t.type as TransitionType;
  if (type === "none") return NO_TRANSITION;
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
  const parts = [label, ...(option ? [option.toLowerCase()] : [])];
  parts.push(`${+(t.duration / 1000).toFixed(2)} s`);
  if (t.custom)
    parts.push(
      `plays as ${TRANSITIONS[t.custom.fallback].label} in PowerPoint`,
    );
  return parts.join(", ");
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
