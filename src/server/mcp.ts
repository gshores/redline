import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import * as Y from "yjs";
import { z } from "zod";
import {
  type Deck,
  elementVersion,
  findSlide,
  LINES,
  readDeck,
  SHAPES,
  type Slide,
  shownSlides,
  slideToJSON,
  withDefaults,
  slidesArray,
} from "../shared/deck";
import { type LintIssue, lintDeck } from "../shared/lint";
import {
  type AgentLook,
  LISTEN_REFRESH_MS,
  type OnRequest,
} from "../shared/presence";
import {
  addProposal,
  type Agent,
  type ProposedChange,
  chainVersions,
  changeSetProblem,
  deckFinder,
  listProposals,
  onSlide,
  partialResult,
  opsOf,
  proposalChain,
  type ProposalOp,
  getProposal,
  type Proposal,
  reviseProposal,
  staleReason,
} from "../shared/proposals";
import {
  BASELINE,
  layoutText,
  LINE_HEIGHT,
  LIST_INDENT,
  renderSlideSvg,
  TEXT_PADDING,
} from "../shared/render";
import { newBoxId, proposedDeck, touchedSlides } from "../shared/preview";
import {
  type AgentRequest,
  cantWorkOn,
  claimRequest,
  finishRequest,
  isFor,
  listRequests,
  getRequest,
} from "../shared/requests";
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
import { IMAGE_SRC } from "./images";
import {
  ANIMATIONS_GUIDE,
  animationFrames,
  animationsField,
  animationsFrom,
  atField,
  listAnimations,
  transitionFrames,
} from "./mcpAnimations";
import { type AgentToken, findAgent, type NoteUse } from "./tokens";

export interface DeckSource {
  withDeck<T>(deckId: string, fn: (doc: Y.Doc) => T): Promise<T>;
  // Every deck withDeck can open.
  deckIds(): string[];
  // Shows people in the editor where an agent is looking. Never a deck change.
  showAgent(
    deckId: string,
    tokenId: string,
    agent: Agent,
    look: AgentLook,
  ): void;
}

const deckId = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/)
  .default("demo")
  .describe('Deck id, from the editor URL (?deck=...). Defaults to "demo".');

// Every proposal stays in the deck file for good, so text that size is
// loaded and synced to everyone each time the deck opens.
export const MAX_SUMMARY = 500;
// Far more than a slide holds.
export const MAX_TEXT = 10_000;

const summaryField = z
  .string()
  .min(1)
  .max(MAX_SUMMARY)
  .describe("One line telling the reviewer what this edit does and why.");

const revisesField = z
  .string()
  .optional()
  .describe(
    "When this is a revised version of one of your proposals, its id. Use it after a person rejects a proposal with a note (list_proposals with needsRevision), so the reviewer sees the versions as one chain. Revising a proposal that's still pending replaces it.",
  );

const boxFields = {
  text: z.string().max(MAX_TEXT).optional(),
  x: z.number().optional().describe("Left edge in px; slide is 960 wide."),
  y: z.number().optional().describe("Top edge in px; slide is 540 tall."),
  w: z
    .number()
    .min(0)
    .optional()
    .describe("Width in px. Only lines can be 0 wide or tall."),
  h: z.number().min(0).optional(),
  fill: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6}|none)$/)
    .optional()
    .describe('Hex color like "#4f7cff", or "none".'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe('Text color, hex like "#1f2937".'),
  fontSize: z.number().positive().optional(),
  font: z
    .string()
    .min(1)
    .max(60)
    .optional()
    .describe('Font name, like "Arial" or "Georgia".'),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  valign: z
    .enum(["top", "middle", "bottom"])
    .optional()
    .describe("Where the text sits in the box, top to bottom."),
  stroke: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6}|none)$/)
    .optional()
    .describe('Border color, hex like "#111827", or "none".'),
  strokeWidth: z.number().min(0).optional().describe("Border width in px."),
  radius: z
    .number()
    .min(0)
    .optional()
    .describe("Corner radius in px, for rectangles."),
  underline: z.boolean().optional(),
  strike: z.boolean().optional().describe("Strikethrough."),
  list: z
    .enum(["none", "bullet", "number"])
    .optional()
    .describe(
      "Bullets or numbers before each paragraph (each line of `text`). Start a paragraph with tabs to put it that many levels in.",
    ),
  lineSpacing: z
    .number()
    .min(0.5)
    .max(5)
    .optional()
    .describe("1 is single spacing, 1.5 and 2 are wider."),
  rotation: z.number().min(0).lt(360).optional().describe("Degrees clockwise."),
  flipH: z.boolean().optional(),
  flipV: z
    .boolean()
    .optional()
    .describe(
      "Mirror the shape. A line runs from the top left to the bottom right of its box; flips change which way.",
    ),
  opacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("How solid the fill or picture is, 0 to 1."),
  src: z
    .string()
    .max(200)
    .optional()
    .describe(
      "For picture boxes only: the `src` of a picture already in this deck, from read_deck. Other addresses are refused.",
    ),
  name: z
    .string()
    .max(60)
    .optional()
    .describe(
      "The box's name, as PowerPoint's Selection Pane shows it. Morph pairs a box with the box of the same name on the slide before; use each name once per slide.",
    ),
};

const MORPH =
  'Morph animates every box that is on both this slide and the one before from how it was to how it is: position, size, rotation, fill, text and border color, text size and transparency. Boxes only on the slide before fade out and new ones fade in. Boxes pair up by `name` (used once on each slide); unnamed boxes pair when they are the same type with the same text. To design a Morph, propose a change set: add_slide with a `ref` right after the slide, add_box edits that copy its boxes with the same names and new x/y/w/h/rotation/colors, and a set_transition edit with the ref and type morph. Name the boxes on the slide before with update_box edits in the same set if they have no names. Several such slides make a sequence, and an in-between slide makes a two-step move. The export names paired boxes "!!name" so PowerPoint pairs the same boxes.';

const CUSTOM_3D =
  "custom3d is Redline's own: the new slide swings in from the pose in `custom` (rotateX, rotateY, rotateZ in degrees, depth in px toward the viewer) and the old one leaves to the mirror of it. PowerPoint can't play custom transitions, so the exported file plays `custom.fallback`, a PowerPoint transition (flip unless you say), instead; Redline's own import reads the custom settings back.";

const colorField = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .describe('Hex color like "#0f172a".');

