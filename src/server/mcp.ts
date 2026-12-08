import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import * as Y from "yjs";
import { z } from "zod";
import {
  type Deck,
  deckTitle,
  elementVersion,
  findSlide,
  getCell,
  hashText,
  LINES,
  NUMBER_FORMATS,
  readDeck,
  sameValue,
  SHAPES,
  type Slide,
  type SlideElement,
  shownSlides,
  slideToJSON,
  withDefaults,
  slidesArray,
} from "../shared/deck";
import { type LintIssue, lintDeck } from "../shared/lint";
import {
  type AboutProposal,
  type AgentLook,
  isWaiting,
  LISTEN_REFRESH_MS,
  type OnRequest,
  REVISE_MS,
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
  partialNote,
  partialResult,
  opsOf,
  proposalChain,
  type ProposalOp,
  getProposal,
  type Proposal,
  reviseProposal,
  staleReason,
  withdrawProposal,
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
import { TRANSITION_TYPES, TRANSITIONS } from "../shared/transitions";
import { MAX_FONT_SIZE, MAX_PX, MAX_STROKE_WIDTH } from "./export";
import { IMAGE_SRC } from "./images";
import {
  ANIMATIONS_GUIDE,
  animationFrames,
  animationsField,
  animationsFrom,
  atField,
  DEFAULT_AT,
  listAnimations,
  transitionFrames,
} from "./mcpAnimations";
import {
  MORPH,
  CUSTOM_3D,
  CODE,
  TRANSITION_EXAMPLES,
  transitionExamples,
  transitionFields,
  transitionFrom,
} from "./mcpTransitions";
import { type AgentToken, findAgent, type NoteUse } from "./tokens";

// The JSON-RPC id of an agent's call.
type CallId = string | number;

interface Wait {
  signal: AbortSignal;
  done: () => void;
}

// The rejections with a note an agent was told of and hasn't revised yet,
// and when it stops showing as revising them if it does nothing more.
interface Notes {
  about: AboutProposal[];
  until: number;
}

export interface DeckSource {
  withDeck<T>(deckId: string, fn: (doc: Y.Doc) => T): Promise<T>;
  // Every deck withDeck can open.
  deckIds(): string[];
  // Whether withDeck can open this one.
  has(deckId: string): boolean;
  // The names of the people who have the deck open in the editor now.
  people(deckId: string): string[];
  // When the deck last changed, in ms since 1970.
  changedAt(deckId: string): number;
  // Shows people in the editor where an agent is looking. Never a deck change.
  showAgent(
    deckId: string,
    tokenId: string,
    agent: Agent,
    look: AgentLook,
  ): void;
}

// Each deck with its name, size and who has it open, the one changed last
// first. `more` adds what else a caller wants to know of each.
export async function listDecks(
  decks: DeckSource,
  more: (doc: Y.Doc) => Record<string, number> = () => ({}),
) {
  const found = [];
  for (const id of decks.deckIds())
    found.push(
      await decks.withDeck(id, (doc) => ({
        deck: id,
        title: deckTitle(doc, id),
        slides: slidesArray(doc).length,
        people: decks.people(id),
        changedAt: new Date(decks.changedAt(id)).toISOString(),
        ...more(doc),
      })),
    );
  return found.sort(
    (a, b) =>
      b.changedAt.localeCompare(a.changedAt) || a.deck.localeCompare(b.deck),
  );
}

type DeckSummary = Awaited<ReturnType<typeof listDecks>>[number];

// Enough to choose from without the message running on for pages.
const DECKS_SHOWN = 20;

function deckLine(d: DeckSummary): string {
  const name =
    d.title === d.deck ? `"${d.deck}"` : `"${d.title}" (id ${d.deck})`;
  return d.people.length ? `${name}, open now by ${d.people.join(", ")}` : name;
}

function deckLines(all: DeckSummary[]): string {
  const more = all.length - DECKS_SHOWN;
  return (
    all.slice(0, DECKS_SHOWN).map(deckLine).join("; ") +
    (more > 0 ? `; and ${more} more, which list_decks lists` : "")
  );
}

// The id of the deck an agent means, given its id or its title in any case.
// Left out, it's the deck people have open, if they have just one open, or
// the only deck there is. Anything less sure is refused with the decks to
// choose from, so an agent never proposes to a deck it only guessed at.
async function findDeck(
  decks: DeckSource,
  given: string | undefined,
): Promise<string | { problem: string }> {
  const ids = decks.deckIds();
  if (given === undefined) {
    const open = ids.filter((id) => decks.people(id).length > 0);
    if (open.length === 1) return open[0];
    if (ids.length === 1) return ids[0];
    if (ids.length === 0)
      return {
        problem:
          "There are no decks yet. Ask a person to make one in the Redline editor.",
      };
    const all = await listDecks(decks);
    const why = open.length
      ? `people have ${open.length} decks open`
      : "nobody has a deck open";
    return {
      problem: `Say which deck: ${why}, so there's no one deck to pick. The decks, the one changed last first: ${deckLines(all)}.`,
    };
  }
  if (decks.has(given)) return given;
  const all = await listDecks(decks);
  const wanted = given.trim().toLowerCase();
  const named = all.filter(
    (d) => d.deck === wanted || d.title.trim().toLowerCase() === wanted,
  );
  if (named.length === 1) return named[0].deck;
  if (named.length > 1)
    return {
      problem: `${named.length} decks are called "${given}": ${deckLines(named)}. Give the id of the one you mean.`,
    };
  const near = all.filter(
    (d) =>
      isCloseTo(wanted, d.deck) || isCloseTo(wanted, d.title.toLowerCase()),
  );
  return {
    problem:
      `There's no deck called "${shownId(given)}".` +
      (near.length
        ? ` Did you mean ${near.slice(0, 3).map(deckLine).join(" or ")}?`
        : "") +
      ` The decks, the one changed last first: ${deckLines(all) || "none yet"}.`,
  };
}

// Tools take the deck as an id or a title, or not at all, and get its id.
function deckArg(decks: DeckSource) {
  return z
    .string()
    .max(1000)
    .optional()
    .transform(async (given, ctx) => {
      const found = await findDeck(decks, given);
      if (typeof found === "string") return found;
      ctx.addIssue({ code: "custom", message: found.problem });
      return z.NEVER;
    })
    .describe(
      "The deck: its id or its title, as list_decks shows them. Leave it out to use the deck people have open, when they have just one open.",
    );
}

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
    "The id of your proposal this revises, e.g. one rejected with a note (list_proposals needsRevision). Revising a pending one replaces it.",
  );

