import { z } from "zod";
import {
  FALLBACK_TYPES,
  MAX_CODE_NAME,
  MAX_DURATION,
  MAX_SOURCE,
  TRANSITION_TYPES,
  TRANSITIONS,
  type TransitionType,
  transitionWithDefaults,
} from "../shared/transitions";

// What agents read about transitions, and how what they send becomes one.

export const MORPH =
  'Morph animates every box that is on both this slide and the one before from how it was to how it is: position, size, rotation, fill, text and border color, text size and transparency. Boxes only on the slide before fade out and new ones fade in. Boxes pair up by `name` (used once on each slide); unnamed boxes pair when they are the same type with the same text. To design a Morph, propose a change set: add_slide with a `ref` right after the slide, add_box edits that copy its boxes with the same names and new x/y/w/h/rotation/colors, and a set_transition edit with the ref and type morph. Name the boxes on the slide before with update_box edits in the same set if they have no names. Several such slides make a sequence, and an in-between slide makes a two-step move. The export names paired boxes "!!name" so PowerPoint pairs the same boxes.';

export const CUSTOM_3D =
  "custom3d is Redline's own: the new slide swings in from the pose in `custom` (rotateX, rotateY, rotateZ in degrees, depth in px toward the viewer) and the old one leaves to the mirror of it. PowerPoint can't play custom transitions, so the exported file plays `custom.fallback`, a PowerPoint transition (flip unless you say), instead; Redline's own import reads the custom settings back.";

export const CODE = `code is a transition you write from scratch, in JavaScript, when no ready-made one does what you want: tiles that crumple into 3D letters, a slide that burns away, anything you can draw. \`code.source\` must define \`function frame(t, scene)\`, called once per display frame as t goes from 0 to 1 over \`duration\` ms (the last call has t = 1), and may define \`function setup(scene)\`, called once before. \`scene\` has canvas (an OffscreenCanvas the size of the slide on screen: call getContext("2d") or getContext("webgl2") once, in setup or on the first frame, and keep it on scene), width and height (its size in pixels), from and to (ImageBitmaps of the old and new slides at that size; from is null before the first slide), duration (ms) and seed (a number to seed your own random numbers so it plays the same way each time). Draw the whole canvas every frame, starting from black. When it ends, the new slide shows as it is, so end with \`to\` drawn whole. It runs in a worker inside a sandbox: no DOM, no network, no access to the deck; system fonts work with fillText, so you can draw a word offscreen and sample its letters. At most ${MAX_SOURCE} characters, and keep each frame quick (a few thousand drawImage calls is fine at 60 fps). A person plays it before accepting; if it throws or stops drawing, the slide says so and the new slide comes on. Name it in \`code.name\`, like "Crumple into letters". PowerPoint can't play code, so the exported file plays \`code.fallback\` (fade unless you say) instead; Redline's own import reads the code back.`;

// A small whole example of a code transition, for agents to start from.
const CODE_EXAMPLE = `function frame(t, scene) {
  const g = (scene.g ??= scene.canvas.getContext("2d"));
  const { width: w, height: h, from, to } = scene;
  g.fillStyle = "#000";
  g.fillRect(0, 0, w, h);
  // Twelve strips turn over one after another, the new slide on their backs.
  const strips = 12;
  const sw = w / strips;
  for (let i = 0; i < strips; i++) {
    const k = Math.min(1, Math.max(0, t * 1.6 - i * 0.05));
    const turn = Math.cos(Math.PI * k);
    const image = turn > 0 ? from : to;
    if (!image) continue;
    g.save();
    g.translate((i + 0.5) * sw, 0);
    g.scale(Math.max(Math.abs(turn), 0.001), 1);
    g.drawImage(image, i * sw, 0, sw, h, -sw / 2, 0, sw, h);
    g.restore();
  }
}`;