const CODE = `code is a transition you write from scratch, in JavaScript, when no ready-made one does what you want: tiles that crumple into 3D letters, a slide that burns away, anything you can draw. \`code.source\` must define \`function frame(t, scene)\`, called once per display frame as t goes from 0 to 1 over \`duration\` ms (the last call has t = 1), and may define \`function setup(scene)\`, called once before. \`scene\` has canvas (an OffscreenCanvas the size of the slide on screen: call getContext("2d") or getContext("webgl2") once, in setup or on the first frame, and keep it on scene), width and height (its size in pixels), from and to (ImageBitmaps of the old and new slides at that size; from is null before the first slide), duration (ms) and seed (a number to seed your own random numbers so it plays the same way each time). Draw the whole canvas every frame, starting from black. When it ends, the new slide shows as it is, so end with \`to\` drawn whole. It runs in a worker inside a sandbox: no DOM, no network, no access to the deck; system fonts work with fillText, so you can draw a word offscreen and sample its letters. At most ${MAX_SOURCE} characters, and keep each frame quick (a few thousand drawImage calls is fine at 60 fps). A person plays it before accepting; if it throws or stops drawing, the slide says so and the new slide comes on. Name it in \`code.name\`, like "Crumple into letters". PowerPoint can't play code, so the exported file plays \`code.fallback\` (fade unless you say) instead; Redline's own import reads the code back.`;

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
const TRANSITION_EXAMPLES = [
  {
    does: "Push the new slide in from the right over 1 s.",
    args: { type: "push", option: "l", duration: 1000 },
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

const transitionExamples = () =>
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

const transitionFields = {
  type: transitionType,
  option: z
    .string()
    .optional()
    .describe(
      'One of the type\'s effect options from list_transitions, like "l" for Push from the right. Leave out for the first.',
    ),
  duration: z
    .number()
    .min(0)
    .max(MAX_DURATION)
    .optional()
    .describe("Length in ms. Leave out for PowerPoint's default for the type."),
  custom: z
    .object({
      rotateX: z.number().min(-720).max(720).optional(),
      rotateY: z.number().min(-720).max(720).optional(),
      rotateZ: z.number().min(-720).max(720).optional(),
      depth: z.number().min(-2000).max(2000).optional(),
      fallback: fallbackType.optional(),
    })
    .optional()
    .describe("Only for custom3d. " + CUSTOM_3D),
  code: z
    .object({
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
function transitionFrom(input: TransitionInput) {
  const { options } = TRANSITIONS[input.type];
  if (input.option !== undefined && !options.some(([o]) => o === input.option))
    return options.length
      ? `${input.type} has no option "${input.option}". Use one of: ${options.map(([o]) => o).join(", ")}.`
      : `${input.type} has no options.`;
  if (input.custom && input.type !== "custom3d")
    return "Only custom3d takes `custom`.";
  if (input.code && input.type !== "code") return "Only code takes `code`.";
  if (input.type === "code") {
    if (!input.code) return "code needs `code`: its name and source.";
    const problem = codeProblem(input.code.source);
    if (problem) return problem;
  }
  return transitionWithDefaults(input);
}

// How the renderer lays out text, from its own numbers, so agents can plan
// boxes that fit without guessing.
const TEXT_LAYOUT = `How text is laid out in a box (the editor, render_slide, lint_deck and the PowerPoint export all use this): text sits ${TEXT_PADDING} px in from every edge. Lines are fontSize × ${LINE_HEIGHT} × lineSpacing apart, and each line's baseline is ${BASELINE} × fontSize below the top of the line; with valign top the first line starts ${TEXT_PADDING} px below the box's top. Lines wrap within the box's width minus ${2 * TEXT_PADDING} px: at spaces and after a hyphen inside a word, as many words as fit, and a word wider than a whole line breaks between letters. Widths are the fonts' real character widths without kerning: exact for Arial, Helvetica, Times New Roman, Courier New and Calibri, to within 1/1000 em a letter for Cambria, and within a few percent for other fonts. In a list, each level indents ${LIST_INDENT} × fontSize, with the bullet or number hanging in the ${LIST_INDENT} × fontSize before the text; when the text isn't left aligned the bullet sits in the line instead. Text fits when lines × fontSize × ${LINE_HEIGHT} × lineSpacing + ${2 * TEXT_PADDING} px is at most the box's height. measure_text shows where lines break and how tall the text is.`;

const MEASURE_FIRST =
  "Check text fits with measure_text before you propose it; read_deck says how text is laid out.";

// Big enough to restyle several slides in one set (redesigning one slide
// took an agent 76 edits), small enough that a set still fits the 1 MB
// request limit, a person can read its card, and accepting it stays one
// quick transaction. A bigger restyle goes in one set per section.
export const MAX_EDITS = 500;

const REVOKED = "This token was revoked.";

// Waiting suggestions an agent may have in one deck. More than anyone could
// review at once, and each stays in the deck file for good.
export const MAX_PENDING = 100;
// Every version of a proposal stays in the deck file so people can compare
// them, so revising must stop somewhere or one agent could grow the file
// without limit.
export const MAX_VERSIONS = 30;
// What one agent's undecided proposals, with every earlier version of each,
// may take up in a deck file. Ample for real work; it stops the caps above
// multiplying into gigabytes.
export const MAX_WAITING_BYTES = 50_000_000;
// Each wait reads the deck twice a second for up to 55 s. An agent needs one
// or two at a time; without a cap one token could start thousands.
export const MAX_WAITS = 4;
const TOO_MANY_WAITS = `This token is already waiting ${MAX_WAITS} times. Let one of those waits finish first.`;

const requestIdField = z
  .string()
  .optional()
  .describe(
    "The id of the request from the editor this edit answers, from wait_for_request or list_requests, so the person sees it under their request.",
  );

// Which box an update or delete is for, and the version the agent read.
const boxRef = {
  boxId: z.string(),
  baseVersion: z.string().describe("The box's version from read_deck."),
};

const boxType = z
  .enum(["text", "image", ...SHAPES, ...LINES])
  .describe("A picture (image) needs the `src` of one already in the deck.");

const slidePosition = (counting: string) =>
  z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      `Slide number the new slide gets${counting}. Defaults to the end.`,
    );

// One edit as agents write it, alone or in a change set.
const editField = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("update_box"),
    ...boxRef,
    changes: z.object(boxFields),
  }),
  z.object({
    kind: z.literal("add_box"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
      ),
    box: z.object({ type: boxType, ...boxFields }),
    ref: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'A name for the new box, like "chart", so a set_animations edit later in this set can animate it.',
      ),
  }),
  z.object({ kind: z.literal("delete_box"), ...boxRef }),
  z.object({
    kind: z.literal("add_slide"),
    position: slidePosition(", counting slides earlier edits in this set add"),
    ref: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'A name for the new slide, like "new-agenda", so later edits in this set can add boxes to it or set its background.',
      ),
  }),
  z.object({
    kind: z.literal("set_background"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
      ),
    color: colorField,
  }),
  z.object({
    kind: z.literal("set_transition"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds. The transition plays as this slide comes on.",
      ),
    ...transitionFields,
  }),
  z.object({
    kind: z.literal("set_animations"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
      ),
    animations: animationsField,
  }),
]);
type Edit = z.infer<typeof editField>;