const linkField = z.strictObject({
  tableId: z.string().describe("A table's id, from read_tables."),
  row: z.number().int().min(0).describe("From 0; row 0 is the header row."),
  col: z.number().int().min(0).describe("From 0."),
  format: z
    .enum(NUMBER_FORMATS)
    .describe(
      "How the text writes the cell: plain as it is, number 4,600,000, currency $4,600,000, millions $4.6M, percent 62%.",
    ),
});

const boxFields = {
  text: z.string().max(MAX_TEXT).optional(),
  x: z
    .number()
    .min(-MAX_PX)
    .max(MAX_PX)
    .optional()
    .describe("Left edge in px; slide is 960 wide."),
  y: z
    .number()
    .min(-MAX_PX)
    .max(MAX_PX)
    .optional()
    .describe("Top edge in px; slide is 540 tall."),
  w: z
    .number()
    .min(0)
    .max(MAX_PX)
    .optional()
    .describe("Width in px. Only lines can be 0 wide or tall."),
  h: z.number().min(0).max(MAX_PX).optional(),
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
  fontSize: z.number().min(1).max(MAX_FONT_SIZE).optional(),
  // Letters, digits and the punctuation real font names use. The export
  // writes the name into PowerPoint's XML.
  font: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} .,'&()+_-]*$/u)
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
  strokeWidth: z
    .number()
    .min(0)
    .max(MAX_STROKE_WIDTH)
    .optional()
    .describe("Border width in px."),
  radius: z
    .number()
    .min(0)
    .max(MAX_PX)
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
  links: z
    .array(linkField)
    .max(100)
    .optional()
    .describe(
      "Ties numbers in the text to source-table cells, as people do in the editor, so lint flags a number once its cell changes. The text must show each cell in the link's format. Replaces the box's links: keep the ones read_deck shows that you want, or send [] to unlink.",
    ),
};

const colorField = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .describe('Hex color like "#0f172a".');

// How the renderer lays out text, from its own numbers, so agents can plan
// boxes that fit without guessing.
const TEXT_LAYOUT = `How text is laid out in a box (the editor, render_slide, lint_deck and the PowerPoint export all use this): text sits ${TEXT_PADDING} px in from every edge. Lines are fontSize × ${LINE_HEIGHT} × lineSpacing apart, and each line's baseline is ${BASELINE} × fontSize below the top of the line; with valign top the first line starts ${TEXT_PADDING} px below the box's top. Lines wrap within the box's width minus ${2 * TEXT_PADDING} px: at spaces and after a hyphen inside a word, as many words as fit, and a word wider than a whole line breaks between letters. Widths are the fonts' real character widths without kerning: exact for Arial, Helvetica, Times New Roman, Courier New and Calibri, to within 1/1000 em a letter for Cambria, and within a few percent for other fonts. In a list, each level indents ${LIST_INDENT} × fontSize, with the bullet or number hanging in the ${LIST_INDENT} × fontSize before the text; when the text isn't left aligned the bullet sits in the line instead. Text fits when lines × fontSize × ${LINE_HEIGHT} × lineSpacing + ${2 * TEXT_PADDING} px is at most the box's height. measure_text shows where lines break and how tall the text is.`;

const MEASURE_FIRST =
  "Check text fits with measure_text, which says how text is laid out, before you propose it.";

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
// Nothing is ever taken out of a deck, so withdrawn, rejected and earlier
// versions count too: else proposing and withdrawing in a loop could grow a
// deck until nobody can open it. Far more than an agent makes on one deck.
export const MAX_AGENT_PROPOSALS = 5000;
export const MAX_AGENT_BYTES = 100_000_000;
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

// Unknown fields are refused rather than dropped, so an agent never thinks a
// field it sent will reach the deck when it won't.
const changesField = z.strictObject(boxFields);

