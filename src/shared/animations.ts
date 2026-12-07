import type { Slide, SlideElement } from "./deck";

// Each slide has an ordered list of animation steps, like PowerPoint's
// Animation Pane: each brings one box in, draws the eye to it, takes it
// out, or moves it along a path. Every effect is one of PowerPoint's and
// exports as itself (see animationXml.ts).

export type EffectClass = "entrance" | "emphasis" | "exit" | "path";

// [the option's token, what the editor calls it]. The first is the default.
type Options = readonly (readonly [string, string])[];

interface Info {
  label: string;
  class: EffectClass;
  options: Options;
  // PowerPoint's default length, in ms.
  duration: number;
}

const NONE: Options = [];
const sides = (verb: "From" | "To"): Options => [
  ["bottom", `${verb} bottom`],
  ["left", `${verb} left`],
  ["right", `${verb} right`],
  ["top", `${verb} top`],
  ["bottom-left", `${verb} bottom-left`],
  ["top-left", `${verb} top-left`],
  ["bottom-right", `${verb} bottom-right`],
  ["top-right", `${verb} top-right`],
];
const wipeSides = (verb: "From" | "To"): Options => sides(verb).slice(0, 4);
const FLOAT: Options = [
  ["up", "Up"],
  ["down", "Down"],
];
const SPLIT: Options = [
  ["vertical-in", "Vertical in"],
  ["vertical-out", "Vertical out"],
  ["horizontal-in", "Horizontal in"],
  ["horizontal-out", "Horizontal out"],
];
const SHAPE: Options = [
  ["circle-in", "Circle, in"],
  ["circle-out", "Circle, out"],
  ["box-in", "Box, in"],
  ["box-out", "Box, out"],
  ["diamond-in", "Diamond, in"],
  ["diamond-out", "Diamond, out"],
  ["plus-in", "Plus, in"],
  ["plus-out", "Plus, out"],
];
const SPOKES: Options = [
  ["1", "1 spoke"],
  ["2", "2 spokes"],
  ["3", "3 spokes"],
  ["4", "4 spokes"],
  ["8", "8 spokes"],
];
const BARS: Options = [
  ["horizontal", "Horizontal"],
  ["vertical", "Vertical"],
];
const DIRECTIONS: Options = [
  ["down", "Down"],
  ["up", "Up"],
  ["left", "Left"],
  ["right", "Right"],
];

const info = (
  label: string,
  cls: EffectClass,
  options: Options,
  duration: number,
): Info => ({ label, class: cls, options, duration });

// PowerPoint's own Animations gallery, in its order.
export const EFFECTS = {
  appear: info("Appear", "entrance", NONE, 0),
  fade: info("Fade", "entrance", NONE, 500),
  flyIn: info("Fly In", "entrance", sides("From"), 500),
  floatIn: info("Float In", "entrance", FLOAT, 1000),
  split: info("Split", "entrance", SPLIT, 500),
  wipe: info("Wipe", "entrance", wipeSides("From"), 500),
  shape: info("Shape", "entrance", SHAPE, 2000),
  wheel: info("Wheel", "entrance", SPOKES, 2000),
  randomBars: info("Random Bars", "entrance", BARS, 500),
  growTurn: info("Grow & Turn", "entrance", NONE, 1000),
  zoom: info("Zoom", "entrance", NONE, 500),
  swivel: info("Swivel", "entrance", NONE, 2000),
  bounce: info("Bounce", "entrance", NONE, 2000),

  pulse: info("Pulse", "emphasis", NONE, 500),
  colorPulse: info("Color Pulse", "emphasis", NONE, 500),
  teeter: info("Teeter", "emphasis", NONE, 1000),
  spin: info(
    "Spin",
    "emphasis",
    [
      ["360", "Full spin"],
      ["180", "Half spin"],
      ["90", "Quarter spin"],
      ["720", "Two spins"],
      ["-360", "Full spin, counterclockwise"],
      ["-180", "Half spin, counterclockwise"],
      ["-90", "Quarter spin, counterclockwise"],
      ["-720", "Two spins, counterclockwise"],
    ],
    2000,
  ),
  growShrink: info(
    "Grow/Shrink",
    "emphasis",
    [
      ["150", "Larger"],
      ["50", "Smaller"],
      ["400", "Huge"],
      ["25", "Tiny"],
    ],
    2000,
  ),
  transparency: info(
    "Transparency",
    "emphasis",
    [
      ["50", "50%"],
      ["25", "25%"],
      ["75", "75%"],
      ["100", "100%"],
    ],
    500,
  ),

  disappear: info("Disappear", "exit", NONE, 0),
  fadeOut: info("Fade", "exit", NONE, 500),
  flyOut: info("Fly Out", "exit", sides("To"), 500),
  floatOut: info("Float Out", "exit", FLOAT, 1000),
  splitOut: info("Split", "exit", SPLIT, 500),
  wipeOut: info("Wipe", "exit", wipeSides("From"), 500),
  shapeOut: info("Shape", "exit", SHAPE, 2000),
  wheelOut: info("Wheel", "exit", SPOKES, 2000),
  randomBarsOut: info("Random Bars", "exit", BARS, 500),
  shrinkTurn: info("Shrink & Turn", "exit", NONE, 1000),
  zoomOut: info("Zoom", "exit", NONE, 500),
  swivelOut: info("Swivel", "exit", NONE, 2000),
  bounceOut: info("Bounce", "exit", NONE, 2000),

  lines: info("Lines", "path", DIRECTIONS, 2000),
  arcs: info("Arcs", "path", DIRECTIONS, 2000),
  customPath: info("Custom Path", "path", NONE, 2000),
} satisfies Record<string, Info>;