// The op a proposal holds for an edit, or why there can't be one.
function editToOp(edit: Edit): ProposalOp | string {
  switch (edit.kind) {
    case "update_box":
      if (Object.values(edit.changes).every((v) => v === undefined))
        return "`changes` is empty.";
      return {
        kind: "updateElement",
        elementId: edit.boxId,
        baseVersion: edit.baseVersion,
        changes: edit.changes,
      };
    case "add_box":
      return {
        kind: "addElement",
        slideId: edit.slideId,
        element: edit.box,
        ...(edit.ref ? { ref: edit.ref } : {}),
      };
    case "delete_box":
      return {
        kind: "deleteElement",
        elementId: edit.boxId,
        baseVersion: edit.baseVersion,
      };
    case "add_slide":
      return {
        kind: "addSlide",
        ...(edit.position === undefined ? {} : { index: edit.position - 1 }),
        ...(edit.ref === undefined ? {} : { ref: edit.ref }),
      };
    case "set_background":
      return {
        kind: "setBackground",
        slideId: edit.slideId,
        color: edit.color,
      };
    case "set_transition": {
      const transition = transitionFrom(edit);
      return typeof transition === "string"
        ? transition
        : { kind: "setTransition", slideId: edit.slideId, transition };
    }
    case "set_animations": {
      const animations = animationsFrom(edit.animations);
      return typeof animations === "string"
        ? animations
        : { kind: "setAnimations", slideId: edit.slideId, animations };
    }
  }
}

// Edits as a change set holds them.
function editsToChange(edits: Edit[]): ProposedChange | string {
  const ops: ProposalOp[] = [];
  for (const [i, edit] of edits.entries()) {
    const op = editToOp(edit);
    if (typeof op === "string") return `Edit ${i + 1}: ${op}`;
    ops.push(op);
  }
  return { kind: "changeSet", ops };
}

// Agents can only use pictures that are already in the deck. The image store
// holds only what people uploaded, so no outside address reaches a slide.
function pictureProblem(deck: Deck, change: ProposedChange): string | null {
  const boxes = deck.slides.flatMap((s) => s.elements);
  const pictures = new Set(
    boxes
      .filter((el) => el.type === "image" && IMAGE_SRC.test(el.src))
      .map((el) => el.src),
  );
  const ops = opsOf(change);
  for (const [i, op] of ops.entries()) {
    const at = ops.length > 1 ? `Edit ${i + 1}: ` : "";
    let src: string | undefined;
    let isPicture: boolean;
    if (op.kind === "addElement") {
      src = op.element.src;
      isPicture = op.element.type === "image";
      if (isPicture && src === undefined)
        return `${at}A picture needs the src of a picture already in this deck.`;
    } else if (op.kind === "updateElement") {
      src = op.changes.src;
      if (src === undefined) continue;
      isPicture = boxes.find((el) => el.id === op.elementId)?.type === "image";
    } else continue;
    if (src === undefined) continue;
    if (!isPicture) return `${at}Only picture boxes have a src.`;
    if (!pictures.has(src))
      return `${at}"${src}" isn't a picture in this deck. Use the src of a picture box from read_deck.`;
  }
  return null;
}

// Why a proposal can't be queued as it is, or null if it can. `deck` is
// readDeck(doc).
function proposalProblem(
  doc: Y.Doc,
  deck: Deck,
  change: ProposedChange,
): string | null {
  const problem =
    change.kind === "changeSet" ? changeSetProblem(doc, change.ops) : null;
  if (problem) return problem;
  const stale = staleReason(doc, change);
  if (stale) return `${stale} Read the deck again and retry.`;
  return pictureProblem(deck, change);
}

// A lint issue as an agent can act on it. A box the proposal adds has no id
// yet, so it's named by the edit that adds it.
function describeIssue(change: ProposedChange, issue: LintIssue) {
  const edit = opsOf(change).findIndex(
    (_, i) => newBoxId(i) === issue.elementId,
  );
  return {
    slide: issue.slideNumber,
    ...(edit >= 0 ? { addedByEdit: edit + 1 } : { boxId: issue.elementId }),
    kind: issue.kind,
    message: issue.message,
  };
}

// Whether a slide of the proposed deck is the deck's own slide unchanged.
// proposedDeck keeps every part of a slide the proposal doesn't touch.
function sameSlide(before: Slide | undefined, after: Slide) {
  return (
    before !== undefined &&
    before.background === after.background &&
    before.notes === after.notes &&
    before.transition === after.transition &&
    before.animations === after.animations &&
    before.elements.length === after.elements.length &&
    before.elements.every((el, i) => el === after.elements[i])
  );
}

// The lint issues of the slides `pick` chooses, numbered as in the deck.
// Lint looks at one slide at a time, with the tables.
function lintSlides(deck: Deck, pick: (slide: Slide) => boolean) {
  return deck.slides.flatMap((slide, i) =>
    pick(slide)
      ? lintDeck({ ...deck, slides: [slide] }).map((issue) => ({
          ...issue,
          slideNumber: i + 1,
        }))
      : [],
  );
}

// What accepting the proposal would do to the lint results: the warnings it
// would add and the ones it would clear. Linting the whole deck before and
// after took most of a proposal's time on a big deck, so only the slides the
// proposal changes are linted. Warnings are matched by box, kind and message
// across the whole deck, though, so a slide it leaves alone is linted too
// when it names a box one of those warnings is about.
export function lintChange(deck: Deck, change: ProposedChange) {
  const key = (i: LintIssue) => `${i.elementId} ${i.kind} ${i.message}`;
  const proposed = proposedDeck(deck, change);
  // proposedDeck builds each slide from the first one with its id. Only a
  // slide whose id is no other's can have one, but anyone can write ids.
  const first = new Map<string, Slide>();
  for (const s of deck.slides) if (!first.has(s.id)) first.set(s.id, s);
  const changed = new Set(
    proposed.slides
      .filter((s) => !sameSlide(first.get(s.id), s))
      .map((s) => s.id),
  );
  const kept = (s: Slide) => first.get(s.id) === s && !changed.has(s.id);
  const before = lintSlides(deck, (s) => !kept(s));
  const after = lintSlides(proposed, (s) => changed.has(s.id));
  const had = new Set(before.map(key));
  const has = new Set(after.map(key));
  const added = after.filter((i) => !had.has(key(i)));
  const fixed = before.filter((i) => !has.has(key(i)));
  // An issue on a kept slide is there before and after. It can only name
  // the slide's own boxes or the boxes its animations are for.
  const ids = new Set([...added, ...fixed].map((i) => i.elementId));
  const named = (s: Slide) =>
    s.elements.some((el) => ids.has(el.id)) ||
    s.animations.some((step) => ids.has(step.elementId));
  const both = new Set(lintSlides(deck, (s) => kept(s) && named(s)).map(key));
  return {
    added: added
      .filter((i) => !both.has(key(i)))
      .map((i) => describeIssue(change, i)),
    fixed: fixed
      .filter((i) => !both.has(key(i)))
      .map((i) => describeIssue(change, i)),
  };
}