// Worked examples of propose_slide_transition's arguments, past the deck,
// summary and slide id every call has.
export const TRANSITION_EXAMPLES = [
  {
    does: "Push the new slide in from the right over 1 s.",
    args: { type: "push", option: "from right", duration: 1000 },
  },
  {
    does: "A transition written from scratch: strips of the old slide turn over one by one to show the new one. PowerPoint plays Blinds instead.",
    args: {
      type: "code",
      duration: 1600,
      code: {
        name: "Turning strips",
        source: CODE_EXAMPLE,
        fallback: "blinds",
      },
    },
  },
  {
    does: "Swing the new slide in like a page turning on Y; PowerPoint plays Cube.",
    args: {
      type: "custom3d",
      custom: { rotateY: -90, depth: -200, fallback: "cube" },
    },
  },
];

export const transitionExamples = () =>
  TRANSITION_EXAMPLES.map(
    ({ does, args }) => `${does} ${JSON.stringify(args)}`,
  ).join(" ");

const transitionType = z
  .enum(TRANSITION_TYPES as [TransitionType, ...TransitionType[]])
  .describe(
    "A PowerPoint transition, or none, or Redline's own custom3d, or code: one you write from scratch. list_transitions has each type's effect options and default length.",
  );

const fallbackType = z.enum(
  FALLBACK_TYPES as [TransitionType, ...TransitionType[]],
);

export const transitionFields = {
  type: transitionType,
  option: z
    .string()
    .optional()
    .describe(
      'One of the type\'s effect options from list_transitions, by its name ("from right") or its code ("l"). Leave out for the first.',
    ),
  duration: z
    .number()
    .min(0)
    .max(MAX_DURATION)
    .optional()
    .describe("Length in ms. Leave out for PowerPoint's default for the type."),
  custom: z
    .strictObject({
      rotateX: z.number().min(-720).max(720).optional(),
      rotateY: z.number().min(-720).max(720).optional(),
      rotateZ: z.number().min(-720).max(720).optional(),
      depth: z.number().min(-2000).max(2000).optional(),
      fallback: fallbackType.optional(),
    })
    .optional()
    .describe("Only for custom3d. " + CUSTOM_3D),
  code: z
    .strictObject({
      name: z.string().min(1).max(MAX_CODE_NAME),
      source: z.string().min(1).max(MAX_SOURCE),
      fallback: fallbackType.optional(),
    })
    .optional()
    .describe("Only for code, and needed for it. " + CODE),
};
type TransitionInput = z.infer<z.ZodObject<typeof transitionFields>>;

// What's wrong with a code transition's source that can be told without
// running it, which only a person's browser does, in a sandbox.
function codeProblem(source: string): string | null {
  try {
    // Compiles it to find syntax errors; nothing in it runs.
    new Function(source);
  } catch (error) {
    return `code.source doesn't parse: ${(error as Error).message}`;
  }
  return /\bfunction\s+frame\s*\(|\b(?:const|let|var)\s+frame\s*=/.test(source)
    ? null
    : "code.source must define function frame(t, scene).";
}

// The transition an agent asked for, or why it can't be one.
export function transitionFrom(input: TransitionInput) {
  const { options } = TRANSITIONS[input.type];
  const option = input.option === undefined ? undefined : optionCode(input);
  if (option === null)
    return options.length
      ? `${input.type} has no option "${input.option}". Use one of: ${options.map(([code, label]) => `"${label.toLowerCase()}" ("${code}")`).join(", ")}.`
      : `${input.type} has no options.`;
  if (input.custom && input.type !== "custom3d")
    return "Only custom3d takes `custom`.";
  if (input.code && input.type !== "code") return "Only code takes `code`.";
  if (input.type === "code") {
    if (!input.code) return "code needs `code`: its name and source.";
    const problem = codeProblem(input.code.source);
    if (problem) return problem;
  }
  return transitionWithDefaults({ ...input, option });
}

// PowerPoint's codes name the way the slide moves, so "l" is Push from the
// right. Agents read that backwards, so an option can be given by name.
function optionCode({ type, option = "" }: TransitionInput): string | null {
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const { options } = TRANSITIONS[type];
  const found =
    options.find(([code]) => code === option) ??
    options.find(([, label]) => key(label) === key(option));
  return found ? found[0] : null;
}