export type EffectType = keyof typeof EFFECTS;
export const EFFECT_TYPES = Object.keys(EFFECTS) as EffectType[];

// The entrance each exit plays backward, and back.
export const MIRRORS: Partial<Record<EffectType, EffectType>> = {
  appear: "disappear",
  fade: "fadeOut",
  flyIn: "flyOut",
  floatIn: "floatOut",
  split: "splitOut",
  wipe: "wipeOut",
  shape: "shapeOut",
  wheel: "wheelOut",
  randomBars: "randomBarsOut",
  growTurn: "shrinkTurn",
  zoom: "zoomOut",
  swivel: "swivelOut",
  bounce: "bounceOut",
};
export const ENTRANCE_OF = Object.fromEntries(
  Object.entries(MIRRORS).map(([a, b]) => [b, a]),
) as Partial<Record<EffectType, EffectType>>;

export type Trigger = "onClick" | "withPrevious" | "afterPrevious";
export const TRIGGERS: Trigger[] = ["onClick", "withPrevious", "afterPrevious"];
export const TRIGGER_LABELS: Record<Trigger, string> = {
  onClick: "On click",
  withPrevious: "With previous",
  afterPrevious: "After previous",
};

export interface AnimationStep {
  // Stable while the step is reordered or edited.
  id: string;
  elementId: string;
  effect: EffectType;
  // One of the effect's option tokens, or "" when it has none.
  option: string;
  trigger: Trigger;
  // Ms after the step would start.
  delay: number;
  // Ms.
  duration: number;
  // Text comes in, out or moves one paragraph at a time, each starting
  // the way the step does.
  byParagraph: boolean;
  // For colorPulse: the color the box flashes.
  color?: string;
  // For customPath: points in px from where the box is, from [0, 0].
  path?: [number, number][];
}

export const MAX_STEPS = 200;
export const MAX_TIME = 59_990;
export const MAX_PATH_POINTS = 50;
// PowerPoint's accent 2, the color it pulses to unless told otherwise.
export const PULSE_COLOR = "#ed7d31";

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));
const time = (value: unknown, fallback: number) =>
  isNumber(value) ? Math.round(clamp(value, 0, MAX_TIME)) : fallback;

function pathWithDefaults(value: unknown): [number, number][] {
  const points = (Array.isArray(value) ? value : [])
    .filter(
      (p): p is [number, number] =>
        Array.isArray(p) && isNumber(p[0]) && isNumber(p[1]),
    )
    .slice(0, MAX_PATH_POINTS)
    .map(([x, y]): [number, number] => [
      Math.round(clamp(x, -2000, 2000)),
      Math.round(clamp(y, -2000, 2000)),
    ]);
  if (points.length === 0 || points[0][0] !== 0 || points[0][1] !== 0)
    points.unshift([0, 0]);
  return points.length > 1
    ? points
    : [
        [0, 0],
        [0, 100],
      ];
}

// A step as the deck holds it. Anyone can write anything into the shared
// document, so a step that isn't one is dropped, and a bad option or time
// reads as the effect's default.
export function stepWithDefaults(
  value: unknown,
  i: number,
): AnimationStep | null {
  const s = (
    typeof value === "object" && value !== null ? value : {}
  ) as Partial<Record<keyof AnimationStep, unknown>>;
  if (!(EFFECT_TYPES as unknown[]).includes(s.effect)) return null;
  if (typeof s.elementId !== "string" || !s.elementId) return null;
  const effect = s.effect as EffectType;
  const { options, duration } = EFFECTS[effect];
  return {
    id: typeof s.id === "string" && s.id ? s.id : `step${i + 1}`,
    elementId: s.elementId,
    effect,
    option: options.some(([token]) => token === s.option)
      ? (s.option as string)
      : (options[0]?.[0] ?? ""),
    trigger: (TRIGGERS as unknown[]).includes(s.trigger)
      ? (s.trigger as Trigger)
      : "onClick",
    delay: time(s.delay, 0),
    duration: time(s.duration, duration),
    byParagraph: s.byParagraph === true && EFFECTS[effect].class !== "path",
    ...(effect === "colorPulse"
      ? {
          color:
            typeof s.color === "string" && /^#[0-9a-f]{6}$/i.test(s.color)
              ? s.color.toLowerCase()
              : PULSE_COLOR,
        }
      : {}),
    ...(effect === "customPath" ? { path: pathWithDefaults(s.path) } : {}),
  };
}