// How often wait_for_request and wait_for_decision look for news.
const WAIT_POLL_MS = 500;

const PARTIAL =
  "A person can accept only part of a proposal: some of an update's changes (x/y, w/h and flips go together), or some edits of a change set. Then `taken` and `left` list the edits applied and the ones dropped, each with `edit`, its number in your proposal, and an update with only the changes concerned. What was left is dropped, not pending: if it still matters, read the deck again and propose it anew.";

// A request as an agent needs it: what was asked, where, and what has been
// proposed for it so far.
function describeRequest(doc: Y.Doc, request: AgentRequest) {
  const { slideId, boxIds } = request.scope;
  const number = readDeck(doc).slides.findIndex((s) => s.id === slideId) + 1;
  return {
    id: request.id,
    text: request.text,
    askedBy: request.askedBy,
    forAgent: request.forAgent ?? null,
    status: request.status,
    claimedBy: request.claimedBy?.name ?? null,
    note: request.note ?? null,
    scope: slideId
      ? { slide: number || null, slideId, boxIds: boxIds ?? [] }
      : "whole deck",
    proposals: listProposals(doc)
      .filter((p) => p.requestId === request.id)
      .map((p) => ({ id: p.id, summary: p.summary, status: p.status })),
  };
}

function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function error(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// Where people see an agent looking while it proposes: the boxes it edits,
// on the slide of the first one, or the slide it adds a box to.
function lookAt(doc: Y.Doc, change: ProposedChange): AgentLook {
  const elementIds: string[] = [];
  let slideId: string | undefined;
  const find = deckFinder(doc);
  for (const op of opsOf(change)) {
    if (onSlide(op) && !slideId && find.hasSlide(op.slideId))
      slideId = op.slideId;
    if (op.kind !== "updateElement" && op.kind !== "deleteElement") continue;
    const found = find.box(op.elementId);
    if (!found) continue;
    const boxSlide = found.slide.get("id") as string;
    slideId ??= boxSlide;
    if (boxSlide === slideId) elementIds.push(op.elementId);
  }
  return {
    activity: "proposing",
    ...(slideId ? { slideId } : {}),
    ...(elementIds.length ? { elementIds } : {}),
  };
}

// The request an agent is on: the one it names, or else the last one it
// claimed and hasn't finished.
// The size of every version along each of this agent's waiting proposals.
export function waitingBytes(proposals: Proposal[], agentName: string): number {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  let bytes = 0;
  for (const last of proposals) {
    if (last.agent.name !== agentName || last.status !== "pending") continue;
    const seen = new Set<string>();
    for (
      let p: Proposal | undefined = last;
      p && !seen.has(p.id);
      p = p.revises ? byId.get(p.revises) : undefined
    ) {
      seen.add(p.id);
      bytes += JSON.stringify(p.op).length;
    }
  }
  return bytes;
}

function onRequest(
  doc: Y.Doc,
  agent: Agent,
  requestId?: string,
): OnRequest | undefined {
  const named = requestId ? getRequest(doc, requestId) : undefined;
  const request =
    named && !cantWorkOn(named, agent)
      ? named
      : listRequests(doc)
          .filter(
            // Name and color, since two agents can share a name.
            (r) =>
              r.status === "claimed" &&
              r.claimedBy?.name === agent.name &&
              r.claimedBy?.color === agent.color,
          )
          .at(-1);
  // Enough of what was asked to recognize it; it goes to every editor.
  return request
    ? {
        id: request.id,
        askedBy: request.askedBy,
        text: request.text.slice(0, 120),
      }
    : undefined;
}

function createMcpServer(
  tokenId: string,
  agent: Agent,
  decks: DeckSource,
  noteUse: (deckId: string, look: AgentLook) => void,
  revoked: () => boolean,
  // Counts a wait, or says no with null; call what it returns once done.
  startWait: () => (() => void) | null,
): McpServer {
  const server = new McpServer({ name: "redline", version: "0.1.0" });

  // Runs a wait, unless this token already has too many going.
  const counted = async <T>(wait: () => Promise<T>) => {
    const done = startWait();
    if (!done) return error(TOO_MANY_WAITS);
    try {
      return await wait();
    } finally {
      done();
    }
  };

  // Shows people where the agent is looking and, unless it is only
  // listening, the request it's on.
  const show = (
    doc: Y.Doc,
    deck: string,
    look: AgentLook,
    requestId?: string,
  ) => {
    const request =
      look.activity === "listening"
        ? undefined
        : onRequest(doc, agent, requestId);
    const shown = request ? { ...look, request } : look;
    decks.showAgent(deck, tokenId, agent, shown);
    noteUse(deck, shown);
  };

  const propose = (
    deck: string,
    text: string,
    op: ProposedChange,
    revises: string | undefined,
    requestId: string | undefined,
  ) =>
    decks.withDeck(deck, (doc) => {
      show(doc, deck, lookAt(doc, op), requestId);
      const now = readDeck(doc);
      const problem = proposalProblem(doc, now, op);
      if (problem) return error(problem);
      const all = listProposals(doc);
      // Revising a waiting proposal replaces it, so it adds none.
      if (
        !revises &&
        all.filter((p) => p.status === "pending" && p.agent.name === agent.name)
          .length >= MAX_PENDING
      )
        return error(
          `You have ${MAX_PENDING} proposals waiting in this deck already. wait_for_decision until people decide some, then propose more.`,
        );
      if (revises && proposalChain(all, revises).length >= MAX_VERSIONS)
        return error(
          `Revising ${revises} would make more than ${MAX_VERSIONS} versions of one proposal, the most it can have. Propose a new edit instead of revising it again.`,
        );
      const size = JSON.stringify(op).length;
      if (waitingBytes(all, agent.name) + size > MAX_WAITING_BYTES)
        return error(
          `Your waiting proposals in this deck, with their earlier versions, are near the ${MAX_WAITING_BYTES / 1_000_000} MB they may take up. wait_for_decision until people decide some, then propose more.`,
        );
      if (requestId) {
        const cant = cantWorkOn(getRequest(doc, requestId), agent);
        if (cant) return error(cant);
      }
      const lint = lintChange(now, op).added;
      let proposal;
      if (revises) {
        const revised = reviseProposal(
          doc,
          agent,
          revises,
          text,
          op,
          requestId,
        );
        if (!revised.ok)
          return error(`Can't revise ${revises}: ${revised.reason}`);
        proposal = revised.proposal;
      } else {
        proposal = addProposal(doc, agent, text, op, requestId);
      }
      // Answering an open request picks it up, so people see who's on it.
      if (proposal.requestId) claimRequest(doc, proposal.requestId, agent);
      return json({
        proposalId: proposal.id,
        status: proposal.status,
        ...(revises
          ? {
              revises,
              version: proposalChain(listProposals(doc), proposal.id).length,
            }
          : {}),
        lint,
        note: lint.length
          ? `It would add ${lint.length} lint warning(s), listed in \`lint\`. Fix them now with a revised proposal (revises: "${proposal.id}"); preview_proposal shows how it looks. Then wait_for_decision.`
          : "Waiting for a person to accept or reject it; wait_for_decision tells you when they do. If they reject it with a note, revise it with `revises`.",
      });
    });

  const proposeEdit = (
    deck: string,
    summary: string,
    edit: Edit,
    revises: string | undefined,
    requestId: string | undefined,
  ) => {
    const op = editToOp(edit);
    return typeof op === "string"
      ? error(op)
      : propose(deck, summary, op, revises, requestId);
  };

  server.registerTool(
    "read_deck",
    {
      description:
        "Read every slide and box in a deck, or just one slide. Each box has a `version`; pass it as `baseVersion` when you propose changing or deleting that box, so edits to a box someone changed since are held instead of overwriting them. Slides are 960x540 px. " +
        TEXT_LAYOUT,
      inputSchema: {
        deck: deckId,
        slide: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Read only this slide (numbered from 1). Leave out for all.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, slide }) =>
      decks.withDeck(deck, (doc) => {
        const shown = shownSlides(doc);
        if (slide !== undefined && !shown[slide - 1])
          return error(`There is no slide ${slide}.`);
        // Only the slides in the reply are read.
        const slides =
          slide === undefined
            ? shown.map(slideToJSON)
            : [slideToJSON(shown[slide - 1])];
        show(doc, deck, {
          activity: "reading",
          slideId: slide === undefined ? undefined : slides[0].id,
        });
        return json({
          slideCount: shown.length,
          slides: slides.map((s, i) => ({
            number: slide ?? i + 1,
            id: s.id,
            background: s.background,
            notes: s.notes,
            transition: s.transition,
            animations: s.animations,
            boxes: s.elements.map((el) => ({
              ...el,
              version: elementVersion(el),
            })),
          })),
        });
      }),
  );

  server.registerTool(
    "read_tables",
    {
      description:
        "Read the deck's source tables. Numbers on slides can be linked to these cells; row 0 is the header row.",
      inputSchema: { deck: deckId },
      annotations: { readOnlyHint: true },
    },
    ({ deck }) =>
      decks.withDeck(deck, (doc) => {
        show(doc, deck, { activity: "reading" });
        return json(readDeck(doc).tables);
      }),
  );

  server.registerTool(
    "render_slide",
    {
      description:
        "Render one slide to SVG, exactly as the editor shows it. Each line of text is its own <tspan>, broken where the editor and the export break it; bullets and numbers are in a <text> of their own. " +
        TEXT_LAYOUT,
      inputSchema: {
        deck: deckId,
        slide: z.number().int().positive().describe("Slide number, from 1."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, slide }) =>
      decks.withDeck(deck, (doc) => {
        const found = readDeck(doc).slides[slide - 1];
        if (!found) return error(`There is no slide ${slide}.`);
        show(doc, deck, { activity: "reading", slideId: found.id });
        return {
          content: [{ type: "text" as const, text: renderSlideSvg(found) }],
        };
      }),
  );

  server.registerTool(
    "measure_text",
    {
      description:
        "Lay out text in a box of a given width the way the renderer does, without touching any deck: where each line breaks, how wide each line is, and how tall the box must be for the text to fit. Leave out what you'd leave out of a new box. " +
        TEXT_LAYOUT,
      inputSchema: {
        text: z
          .string()
          // Measuring is quick, but its answer grows with the text.
          .max(MAX_TEXT)
          .describe("The box's text; each line of it is a paragraph."),
        w: z
          .number()
          .positive()
          .describe("The box's width in px, padding included."),
        font: boxFields.font,
        fontSize: boxFields.fontSize.describe("In px. Defaults to 24."),
        bold: boxFields.bold,
        italic: boxFields.italic,
        list: boxFields.list,
        align: boxFields.align,
        lineSpacing: boxFields.lineSpacing,
      },
      annotations: { readOnlyHint: true },
    },
    (box) => {
      const el = withDefaults({ type: "text", ...box });
      const { lines, lineHeight, height } = layoutText(el);
      const px = (n: number) => Math.round(n * 100) / 100;
      return json({
        lines: lines.map((line) => ({
          text: line.text,
          width: px(line.width),
          ...(line.marker ? { marker: line.marker } : {}),
          ...(line.level ? { level: line.level } : {}),
        })),
        room: px(el.w - 2 * TEXT_PADDING),
        widest: px(Math.max(0, ...lines.map((line) => line.width))),
        lineHeight: px(lineHeight),
        boxHeight: px(height + 2 * TEXT_PADDING),
      });
    },
  );

  server.registerTool(
    "lint_deck",
    {
      description:
        "Check the deck for numbers that no longer match their source cell, and for layout problems.",
      inputSchema: { deck: deckId },
      annotations: { readOnlyHint: true },
    },
    ({ deck }) =>
      decks.withDeck(deck, (doc) => {
        show(doc, deck, { activity: "checking" });
        return json(lintDeck(readDeck(doc)));
      }),
  );

  server.registerTool(
    "list_proposals",
    {
      description:
        'List proposals on a deck and whether people accepted or rejected them. A rejection can carry a `note` saying why ("too wordy", "keep the brand blue"). Check for those with needsRevision, then read the deck again and send a revised proposal with `revises` set to the rejected one\'s id. `version` counts from 1 along each chain of revisions; `revisedBy` is the next version. A change set shows how many edits it holds. ' +
        PARTIAL,
      inputSchema: {
        deck: deckId,
        needsRevision: z
          .boolean()
          .optional()
          .describe(
            "Only your own proposals that were rejected with a note and not yet revised.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, needsRevision }) =>
      decks.withDeck(deck, (doc) => {
        const all = listProposals(doc);
        const revisedBy = new Map(all.map((p) => [p.revises, p.id]));
        const versions = chainVersions(all);
        const find = deckFinder(doc);
        const shown = needsRevision
          ? all.filter(
              (p) =>
                p.agent.name === agent.name &&
                p.status === "rejected" &&
                p.note &&
                !revisedBy.has(p.id),
            )
          : all;
        return json(
          shown.map((p) => ({
            id: p.id,
            agent: p.agent.name,
            summary: p.summary,
            status: p.status,
            decidedBy: p.decidedBy ?? null,
            note: p.note ?? null,
            version: versions.get(p),
            revises: p.revises ?? null,
            revisedBy: revisedBy.get(p.id) ?? null,
            ...(p.op.kind === "changeSet" ? { edits: p.op.ops.length } : {}),
            ...partialResult(p),
            stale:
              p.status === "pending"
                ? staleReason(doc, p.op, undefined, find)
                : null,
            // So an agent can see exactly what it proposed before revising.
            ...(needsRevision ? { op: p.op } : {}),
          })),
        );
      }),
  );

  server.registerTool(
    "propose_update_box",
    {
      description:
        "Propose changing a box's text, position, size, colors, font, alignment, bullets, spacing, border, corners, rotation or transparency. A person must accept it before it reaches the deck. " +
        MEASURE_FIRST,
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        ...boxRef,
        changes: z.object(boxFields),
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, revises, requestId, ...edit }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "update_box", ...edit },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "propose_add_box",
    {
      description:
        "Propose adding a text box, shape, line or arrow to a slide. A person must accept it before it reaches the deck. " +
        MEASURE_FIRST,
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        type: boxType,
        ...boxFields,
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, slideId, revises, requestId, ...box }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "add_box", slideId, box },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "propose_delete_box",
    {
      description:
        "Propose deleting a box. A person must accept it before it reaches the deck.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        ...boxRef,
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, revises, requestId, ...edit }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "delete_box", ...edit },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "propose_add_slide",
    {
      description:
        "Propose adding an empty slide. To add a slide and fill it in one go, use propose_change_set instead: an add_slide edit with a `ref`, then add_box and set_background edits that use the ref as their slideId, so a person accepts it all together and you don't wait between adding and filling it.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        position: slidePosition(""),
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, position, revises, requestId }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "add_slide", position },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "list_requests",
    {
      description:
        "List what people have asked agents to do from inside the editor, with each request's scope (whole deck, or a slide and maybe some of its boxes) and the proposals made for it so far. Only requests for any agent or for you are listed. Done requests are left out unless you ask for them.",
      inputSchema: {
        deck: deckId,
        includeDone: z.boolean().default(false),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, includeDone }) =>
      decks.withDeck(deck, (doc) =>
        json(
          listRequests(doc)
            .filter((r) => isFor(r, agent.name))
            .filter((r) => includeDone || r.status !== "done")
            .map((r) => describeRequest(doc, r)),
        ),
      ),
  );

  server.registerTool(
    "wait_for_request",
    {
      description:
        "Wait for a person to ask for something in the editor, and return the oldest open request for any agent or for you (or null if none came in time). To keep working on a deck, loop: wait_for_request, claim_request, read the deck, propose edits with the request's id, finish_request, then wait again.",
      inputSchema: {
        deck: deckId,
        seconds: z
          .number()
          .min(0)
          .max(55)
          .default(25)
          .describe("How long to wait before giving up, at most 55."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, seconds }, { signal }) =>
      counted(async () => {
        const deadline = Date.now() + seconds * 1000;
        let shownAt = -Infinity;
        for (;;) {
          // A token revoked mid-wait hears nothing more and stops listening.
          if (revoked()) return error(REVOKED);
          const found = await decks.withDeck(deck, (doc) => {
            // Shown again before it fades, for as long as the wait lasts.
            if (Date.now() - shownAt >= LISTEN_REFRESH_MS) {
              show(doc, deck, { activity: "listening" });
              shownAt = Date.now();
            }
            const open = listRequests(doc).find(
              (r) => r.status === "open" && isFor(r, agent.name),
            );
            return open ? describeRequest(doc, open) : null;
          });
          if (found || Date.now() >= deadline || signal.aborted)
            return json({ request: found });
          await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
        }
      }),
  );

  server.registerTool(
    "claim_request",
    {
      description:
        "Tell people you're working on a request from the editor, so other agents leave it alone. This only marks the request; it doesn't change the deck.",
      inputSchema: { deck: deckId, requestId: z.string() },
    },
    ({ deck, requestId }) =>
      decks.withDeck(deck, (doc) => {
        const result = claimRequest(doc, requestId, agent);
        if (!result.ok) return error(result.reason);
        const request = getRequest(doc, requestId)!;
        const { slideId, boxIds } = request.scope;
        show(
          doc,
          deck,
          {
            activity: "reading",
            ...(slideId && findSlide(doc, slideId) ? { slideId } : {}),
            ...(slideId && boxIds?.length ? { elementIds: boxIds } : {}),
          },
          requestId,
        );
        return json(describeRequest(doc, request));
      }),
  );

  server.registerTool(
    "finish_request",
    {
      description:
        "Mark a request from the editor done once you've proposed everything for it. Your proposals still wait for a person to accept or reject them.",
      inputSchema: {
        deck: deckId,
        requestId: z.string(),
        note: z
          .string()
          .max(500)
          .optional()
          .describe("One line for the person who asked, such as what you did."),
      },
    },
    ({ deck, requestId, note }) =>
      decks.withDeck(deck, (doc) => {
        const result = finishRequest(doc, requestId, agent, note);
        if (!result.ok) return error(result.reason);
        return json(describeRequest(doc, getRequest(doc, requestId)!));
      }),
  );

  server.registerTool(
    "propose_change_set",
    {
      description:
        "Propose several related edits as one change set, like restructuring a section across slides. The person previews every edit together and accepts or rejects the set, or takes only some of its edits; nothing is applied until they accept, and then what they took is applied in order as one edit. If any box changed since you read it, the set is held unless they leave that edit out. To put boxes on a slide the set adds, give that add_slide a `ref` and use the ref as `slideId` in later add_box edits. " +
        MEASURE_FIRST,
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        edits: z
          .array(editField)
          .min(1)
          .max(MAX_EDITS)
          .describe(
            `The edits, applied in this order. At most ${MAX_EDITS}; split a bigger restyle into one set per section.`,
          ),
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, edits, revises, requestId }) => {
      const change = editsToChange(edits);
      return typeof change === "string"
        ? error(change)
        : propose(deck, summary, change, revises, requestId);
    },
  );

  server.registerTool(
    "propose_slide_background",
    {
      description:
        "Propose a slide's background color, instead of drawing a box over the whole slide. A person must accept it before it reaches the deck. In a change set, use a set_background edit.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        color: colorField,
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, slideId, color, revises, requestId }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "set_background", slideId, color },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "propose_slide_transition",
    {
      description:
        "Propose the transition that plays as a slide comes on: any of PowerPoint's, with its effect option and length, or Morph, or Redline's own custom3d, or code: a transition you write from scratch in JavaScript, drawing every frame yourself (PowerPoint plays a fallback instead). A person must accept it before it reaches the deck, and they can play it first. In a change set, use a set_transition edit. Examples: " +
        transitionExamples() +
        " " +
        MORPH,
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        ...transitionFields,
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, revises, requestId, ...transition }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "set_transition", ...transition },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "list_transitions",
    {
      description:
        "List the slide transitions you can propose: each type with its PowerPoint group, effect options (the first is the default) and default length in ms, and how Morph, custom3d and code work, with worked examples.",
      annotations: { readOnlyHint: true },
    },
    () =>
      json({
        transitions: TRANSITION_TYPES.map((type) => ({
          type,
          label: TRANSITIONS[type].label,
          group: TRANSITIONS[type].group,
          options: TRANSITIONS[type].options.map(([option, label]) => ({
            option,
            label,
          })),
          defaultDuration: TRANSITIONS[type].duration,
        })),
        morph: MORPH,
        examples: TRANSITION_EXAMPLES,
        custom3d: CUSTOM_3D,
        code: CODE,
        powerpoint:
          "Every type but custom3d and code exports as itself, wrapped so PowerPoint 2007 plays a fade (or the same classic transition) instead of a newer one.",
      }),
  );

  server.registerTool(
    "propose_slide_animations",
    {
      description:
        "Propose a slide's animations: the whole ordered list of steps, each bringing a box in, drawing the eye to it, taking it out or moving it, with PowerPoint's effects. A person must accept it before it reaches the deck, and they can play it first. In a change set, use a set_animations edit; add_box edits there can take a `ref` to animate the boxes they add. " +
        ANIMATIONS_GUIDE,
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        animations: animationsField,
        revises: revisesField,
        requestId: requestIdField,
      },
    },
    ({ deck, summary, slideId, animations, revises, requestId }) =>
      proposeEdit(
        deck,
        summary,
        { kind: "set_animations", slideId, animations },
        revises,
        requestId,
      ),
  );

  server.registerTool(
    "list_animations",
    {
      description:
        "List the animation effects you can propose: each with its class (entrance, emphasis, exit or path), options (the first is the default) and default length in ms, the triggers, and how a slide's steps play.",
      annotations: { readOnlyHint: true },
    },
    () => json(listAnimations()),
  );

  server.registerTool(
    "render_motion_frames",
    {
      description:
        "See motion before a person does: draw a slide at moments through its animations, or through the transition that brings it on, as SVG from the same renderer the editor uses. For animations, each frame also lists every animated box: shown or not, opacity, transform, whether it's partly revealed, and how many paragraphs show. Look at the deck as it is, at one of your pending proposals (proposalId), or at edits you haven't sent (edits, a dry run like preview_proposal). Clicks play one after another with no pause.",
      inputSchema: {
        deck: deckId,
        slide: z
          .number()
          .int()
          .positive()
          .describe(
            "Slide number, from 1, in the deck as it would be with the proposal or edits.",
          ),
        what: z
          .enum(["animations", "transition"])
          .optional()
          .describe("The slide's animations (the default) or its transition."),
        at: atField,
        proposalId: z.string().optional(),
        edits: z.array(editField).min(1).max(MAX_EDITS).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, slide, what, at, proposalId, edits }) =>
      decks.withDeck(deck, (doc) => {
        if (proposalId !== undefined && edits !== undefined)
          return error("Give proposalId or edits, not both.");
        let shown = readDeck(doc);
        if (proposalId !== undefined || edits !== undefined) {
          let change: ProposedChange | string;
          if (proposalId !== undefined) {
            const proposal = getProposal(doc, proposalId);
            if (!proposal) return error("No such proposal.");
            change = proposal.op;
          } else {
            change = editsToChange(edits!);
            if (typeof change === "string") return error(change);
            const problem = proposalProblem(doc, shown, change);
            if (problem) return error(problem);
          }
          shown = proposedDeck(shown, change);
        }
        const found = shown.slides[slide - 1];
        if (!found) return error(`There is no slide ${slide}.`);
        show(doc, deck, {
          activity: "checking",
          ...(findSlide(doc, found.id) ? { slideId: found.id } : {}),
        });
        const result =
          what === "transition"
            ? transitionFrames(shown.slides[slide - 2] ?? null, found, at)
            : animationFrames(found, at);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  ...result.summary,
                  frames: result.frames.map((f) => ({ ...f, svg: undefined })),
                  note: "Each frame's SVG follows, in this order.",
                },
                null,
                2,
              ),
            },
            ...result.frames.map((f) => ({
              type: "text" as const,
              text: f.svg,
            })),
          ],
        };
      }),
  );

  server.registerTool(
    "preview_proposal",
    {
      description:
        "See a proposal as it would be once accepted, before a person decides: one of your pending proposals by id, or a dry run of edits you haven't sent (the same edits propose_change_set takes, checked the same way). Returns the lint warnings it would add and clear, then the SVG of each slide it touches, in the proposed state. Nothing is queued and the deck doesn't change.",
      inputSchema: {
        deck: deckId,
        proposalId: z
          .string()
          .optional()
          .describe("A pending proposal's id. Leave out for a dry run."),
        edits: z
          .array(editField)
          .min(1)
          .max(MAX_EDITS)
          .optional()
          .describe("For a dry run: the edits, applied in this order."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, proposalId, edits }) =>
      decks.withDeck(deck, (doc) => {
        if ((proposalId === undefined) === (edits === undefined))
          return error("Give either proposalId or edits.");
        let change: ProposedChange | string;
        let stale: string | null = null;
        const now = readDeck(doc);
        if (proposalId !== undefined) {
          const proposal = getProposal(doc, proposalId);
          if (!proposal) return error("No such proposal.");
          if (proposal.status !== "pending")
            return error(
              `It's ${proposal.status}, so there's nothing to preview.`,
            );
          change = proposal.op;
          stale = staleReason(doc, change);
        } else {
          change = editsToChange(edits!);
          if (typeof change === "string") return error(change);
          const problem = proposalProblem(doc, now, change);
          if (problem) return error(problem);
        }
        show(doc, deck, { ...lookAt(doc, change), activity: "checking" });
        const after = proposedDeck(now, change);
        const slides = touchedSlides(now, change).map((t) => ({
          number: t.number,
          isNew: t.isNew,
          svg: renderSlideSvg(after.slides.find((s) => s.id === t.id)!),
        }));
        const summary = {
          ...(proposalId ? { proposalId, stale } : {}),
          lint: lintChange(now, change),
          slides: slides.map(({ number, isNew }) => ({ number, isNew })),
          note: "Each slide's SVG follows, in this order.",
        };
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(summary, null, 2) },
            ...slides.map((s) => ({ type: "text" as const, text: s.svg })),
          ],
        };
      }),
  );

  server.registerTool(
    "list_decks",
    {
      description:
        "List the decks you can reach, with each one's slide count, how many requests from people wait for you to pick up, and how many proposals (and how many of yours) wait for a decision.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const found = [];
      for (const id of decks.deckIds())
        found.push(
          await decks.withDeck(id, (doc) => {
            const pending = listProposals(doc).filter(
              (p) => p.status === "pending",
            );
            return {
              deck: id,
              slides: slidesArray(doc).length,
              openRequests: listRequests(doc).filter(
                (r) => r.status === "open" && isFor(r, agent.name),
              ).length,
              pendingProposals: pending.length,
              yourPendingProposals: pending.filter(
                (p) => p.agent.name === agent.name,
              ).length,
            };
          }),
        );
      return json(found);
    },
  );

  server.registerTool(
    "wait_for_decision",
    {
      description:
        "Wait until a person accepts or rejects one of your proposals, instead of calling list_proposals again and again. Returns the ones decided (with any note a rejection carries) and the ones still waiting; `decided` is empty if none was decided in time. Proposals already decided count, so nothing decided between your calls is missed when you name them. `stale` lists waiting ones that no longer fit the deck because someone edited what they change, with why; it also returns when one goes stale, so you can revise it with `revises`. " +
        PARTIAL,
      inputSchema: {
        deck: deckId,
        proposalIds: z
          .array(z.string())
          .min(1)
          .max(MAX_PENDING)
          .optional()
          .describe(
            "Your proposals to wait on. Leave out to wait on all of yours that are pending now.",
          ),
        seconds: z
          .number()
          .min(0)
          .max(55)
          .default(25)
          .describe("How long to wait before giving up, at most 55."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, proposalIds, seconds }, { signal }) =>
      counted(async () => {
        const ids = await decks.withDeck(deck, (doc) => {
          if (!proposalIds)
            return listProposals(doc)
              .filter(
                (p) => p.agent.name === agent.name && p.status === "pending",
              )
              .map((p) => p.id);
          for (const id of proposalIds) {
            const p = getProposal(doc, id);
            if (!p) return `There is no proposal ${id}.`;
            if (p.agent.name !== agent.name)
              return `${id} is ${p.agent.name}'s proposal, not yours.`;
          }
          return [...new Set(proposalIds)];
        });
        if (typeof ids === "string") return error(ids);
        const deadline = Date.now() + seconds * 1000;
        // Only going stale during this wait ends it; ones stale already are
        // listed, but waiting on them would otherwise return at once forever.
        let staleBefore: Set<string> | null = null;
        // Checking a big change set is slow, so it's done again only when
        // the deck has changed, not on every poll.
        let checkedAt = "";
        const staleNow = new Map<string, string | null>();
        for (;;) {
          if (revoked()) return error(REVOKED);
          const found = await decks.withDeck(deck, (doc) => {
            const all = listProposals(doc);
            // The first revision of each, as all.find would find it.
            const revisedBy = new Map<string, string>();
            for (const q of all)
              if (q.revises !== undefined && !revisedBy.has(q.revises))
                revisedBy.set(q.revises, q.id);
            const find = deckFinder(doc);
            const state = Buffer.from(Y.encodeStateVector(doc)).toString(
              "base64",
            );
            if (state !== checkedAt) staleNow.clear();
            checkedAt = state;
            const decided = [];
            const pending = [];
            const stale = [];
            for (const id of ids) {
              const p = getProposal(doc, id);
              if (p?.status === "pending") {
                pending.push(id);
                if (!staleNow.has(id))
                  staleNow.set(id, staleReason(doc, p.op, undefined, find));
                const reason = staleNow.get(id);
                if (reason) stale.push({ id, reason });
                continue;
              }
              decided.push({
                id,
                summary: p?.summary ?? null,
                status: p?.status ?? "gone",
                decidedBy: p?.decidedBy ?? null,
                note: p?.note ?? null,
                ...(p ? partialResult(p) : {}),
                revisedBy: revisedBy.get(id) ?? null,
              });
            }
            return { decided, pending, stale };
          });
          const wentStale = staleBefore
            ? found.stale.some((x) => !staleBefore?.has(x.id))
            : false;
          staleBefore ??= new Set(found.stale.map((x) => x.id));
          if (
            found.decided.length > 0 ||
            wentStale ||
            found.pending.length === 0 ||
            Date.now() >= deadline ||
            signal.aborted
          )
            return json(found);
          await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
        }
      }),
  );

  return server;
}