// One edit as agents write it, alone or in a change set.
const editField = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("update_box"),
    ...boxRef,
    changes: changesField,
  }),
  z.strictObject({
    kind: z.literal("add_box"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
      ),
    box: z.strictObject({ type: boxType, ...boxFields }),
    ref: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'A name for the new box, like "chart", so a set_animations edit later in this set can animate it.',
      ),
  }),
  z.strictObject({ kind: z.literal("delete_box"), ...boxRef }),
  z.strictObject({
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
  z.strictObject({
    kind: z.literal("set_background"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
      ),
    color: colorField,
  }),
  z.strictObject({
    kind: z.literal("set_transition"),
    slideId: z
      .string()
      .describe(
        "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds. The transition plays as this slide comes on.",
      ),
    ...transitionFields,
    // propose_slide_transition explains these at length already.
    custom: transitionFields.custom.describe(
      "Only for custom3d; see propose_slide_transition.",
    ),
    code: transitionFields.code.describe(
      "Only for code, and needed for it; see propose_slide_transition.",
    ),
  }),
  z.strictObject({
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

const editsField = z.array(editField).min(1).max(MAX_EDITS);

// preview_proposal and render_motion_frames take the same edits as
// propose_change_set. The edit schema is about 15 KB, and every tool's schema
// is sent to an agent before it starts, so they point to it and check edits
// themselves.
const sameEditsField = z
  .array(z.looseObject({ kind: z.string() }))
  .min(1)
  .max(MAX_EDITS)
  .describe(
    "Edits exactly as propose_change_set takes them (see its schema), applied in this order.",
  );

function parseEdits(edits: unknown): Edit[] | string {
  const parsed = editsField.safeParse(edits);
  return parsed.success
    ? parsed.data
    : `These edits aren't ones propose_change_set takes:\n${z.prettifyError(parsed.error)}`;
}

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

// A link to a cell that isn't there could only ever show as a lint warning,
// so it's refused while the agent can still fix it.
function linkProblem(deck: Deck, change: ProposedChange): string | null {
  const ops = opsOf(change);
  for (const [i, op] of ops.entries()) {
    const links =
      op.kind === "addElement"
        ? op.element.links
        : op.kind === "updateElement"
          ? op.changes.links
          : undefined;
    for (const [j, link] of (links ?? []).entries()) {
      const at =
        ops.length > 1 ? `Edit ${i + 1}, link ${j + 1}` : `Link ${j + 1}`;
      const table = deck.tables.find((t) => t.id === link.tableId);
      if (!table) {
        const tables = deck.tables.map((t) => `"${t.id}" (${t.name})`);
        return `${at}: there's no table "${link.tableId}". The deck's tables: ${tables.join(", ") || "none"}.`;
      }
      if (getCell(deck, link.tableId, link.row, link.col) === null)
        return `${at}: ${table.name} has no cell at row ${link.row}, column ${link.col}. Its rows are 0 to ${table.rows - 1} and its columns 0 to ${table.cols - 1}.`;
    }
  }
  return null;
}

// How many single-letter edits turn one id into the other.
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length];
}

// Longer than any id the deck gives out. A longer one can't be a typo of
// one, and comparing it with every id in the deck would hold up the server.
const MAX_ID = 64;

// An id as it goes in a message, cut short if it's too long to be real.
function shownId(id: string): string {
  return id.length > MAX_ID ? `${id.slice(0, MAX_ID)}…` : id;
}

// Whether a mistyped id may have meant `other`: a letter or two off, or cut
// short.
function isCloseTo(id: string, other: string): boolean {
  return (
    id.length <= MAX_ID &&
    ((id.length >= 4 && other.startsWith(id)) ||
      (Math.abs(other.length - id.length) <= 2 &&
        editDistance(id, other) <= (id.length > 5 ? 2 : 1)))
  );
}

function closeTo(id: string, ids: Iterable<string>): string {
  const close = [...ids].filter((other) => isCloseTo(id, other)).slice(0, 3);
  return close.length
    ? ` Did you mean ${close.map((c) => `"${c}"`).join(" or ")}?`
    : "";
}

// Says which box or slide an edit names that isn't there, or has changed
// since the agent read it. Without this the agent heard that a box it had
// mistyped "was deleted", and had to read the whole deck again to find out
// what changed.
function targetProblem(deck: Deck, change: ProposedChange): string | null {
  const ops = opsOf(change);
  const boxes = new Map<
    string,
    { el: SlideElement; slide: number; slideId: string }
  >();
  deck.slides.forEach((s, i) => {
    for (const el of s.elements)
      if (!boxes.has(el.id))
        boxes.set(el.id, { el, slide: i + 1, slideId: s.id });
  });
  const slideIds = new Set(deck.slides.map((s) => s.id));
  const refs = new Set<string>();
  // The slide each box an earlier edit adds goes on.
  const addedTo = new Map<string, string>();
  const noBox = (id: string) =>
    `no box "${shownId(id)}" on any slide of this deck.${closeTo(id, boxes.keys())}`;
  for (const [i, op] of ops.entries()) {
    const at = ops.length > 1 ? `Edit ${i + 1} of ${ops.length}: ` : "";
    if (op.kind === "updateElement" || op.kind === "deleteElement") {
      const found = boxes.get(op.elementId);
      if (!found) return `${at}There's ${noBox(op.elementId)}`;
      const version = elementVersion(found.el);
      if (version !== op.baseVersion)
        return `${at}Someone changed the box "${op.elementId}" on slide ${found.slide} after you read it, or the baseVersion is wrong: its version is "${version}" now. Read slide ${found.slide} again and retry.`;
    }
    if (onSlide(op) && !slideIds.has(op.slideId) && !refs.has(op.slideId))
      return `${at}There's no slide "${shownId(op.slideId)}" in this deck.${closeTo(op.slideId, slideIds)}`;
    if (op.kind === "setAnimations")
      for (const [j, step] of op.animations.entries()) {
        const found = boxes.get(step.elementId);
        const slideId = found?.slideId ?? addedTo.get(step.elementId);
        if (slideId === undefined && !refs.has(step.elementId))
          return `${at}Step ${j + 1}: there's ${noBox(step.elementId)}`;
        // A slide's animations only play its own boxes.
        if (slideId !== undefined && slideId !== op.slideId)
          return `${at}Step ${j + 1}: the box "${shownId(step.elementId)}" is on ${found ? `slide ${found.slide}` : "another slide"}, not the slide these animations are for. Animate a box on that slide instead.`;
      }
    if ((op.kind === "addSlide" || op.kind === "addElement") && op.ref)
      refs.add(op.ref);
    if (op.kind === "addElement" && op.ref) addedTo.set(op.ref, op.slideId);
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
    (change.kind === "changeSet" ? changeSetProblem(doc, change.ops) : null) ??
    targetProblem(deck, change);
  if (problem) return problem;
  const stale = staleReason(doc, change);
  if (stale) return `${stale} Read the deck again and retry.`;
  return pictureProblem(deck, change) ?? linkProblem(deck, change);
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

// Text is drawn about one SVG element a letter in a narrow box, so a dry
// run under the 1 MB request limit drew 20 MB or more and held up the server
// for a second. Far more text than real slides hold.
export const MAX_DRAWN_TEXT = 100_000;

// Why drawing these slides, this many times each, would be too much, or
// null if it's fine.
function tooMuchToDraw(slides: Slide[], times = 1): string | null {
  let letters = 0;
  for (const slide of slides)
    for (const el of slide.elements) letters += el.text.length * times;
  return letters > MAX_DRAWN_TEXT
    ? `That would draw ${letters} letters of text, more than the ${MAX_DRAWN_TEXT} one reply may. Preview fewer edits at once, or ask for fewer moments.`
    : null;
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

// Not indented: agents read JSON as well either way, and indenting made a big
// deck's reply a third bigger.
function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

function error(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// Box fields read_deck leaves out when they hold these, as most boxes' do.
// With every field, a box took about 1.3 KB, so a big deck didn't fit in one
// reply. Each is also add_box's default for every type, so a box copied from
// a read comes out the same.
export const LEFT_OUT: Partial<SlideElement> = {
  fontSize: 24,
  font: "Arial",
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  list: "none",
  lineSpacing: 1,
  radius: 0,
  rotation: 0,
  flipH: false,
  flipV: false,
  opacity: 1,
  src: "",
  links: [],
  name: "",
};

function boxForAgent(el: SlideElement) {
  const box: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(el)) {
    const usual = LEFT_OUT[key as keyof SlideElement];
    if (usual === undefined || !sameValue(value, usual)) box[key] = value;
  }
  box.version = elementVersion(el);
  return box;
}

function slideForAgent(slide: Slide, number: number) {
  return {
    number,
    id: slide.id,
    background: slide.background,
    notes: slide.notes,
    transition: slide.transition,
    animations: slide.animations,
    boxes: slide.elements.map(boxForAgent),
  };
}

// A slide in a word or two, for the outline: its title box's first line, or
// else the first line of the text nearest the top.
function slideTitle(slide: Slide): string {
  const texts = slide.elements.filter((el) => el.text.trim());
  const title =
    texts.find((el) => /title/i.test(el.name)) ??
    [...texts].sort((a, b) => a.y - b.y)[0];
  const line = title?.text.trim().split("\n")[0] ?? "";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

// A deck's content as wait_for_deck_change compares it. Proposals, requests
// and who is looking aren't part of it; wait_for_decision covers proposals.
interface DeckState {
  version: string;
  // Each slide's fingerprint by its id, in deck order.
  slides: Map<string, string>;
  tables: string;
}

// readDeck hands back the same object for a slide that hasn't changed, so
// each slide is fingerprinted once per change, not on every look.
const slideHashes = new WeakMap<Slide, string>();

function deckState(deck: Deck): DeckState {
  const slides = new Map(
    deck.slides.map((s) => {
      let hash = slideHashes.get(s);
      if (hash === undefined) {
        hash = hashText(JSON.stringify(s));
        slideHashes.set(s, hash);
      }
      return [s.id, hash];
    }),
  );
  const tables = hashText(JSON.stringify(deck.tables));
  return {
    version: hashText(JSON.stringify([...slides, tables])),
    slides,
    tables,
  };
}

// The deck states agents were given a version of, so wait_for_deck_change
// can say which slides changed since. Each MCP request has a server of its
// own, so they're kept here. The oldest go first past the cap.
const givenStates = new Map<string, DeckState>();
const MAX_GIVEN_STATES = 500;

function giveVersion(deckId: string, state: DeckState): string {
  const key = `${deckId} ${state.version}`;
  givenStates.delete(key);
  givenStates.set(key, state);
  if (givenStates.size > MAX_GIVEN_STATES)
    givenStates.delete(givenStates.keys().next().value!);
  return state.version;
}

function outlineLine(slide: Slide, number: number) {
  return {
    number,
    id: slide.id,
    title: slideTitle(slide),
    boxes: slide.elements.length,
  };
}

// What changed between two states of a deck, slide by slide.
function deckChanges(deck: Deck, before: DeckState, after: DeckState) {
  const slides = deck.slides
    .map((s, i) => outlineLine(s, i + 1))
    .filter((s) => before.slides.get(s.id) !== after.slides.get(s.id));
  const ids = [...after.slides.keys()].filter((id) => before.slides.has(id));
  const was = [...before.slides.keys()].filter((id) => after.slides.has(id));
  return {
    slides,
    removed: [...before.slides.keys()].filter((id) => !after.slides.has(id)),
    reordered: ids.some((id, i) => id !== was[i]),
    tables: before.tables !== after.tables,
  };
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

// Proposals never change what they propose, so each is measured once.
const opSizes = new WeakMap<ProposedChange, number>();
function opSize(op: ProposedChange) {
  let size = opSizes.get(op);
  if (size === undefined) {
    size = JSON.stringify(op).length;
    opSizes.set(op, size);
  }
  return size;
}

// The size of everything this agent has proposed in a deck, decided or not.
export function agentBytes(proposals: Proposal[], agentName: string): number {
  let bytes = 0;
  for (const p of proposals)
    if (p.agent.name === agentName) bytes += opSize(p.op);
  return bytes;
}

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
      bytes += opSize(p.op);
    }
  }
  return bytes;
}

// The request an agent is on: the one it names, or else the last one it
// claimed and hasn't finished.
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
  // Counts a wait, or says no with null. Its signal says when the agent
  // cancelled it; call done once it's over.
  startWait: (call: CallId) => Wait | null,
  // The notes this agent is revising from, by deck. Kept across calls,
  // since each call gets its own server.
  notes: Map<string, Notes>,
): McpServer {
  const server = new McpServer(
    { name: "redline", version: "0.1.0" },
    {
      instructions:
        "Redline is a slide editor where you propose edits and people accept or reject them. It holds several decks. Every tool takes `deck`: a deck's id or its title. list_decks lists them, the one changed last first, with who has each open now. Leave `deck` out to work on the deck people have open, when they have just one open; when the person names a deck, pass its name as they said it.",
    },
  );
  const deckId = deckArg(decks);

  // Runs a wait, unless this token already has too many going. It's told to
  // stop when the agent cancels it or goes away.
  const counted = async <T>(
    call: { signal: AbortSignal; requestId: CallId },
    wait: (signal: AbortSignal) => Promise<T>,
  ) => {
    const started = startWait(call.requestId);
    if (!started) return error(TOO_MANY_WAITS);
    try {
      return await wait(AbortSignal.any([call.signal, started.signal]));
    } finally {
      started.done();
    }
  };

  // Shows people where the agent is looking and, unless it is only
  // listening, the request it's on. While it has notes to revise from, its
  // reading and checking show as revising, so people see their note being
  // worked on through the whole gap before the revision comes.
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
    let shown = request ? { ...look, request } : look;
    const got = notes.get(deck);
    if (got && (isWaiting(look) || Date.now() >= got.until)) notes.delete(deck);
    else if (got && look.activity !== "proposing") {
      shown = { ...shown, activity: "revising", about: got.about };
      got.until = Date.now() + REVISE_MS;
    }
    decks.showAgent(deck, tokenId, agent, shown);
    noteUse(deck, shown);
  };

  // The agent has just been told of these decisions. Those rejected with a
  // note and not revised yet are what it's revising from now.
  const heard = (doc: Y.Doc, deck: string, decided: Proposal[]) => {
    const noted = decided.filter((p) => p.status === "rejected" && p.note);
    if (noted.length === 0) return;
    const revised = new Set(listProposals(doc).map((q) => q.revises));
    const fresh = noted.filter((p) => !revised.has(p.id));
    if (fresh.length === 0) return;
    const before = (notes.get(deck)?.about ?? []).filter(
      (a) => !fresh.some((p) => p.id === a.id),
    );
    notes.set(deck, {
      about: [
        ...before,
        // Enough to recognize it by; it goes to every editor.
        ...fresh.map((p) => ({ id: p.id, summary: p.summary.slice(0, 120) })),
      ],
      until: Date.now() + REVISE_MS,
    });
    // Where the first one was, until the agent reads something else.
    show(doc, deck, { ...lookAt(doc, fresh[0].op), activity: "revising" });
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
      const mine = all.filter((p) => p.agent.name === agent.name);
      if (mine.length >= MAX_AGENT_PROPOSALS)
        return error(
          `You have made ${MAX_AGENT_PROPOSALS} proposals in this deck, counting withdrawn, rejected and earlier versions, the most one agent may. Each stays in the deck for good. Nothing more can be proposed with this token here.`,
        );
      const revised =
        revises === undefined ? undefined : getProposal(doc, revises);
      // Revising a waiting proposal replaces it, so it adds none. Revising a
      // withdrawn or rejected one adds one.
      if (
        revised?.status !== "pending" &&
        mine.filter((p) => p.status === "pending").length >= MAX_PENDING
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
      if (agentBytes(all, agent.name) + size > MAX_AGENT_BYTES)
        return error(
          `Everything you have proposed in this deck, counting withdrawn, rejected and earlier versions, is near the ${MAX_AGENT_BYTES / 1_000_000} MB one agent may take up. Each stays in the deck for good. Propose smaller edits, or nothing more with this token here.`,
        );
      if (requestId) {
        const cant = cantWorkOn(getRequest(doc, requestId), agent);
        if (cant) return error(cant);
      }
      // A revision answers the request its earlier version did, unless
      // another agent has taken that request on since.
      const answered =
        requestId === undefined && revised?.requestId
          ? getRequest(doc, revised.requestId)
          : undefined;
      if (
        answered?.status === "claimed" &&
        answered.claimedBy &&
        answered.claimedBy.name !== agent.name
      )
        return error(
          `${answered.claimedBy.name} is working on the request ${revises} answers now. Propose a new edit instead.`,
        );
      const lint = lintChange(now, op).added;
      let proposal;
      if (revises) {
        const result = reviseProposal(doc, agent, revises, text, op, requestId);
        if (!result.ok)
          return error(`Can't revise ${revises}: ${result.reason}`);
        proposal = result.proposal;
        const got = notes.get(deck);
        if (got) {
          got.about = got.about.filter((a) => a.id !== revises);
          if (got.about.length === 0) notes.delete(deck);
        }
      } else {
        proposal = addProposal(doc, agent, text, op, requestId);
      }
      // Answering an open request picks it up, so people see who's on it.
      if (proposal.requestId) claimRequest(doc, proposal.requestId, agent);
      return json({
        proposalId: proposal.id,
        // Said, as `deck` may have been left out or given as a title.
        deck,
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
        "Read a deck's slides and boxes: all of them, some (slides), or an outline of one line per slide. On a big deck, read the outline first and then the slides you need. Each box has a `version`; pass it as `baseVersion` when you propose changing or deleting that box, so edits to a box someone changed since are held instead of overwriting them. A box leaves out fields that hold these: " +
        JSON.stringify(LEFT_OUT) +
        ". Slides are 960x540 px; measure_text says how text is laid out. The outline and a whole-deck read give a `deckVersion` for wait_for_deck_change.",
      inputSchema: z.strictObject({
        deck: deckId,
        slides: z
          .array(z.number().int().positive())
          .min(1)
          .max(1000)
          .optional()
          .describe("Read only these slides, numbered from 1."),
        slide: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Read only this slide. Same as slides: [n]."),
        outline: z
          .boolean()
          .optional()
          .describe(
            "Only each slide's number, id, title and how many boxes it has.",
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ deck, slides, slide, outline }) =>
      decks.withDeck(deck, (doc) => {
        const shown = shownSlides(doc);
        const numbers = slides ?? (slide === undefined ? undefined : [slide]);
        const missing = numbers?.find((n) => !shown[n - 1]);
        if (missing !== undefined)
          return error(
            `There is no slide ${missing}; the deck has ${shown.length}.`,
          );
        if (outline && numbers)
          return error("An outline is of the whole deck; leave out slides.");
        if (numbers) {
          // Only the slides in the reply are read.
          const read = numbers.map((n) => slideToJSON(shown[n - 1]));
          show(doc, deck, {
            activity: "reading",
            ...(read.length === 1 ? { slideId: read[0].id } : {}),
          });
          return json({
            slideCount: shown.length,
            slides: read.map((s, i) => slideForAgent(s, numbers[i])),
          });
        }
        const all = readDeck(doc);
        show(doc, deck, { activity: "reading" });
        return json({
          deck,
          title: deckTitle(doc, deck),
          slideCount: all.slides.length,
          deckVersion: giveVersion(deck, deckState(all)),
          slides: all.slides.map((s, i) =>
            outline ? outlineLine(s, i + 1) : slideForAgent(s, i + 1),
          ),
        });
      }),
  );

  server.registerTool(
    "read_tables",
    {
      description:
        "Read the deck's source tables. Numbers on slides can be linked to these cells; row 0 is the header row.",
      inputSchema: z.strictObject({ deck: deckId }),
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
        "Render one slide to SVG, exactly as the editor shows it. Each line of text is its own <tspan>, broken where the editor and the export break it; bullets and numbers are in a <text> of their own. measure_text says how text is laid out.",
      inputSchema: z.strictObject({
        deck: deckId,
        slide: z.number().int().positive().describe("Slide number, from 1."),
      }),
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
      inputSchema: z.strictObject({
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
      }),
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
      inputSchema: z.strictObject({ deck: deckId }),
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
        'List proposals on a deck and whether people accepted or rejected them, oldest first. A rejection can carry a `note` saying why ("too wordy", "keep the brand blue"). Check for those with needsRevision, then read the deck again and send a revised proposal with `revises` set to the rejected one\'s id. `version` counts from 1 along each chain of revisions; `revisedBy` is the next version. A change set shows how many edits it holds, and a pending proposal the boxes it changes or deletes (`boxes`), so you can leave those to it. Each is listed briefly, leaving out what is empty; `detail` gives every field. ' +
        PARTIAL,
      inputSchema: z.strictObject({
        deck: deckId,
        mine: z.boolean().optional().describe("Only your own proposals."),
        status: z
          .enum(["pending", "accepted", "rejected", "superseded", "withdrawn"])
          .optional()
          .describe("Only proposals with this status."),
        needsRevision: z
          .boolean()
          .optional()
          .describe(
            "Only your own proposals that were rejected with a note and not yet revised, in detail with what each proposed.",
          ),
        detail: z
          .boolean()
          .optional()
          .describe("Every field of each, partial accepts included."),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ deck, mine, status, needsRevision, detail }) =>
      decks.withDeck(deck, (doc) => {
        const all = listProposals(doc);
        const revisedBy = new Map(all.map((p) => [p.revises, p.id]));
        const versions = chainVersions(all);
        const find = deckFinder(doc);
        const shown = all.filter(
          (p) =>
            (!mine || p.agent.name === agent.name) &&
            (!status || p.status === status) &&
            (!needsRevision ||
              (p.agent.name === agent.name &&
                p.status === "rejected" &&
                p.note &&
                !revisedBy.has(p.id))),
        );
        if (needsRevision) heard(doc, deck, shown);
        return json(
          shown.map((p) => {
            const stale =
              p.status === "pending"
                ? staleReason(doc, p.op, undefined, find)
                : null;
            const boxes =
              p.status === "pending"
                ? [
                    ...new Set(
                      opsOf(p.op).flatMap((op) =>
                        op.kind === "updateElement" ||
                        op.kind === "deleteElement"
                          ? [op.elementId]
                          : [],
                      ),
                    ),
                  ]
                : [];
            const full = {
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
              ...(boxes.length ? { boxes } : {}),
              ...partialResult(p),
              stale,
              // So an agent can see exactly what it proposed before revising.
              ...(needsRevision ? { op: p.op } : {}),
            };
            if (detail || needsRevision) return full;
            // A busy deck has hundreds of proposals, so each is cut to what
            // tells them apart.
            const { taken, left, ...rest } = full;
            return Object.fromEntries(
              Object.entries({
                ...rest,
                partly: taken && left ? partialNote(p) : null,
              }).filter(
                ([key, value]) =>
                  value !== null && !(key === "version" && value === 1),
              ),
            );
          }),
        );
      }),
  );

  server.registerTool(
    "propose_update_box",
    {
      description:
        "Propose changing a box's text, position, size, colors, font, alignment, bullets, spacing, border, corners, rotation, transparency or linked numbers. A person must accept it before it reaches the deck. " +
        MEASURE_FIRST,
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        ...boxRef,
        changes: changesField,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
        "Propose adding a text box, shape, line or arrow to a slide, its numbers linked to source-table cells if you give `links`. A person must accept it before it reaches the deck. " +
        MEASURE_FIRST,
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        type: boxType,
        ...boxFields,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        ...boxRef,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        position: slidePosition(""),
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        includeDone: z.boolean().default(false),
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        seconds: z
          .number()
          .min(0)
          .max(55)
          .default(25)
          .describe("How long to wait before giving up, at most 55."),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ deck, seconds }, call) =>
      counted(call, async (signal) => {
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
      inputSchema: z.strictObject({ deck: deckId, requestId: z.string() }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        requestId: z.string(),
        note: z
          .string()
          .max(500)
          .optional()
          .describe("One line for the person who asked, such as what you did."),
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        edits: editsField.describe(
          `The edits, applied in this order. At most ${MAX_EDITS}; split a bigger restyle into one set per section.`,
        ),
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        color: colorField,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        ...transitionFields,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        animations: animationsField,
        revises: revisesField,
        requestId: requestIdField,
      }),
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
      inputSchema: z.strictObject({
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
        edits: sameEditsField.optional(),
      }),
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
            const parsed = parseEdits(edits);
            if (typeof parsed === "string") return error(parsed);
            change = editsToChange(parsed);
            if (typeof change === "string") return error(change);
            const problem = proposalProblem(doc, shown, change);
            if (problem) return error(problem);
          }
          shown = proposedDeck(shown, change);
        }
        const found = shown.slides[slide - 1];
        if (!found) return error(`There is no slide ${slide}.`);
        const before = shown.slides[slide - 2];
        const tooMuch = tooMuchToDraw(
          what === "transition" && before ? [before, found] : [found],
          at?.length ?? DEFAULT_AT.length,
        );
        if (tooMuch) return error(tooMuch);
        show(doc, deck, {
          activity: "checking",
          ...(findSlide(doc, found.id) ? { slideId: found.id } : {}),
        });
        const result =
          what === "transition"
            ? transitionFrames(before ?? null, found, at)
            : animationFrames(found, at);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                ...result.summary,
                frames: result.frames.map((f) => ({ ...f, svg: undefined })),
                note: "Each frame's SVG follows, in this order.",
              }),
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
      inputSchema: z.strictObject({
        deck: deckId,
        proposalId: z
          .string()
          .optional()
          .describe("A pending proposal's id. Leave out for a dry run."),
        edits: sameEditsField
          .optional()
          .describe(
            "For a dry run: edits exactly as propose_change_set takes them (see its schema), applied in this order.",
          ),
      }),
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
          const parsed = parseEdits(edits);
          if (typeof parsed === "string") return error(parsed);
          change = editsToChange(parsed);
          if (typeof change === "string") return error(change);
          const problem = proposalProblem(doc, now, change);
          if (problem) return error(problem);
        }
        show(doc, deck, { ...lookAt(doc, change), activity: "checking" });
        const after = proposedDeck(now, change);
        const touched = touchedSlides(now, change).map((t) => ({
          ...t,
          slide: after.slides.find((s) => s.id === t.id)!,
        }));
        const tooMuch = tooMuchToDraw(touched.map((t) => t.slide));
        if (tooMuch) return error(tooMuch);
        const slides = touched.map((t) => ({
          number: t.number,
          isNew: t.isNew,
          svg: renderSlideSvg(t.slide),
        }));
        const summary = {
          ...(proposalId ? { proposalId, stale } : {}),
          lint: lintChange(now, change),
          slides: slides.map(({ number, isNew }) => ({ number, isNew })),
          note: "Each slide's SVG follows, in this order.",
        };
        return {
          content: [
            { type: "text" as const, text: JSON.stringify(summary) },
            ...slides.map((s) => ({ type: "text" as const, text: s.svg })),
          ],
        };
      }),
  );

  server.registerTool(
    "list_decks",
    {
      description:
        "List the decks you can reach, the one changed last first: each one's id and title (either names it as `deck`), slide count, the people who have it open now, when it last changed, how many requests from people wait for you to pick up, and how many proposals (and how many of yours) wait for a decision.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    async () =>
      json(
        await listDecks(decks, (doc) => {
          const pending = listProposals(doc).filter(
            (p) => p.status === "pending",
          );
          return {
            openRequests: listRequests(doc).filter(
              (r) => r.status === "open" && isFor(r, agent.name),
            ).length,
            pendingProposals: pending.length,
            yourPendingProposals: pending.filter(
              (p) => p.agent.name === agent.name,
            ).length,
          };
        }),
      ),
  );

  server.registerTool(
    "wait_for_decision",
    {
      description:
        "Wait until a person accepts or rejects one of your proposals, instead of calling list_proposals again and again. Returns the ones decided (with any note a rejection carries) and the ones still waiting; `decided` is empty if none was decided in time. Proposals already decided count, so nothing decided between your calls is missed when you name them. `stale` lists waiting ones that no longer fit the deck because someone edited what they change, with why; it also returns when one goes stale, so you can revise it with `revises`. " +
        PARTIAL,
      inputSchema: z.strictObject({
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
      }),
      annotations: { readOnlyHint: true },
    },
    ({ deck, proposalIds, seconds }, call) =>
      counted(call, async (signal) => {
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
        let shown = { at: -Infinity, count: 0 };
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
            const told: Proposal[] = [];
            const pending = [];
            const stale = [];
            let lastPending: AboutProposal[] = [];
            for (const id of ids) {
              const p = getProposal(doc, id);
              if (p?.status === "pending") {
                pending.push(id);
                lastPending = [{ id, summary: p.summary.slice(0, 120) }];
                if (!staleNow.has(id))
                  staleNow.set(id, staleReason(doc, p.op, undefined, find));
                const reason = staleNow.get(id);
                if (reason) stale.push({ id, reason });
                continue;
              }
              if (p) told.push(p);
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
            // Shown waiting on people for as long as the wait lasts, like
            // wait_for_request, so it doesn't drop out of the editor. Not
            // once a decision has come, which ends the wait.
            const count = pending.length;
            if (
              count > 0 &&
              decided.length === 0 &&
              (count !== shown.count ||
                Date.now() - shown.at >= LISTEN_REFRESH_MS)
            ) {
              show(doc, deck, {
                activity: "waiting",
                waitingOn: count,
                // The one it waits on, named, when there's only one.
                ...(count === 1 ? { about: lastPending } : {}),
              });
              shown = { at: Date.now(), count };
            }
            heard(doc, deck, told);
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

  server.registerTool(
    "wait_for_deck_change",
    {
      description:
        "Wait until the deck changes, instead of reading it again and again: a slide or box edited, added, moved or deleted, a source table changed, or a proposal accepted. Give the deckVersion from read_deck (outline or whole deck) or from your last wait as `since`, and it returns at once if the deck changed after that, so nothing between your calls is missed. Returns the new deckVersion and each changed or added slide as an outline line, so you can read just those; `removed` lists the ids of deleted slides, `reordered` says slides moved, and `tables` says a source table changed. `changed` is false if nothing changed in time.",
      inputSchema: z.strictObject({
        deck: deckId,
        since: z
          .string()
          .optional()
          .describe("A deckVersion. Leave out to wait for the next change."),
        seconds: z
          .number()
          .min(0)
          .max(55)
          .default(25)
          .describe("How long to wait before giving up, at most 55."),
      }),
      annotations: { readOnlyHint: true },
    },
    ({ deck, since, seconds }, call) =>
      counted(call, async (signal) => {
        const deadline = Date.now() + seconds * 1000;
        let shownAt = -Infinity;
        // What `since` stands for; null when it's a version this server
        // didn't give out or has forgotten.
        let before: DeckState | null | undefined;
        // Reading and hashing the deck every poll adds up over many waits,
        // so it's only done when the document has had an update since.
        let seen = "";
        for (;;) {
          if (revoked()) return error(REVOKED);
          const reply = await decks.withDeck(deck, (doc) => {
            // Shown again before it fades, for as long as the wait lasts.
            if (Date.now() - shownAt >= LISTEN_REFRESH_MS) {
              show(doc, deck, { activity: "reading" });
              shownAt = Date.now();
            }
            const vector = Y.encodeStateVector(doc).join();
            if (before !== undefined && vector === seen) return null;
            seen = vector;
            const now = readDeck(doc);
            const state = deckState(now);
            if (before === undefined) {
              before =
                since === undefined || since === state.version
                  ? state
                  : (givenStates.get(`${deck} ${since}`) ?? null);
              if (before === state) giveVersion(deck, state);
            }
            if (before?.version === state.version) return null;
            return {
              changed: true,
              deckVersion: giveVersion(deck, state),
              slideCount: now.slides.length,
              ...(before
                ? deckChanges(now, before, state)
                : {
                    note: "That deckVersion is too old to compare with, so read the outline again.",
                  }),
            };
          });
          if (reply) return json(reply);
          if (Date.now() >= deadline || signal.aborted)
            return json({ changed: false, deckVersion: before?.version });
          await new Promise((r) => setTimeout(r, WAIT_POLL_MS));
        }
      }),
  );

  server.registerTool(
    "withdraw_proposal",
    {
      description:
        "Take back one of your proposals that's still waiting, such as one held as stale that you've moved on from, so people don't have to reject it. This doesn't change the deck.",
      inputSchema: z.strictObject({ deck: deckId, proposalId: z.string() }),
    },
    ({ deck, proposalId }) =>
      decks.withDeck(deck, (doc) => {
        const result = withdrawProposal(doc, proposalId, agent);
        return result.ok
          ? json({ withdrawn: proposalId })
          : error(result.reason);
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
  // How many waits each token has going now, by token id.
  const waiting = new Map<string, number>();
  // Each wait going now, by token and the id of the call that started it.
  // Every request gets its own server, so a cancel, which comes in a request
  // of its own, reaches the wait only through here.
  const waits = new Map<string, AbortController>();
  // The notes each token is revising from, by token id and then deck.
  const notes = new Map<string, Map<string, Notes>>();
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
    const waitKey = (call: unknown) => `${tokenId} ${JSON.stringify(call)}`;
    for (const message of [req.body].flat())
      if (message?.method === "notifications/cancelled")
        waits.get(waitKey(message.params?.requestId))?.abort();
    // Waits this request started, stopped if the agent hangs up.
    const started = new Set<AbortController>();
    if (!notes.has(tokenId)) notes.set(tokenId, new Map());
    const server = createMcpServer(
      tokenId,
      agent,
      decks,
      (deckId, look) => noteUse(tokenId, deckId, look),
      () => !getTokens().some((t) => t.id === tokenId),
      (call) => {
        const n = waiting.get(tokenId) ?? 0;
        if (n >= MAX_WAITS) return null;
        waiting.set(tokenId, n + 1);
        const stop = new AbortController();
        const key = waitKey(call);
        waits.set(key, stop);
        started.add(stop);
        return {
          signal: stop.signal,
          done: () => {
            const left = waiting.get(tokenId)! - 1;
            if (left > 0) waiting.set(tokenId, left);
            else waiting.delete(tokenId);
            if (waits.get(key) === stop) waits.delete(key);
            started.delete(stop);
          },
        };
      },
      notes.get(tokenId)!,
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      for (const stop of started) stop.abort();
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  router.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").end();
  });
  // Express's own error page, for a body that isn't JSON or is over the
  // limit, shows a stack trace with this machine's paths unless NODE_ENV is
  // production, which `npm start` doesn't set.
  router.use(
    "/mcp",
    (
      err: { status?: unknown },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) return next(err);
      const status = typeof err?.status === "number" ? err.status : 500;
      res.status(status).json({
        jsonrpc: "2.0",
        error:
          status === 413
            ? { code: -32600, message: "The request is over 1 MB." }
            : status < 500
              ? { code: -32700, message: "Parse error: the body isn't JSON." }
              : { code: -32603, message: "Something went wrong in Redline." },
        id: null,
      });
    },
  );
  return router;
}