// Slides made before animations have none.
export function animationsWithDefaults(value: unknown): AnimationStep[] {
  const steps = (Array.isArray(value) ? value : [])
    .slice(0, MAX_STEPS)
    .map(stepWithDefaults)
    .filter((s): s is AnimationStep => s !== null);
  // Ids must be unique for the pane to tell steps apart.
  const seen = new Set<string>();
  return steps.map((s, i) => {
    const id = seen.has(s.id) ? `step${i + 1}-${s.id}` : s.id;
    seen.add(id);
    return id === s.id ? s : { ...s, id };
  });
}

export function sameAnimations(a: AnimationStep[], b: AnimationStep[]) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// A new step of this effect with PowerPoint's defaults.
export function defaultStep(
  id: string,
  elementId: string,
  effect: EffectType,
): AnimationStep {
  return stepWithDefaults({ id, elementId, effect }, 0)!;
}

const seconds = (ms: number) => `${+(ms / 1000).toFixed(2)} s`;

export function effectLabel(step: Pick<AnimationStep, "effect" | "option">) {
  const { label, options } = EFFECTS[step.effect];
  const option = options.find(([token]) => token === step.option)?.[1];
  return option ? `${label} (${option.toLowerCase()})` : label;
}

// "Fly In (from left) on click, 0.5 s", for lists and the review panel.
export function describeStep(step: AnimationStep): string {
  const parts = [
    `${EFFECTS[step.effect].class === "exit" ? "Exit: " : ""}${effectLabel(step)}`,
    TRIGGER_LABELS[step.trigger].toLowerCase(),
  ];
  if (step.delay) parts.push(`after ${seconds(step.delay)}`);
  parts.push(seconds(step.duration));
  if (step.byParagraph) parts.push("by paragraph");
  return parts.join(", ");
}

export function describeAnimations(steps: AnimationStep[]): string {
  if (steps.length === 0) return "No animations";
  const clicks = steps.filter((s) => s.trigger === "onClick").length;
  return `${steps.length} animation${steps.length === 1 ? "" : "s"}, ${clicks} click${clicks === 1 ? "" : "s"}`;
}

// The paragraphs a box's text has, as layoutText and the export count them.
export function paragraphCount(el: SlideElement | undefined): number {
  return el?.text ? el.text.split("\n").length : 0;
}

// One piece of a step on the timeline: the whole box, or one paragraph of
// its text when the step goes by paragraph.
export interface Part {
  step: number;
  elementId: string;
  // null for the whole box. Paragraph 0 brings the box's shape with it.
  paragraph: number | null;
  trigger: Trigger;
  // Ms from the start of its click.
  start: number;
  end: number;
}

// The steps that play on one click, or before the first click for steps
// that start with or after the slide.
export interface Click {
  parts: Part[];
  // Ms until the last part ends.
  duration: number;
  // Whether it waits for a click; only the first can't.
  onClick: boolean;
}

// Splits a by-paragraph step into its paragraphs: the first starts the way
// the step does; the rest each take another click if it's on click, and
// otherwise follow on, as PowerPoint plays them.
function partsOf(slide: Slide): Omit<Part, "start" | "end">[] {
  return slide.animations.flatMap((step, i): Omit<Part, "start" | "end">[] => {
    const el = slide.elements.find((e) => e.id === step.elementId);
    const count = step.byParagraph ? paragraphCount(el) : 0;
    if (count < 2)
      return [
        {
          step: i,
          elementId: step.elementId,
          paragraph: null,
          trigger: step.trigger,
        },
      ];
    return Array.from({ length: count }, (_, k) => ({
      step: i,
      elementId: step.elementId,
      paragraph: k,
      trigger:
        k === 0 || step.trigger === "onClick"
          ? step.trigger
          : ("afterPrevious" as const),
    }));
  });
}

// When every part plays, grouped by click. "With previous" starts with the
// part before it; "after previous" starts when everything so far in the
// click has ended; each then waits its own delay.
export function timeline(slide: Slide): Click[] {
  const clicks: Click[] = [];
  let groupStart = 0;
  for (const part of partsOf(slide)) {
    const step = slide.animations[part.step];
    let click = clicks[clicks.length - 1];
    if (!click || part.trigger === "onClick") {
      click = { parts: [], duration: 0, onClick: part.trigger === "onClick" };
      clicks.push(click);
      groupStart = 0;
    } else if (part.trigger === "afterPrevious") groupStart = click.duration;
    const start = groupStart + step.delay;
    const end = start + step.duration;
    click.parts.push({ ...part, start, end });
    click.duration = Math.max(click.duration, end);
  }
  return clicks;
}

// The number PowerPoint badges a step with: the click it starts on,
// counting from 1, or 0 for steps before the first click. A step that goes
// a paragraph at a time on click takes a click per paragraph.
export function clickNumbers(slide: Slide): number[] {
  const clicks = timeline(slide);
  const first = clicks[0]?.onClick ? 1 : 0;
  const numbers: number[] = [];
  clicks.forEach((click, i) => {
    for (const part of click.parts) numbers[part.step] ??= i + first;
  });
  return numbers;
}