// Stateless MCP over HTTP: each request gets its own server, signed in by the
// bearer token in its Authorization header.
// signInInfo, when given, is the OAuth metadata address apps follow to sign
// in when they have no token yet.
// noteUse, when given, hears about every request an agent makes, so people
// can see when each token was last used.
export function mcpRouter(
  getTokens: () => AgentToken[],
  decks: DeckSource,
  signInInfo?: string,
  noteUse: NoteUse = () => {},
): express.Router {
  const router = express.Router();
  // Waits going on now, by token id.
  const waiting = new Map<string, number>();
  router.post("/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const found = findAgent(getTokens(), req.headers.authorization);
    if (!found) {
      if (signInInfo)
        res.set("WWW-Authenticate", `Bearer resource_metadata="${signInInfo}"`);
      res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Missing or unknown Redline token." },
        id: null,
      });
      return;
    }
    const { tokenId, agent } = found;
    noteUse(tokenId);
    const server = createMcpServer(
      tokenId,
      agent,
      decks,
      (deckId, look) => noteUse(tokenId, deckId, look),
      () => !getTokens().some((t) => t.id === tokenId),
      () => {
        const n = waiting.get(tokenId) ?? 0;
        if (n >= MAX_WAITS) return null;
        waiting.set(tokenId, n + 1);
        return () => {
          const left = waiting.get(tokenId)! - 1;
          if (left > 0) waiting.set(tokenId, left);
          else waiting.delete(tokenId);
        };
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  router.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").end();
  });
  return router;
}
