import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  type Deck,
  deleteElement,
  elementVersion,
  getElement,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import {
  acceptProposal,
  acceptsMap,
  addProposal,
  type Agent,
  canOverride,
  chainVersions,
  getProposal,
  listProposals,
  partsOf,
  type Proposal,
  type ProposalOp,
  type ProposedChange,
  proposalsMap,
  rejectProposal,
  reviseProposal,
  staleReason,
  watchAccepts,
  withdrawProposal,
} from "../src/shared/proposals";
import { layoutText } from "../src/shared/render";
import { requestsMap } from "../src/shared/requests";
import { createUndoManager } from "../src/shared/undo";
import {
  CLAUDE,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

// Properties of the core rules, checked on inputs fast-check makes up and,
// when one fails, shrinks to the smallest case that still fails. The seed of
// a failure is printed with it; FC_SEED replays it. PROPERTY_RUNS sets how
// many inputs each property tries, e.g. 1000 for a longer search.
const RUNS = Number(process.env.PROPERTY_RUNS ?? 100);
const settings = {
  numRuns: RUNS,
  ...(process.env.FC_SEED ? { seed: Number(process.env.FC_SEED) } : {}),
};
// Enough for a slow machine at the default runs, and more for more.
const TIMEOUT = Math.max(30_000, RUNS * 100);

const AGENTS: Agent[] = [
  { name: "Claude", color: "#f97316" },
  { name: "Claude (Sam)", color: "#a855f7" },
];
const PEOPLE = ["Alex", "Jordan", "Sam"];

// Two slides of boxes with fixed ids, so made-up proposals can name them.
const SLIDES = ["s1", "s2"];
const BOXES = ["b1", "b2", "b3", "b4"];

function baseDeck() {
  const doc = new Y.Doc();
  addSlide(doc, { id: "s1" });
  addSlide(doc, { id: "s2" });
  for (const [i, id] of BOXES.entries())
    addElement(doc, i < 3 ? "s1" : "s2", {
      id,
      type: "text",
      text: `Box ${i + 1}`,
      x: 40 * i,
    });
  return doc;
}

// The changes an update might make. Position and size come in pairs, the way
// a person takes them.
const changesArb = fc
  .record(
    {
      text: fc.string({ maxLength: 12 }),
      color: fc.constantFrom("#b91c1c", "#1d4ed8", "#15803d"),
      position: fc.tuple(fc.nat(900), fc.nat(500)),
      size: fc.tuple(fc.integer({ min: 20, max: 400 }), fc.nat(200)),
      bold: fc.boolean(),
    },
    { requiredKeys: [] },
  )
  .filter((c) => Object.keys(c).length > 0)
  .map(({ position, size, ...rest }) => ({
    ...rest,
    ...(position ? { x: position[0], y: position[1] } : {}),
    ...(size ? { w: size[0], h: size[1] } : {}),
  }));

// One edit, as a recipe: its base version is read from the deck when it's
// proposed, and `stale` makes it as if the agent read an older deck.
const editArb = fc.oneof(
  fc.record({
    kind: fc.constant("update" as const),
    box: fc.constantFrom(...BOXES),
    changes: changesArb,
    stale: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("delete" as const),
    box: fc.constantFrom(...BOXES),
    stale: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("add" as const),
    slide: fc.constantFrom(...SLIDES),
    x: fc.nat(900),
  }),
  fc.record({
    kind: fc.constant("background" as const),
    slide: fc.constantFrom(...SLIDES),
    color: fc.constantFrom("#0f172a", "#fef3c7"),
  }),
  fc.record({ kind: fc.constant("slide" as const), index: fc.nat(3) }),
);
type Edit = typeof editArb extends fc.Arbitrary<infer T> ? T : never;

const changesOf = (edit: fc.Arbitrary<Edit>) =>
  fc.oneof(
    { weight: 3, arbitrary: edit.map((e) => [e]) },
    { weight: 1, arbitrary: fc.array(edit, { minLength: 2, maxLength: 3 }) },
  );
const changeArb = changesOf(editArb);

function toOp(doc: Y.Doc, edit: Edit): ProposalOp {
  const version = (box: string) => {
    const el = getElement(doc, box);
    return el && !("stale" in edit && edit.stale)
      ? elementVersion(el)
      : "00000000";
  };
  switch (edit.kind) {
    case "update":
      return {
        kind: "updateElement",
        elementId: edit.box,
        baseVersion: version(edit.box),
        changes: edit.changes,
      };
    case "delete":
      return {
        kind: "deleteElement",
        elementId: edit.box,
        baseVersion: version(edit.box),
      };
    case "add":
      return {
        kind: "addElement",
        slideId: edit.slide,
        element: { type: "rect", x: edit.x },
      };
    case "background":
      return { kind: "setBackground", slideId: edit.slide, color: edit.color };
    case "slide":
      return { kind: "addSlide", index: edit.index };
  }
}

function toChange(doc: Y.Doc, edits: Edit[]): ProposedChange {
  const ops = edits.map((e) => toOp(doc, e));
  return ops.length === 1 ? ops[0] : { kind: "changeSet", ops };
}

const deckJson = (doc: Y.Doc) => JSON.stringify(readDeck(doc));
const statuses = (doc: Y.Doc) =>
  Object.fromEntries(listProposals(doc).map((p) => [p.id, p.status]));

// Any subset of a proposal's parts, picked by bits.
function someParts(p: Proposal, bits: number): string[] {
  return partsOf(p.op)
    .map((part) => part.key)
    .filter((_, i) => (bits >> i) & 1);
}

describe("property: the proposal lifecycle stays consistent", () => {
  const actionArb = fc.oneof(
    fc.record({
      kind: fc.constant("propose" as const),
      agent: fc.nat(1),
      change: changeArb,
    }),
    fc.record({
      kind: fc.constant("revise" as const),
      agent: fc.nat(1),
      pick: fc.nat(),
      change: changeArb,
    }),
    fc.record({
      kind: fc.constant("withdraw" as const),
      agent: fc.nat(1),
      pick: fc.nat(),
    }),
    fc.record({
      kind: fc.constant("accept" as const),
      pick: fc.nat(),
      parts: fc.option(fc.nat(255)),
      override: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant("reject" as const),
      pick: fc.nat(),
      note: fc.string({ maxLength: 8 }),
    }),
    fc.record({
      kind: fc.constant("edit" as const),
      box: fc.constantFrom(...BOXES),
      changes: changesArb,
      remove: fc.boolean(),
    }),
  );

  it(
    "changes the deck only on a person's accept or edit, and moves each proposal out of pending at most once",
    () => {
      fc.assert(
        fc.property(
          fc.array(actionArb, { minLength: 1, maxLength: 25 }),
          (actions) => {
            const doc = baseDeck();
            // The first status each proposal left pending for, if any.
            const decided = new Map<string, string>();
            for (const action of actions) {
              const before = deckJson(doc);
              const all = listProposals(doc);
              const pick = "pick" in action ? action.pick : 0;
              const picked = all.length ? all[pick % all.length] : null;
              let deckMayChange = false;
              switch (action.kind) {
                case "propose":
                  addProposal(
                    doc,
                    AGENTS[action.agent],
                    "edit",
                    toChange(doc, action.change),
                  );
                  break;
                case "revise": {
                  if (!picked) break;
                  const agent = AGENTS[action.agent];
                  const result = reviseProposal(
                    doc,
                    agent,
                    picked.id,
                    "revised",
                    toChange(doc, action.change),
                  );
                  const revisable =
                    picked.agent.name === agent.name &&
                    picked.status !== "accepted" &&
                    !all.some((p) => p.revises === picked.id);
                  expect(result.ok).toBe(revisable);
                  break;
                }
                case "withdraw": {
                  if (!picked) break;
                  const agent = AGENTS[action.agent];
                  const result = withdrawProposal(doc, picked.id, agent);
                  expect(result.ok).toBe(
                    picked.status === "pending" &&
                      picked.agent.name === agent.name,
                  );
                  break;
                }
                case "accept": {
                  if (!picked) break;
                  const take =
                    action.parts === null
                      ? undefined
                      : someParts(picked, action.parts);
                  const stale = staleReason(doc, picked.op) !== null;
                  const overridable = canOverride(doc, picked.op);
                  const result = acceptProposal(doc, picked.id, "Alex", {
                    overrideStale: action.override,
                    take,
                  });
                  deckMayChange = result.ok;
                  if (picked.status !== "pending")
                    expect(result.ok).toBe(false);
                  else if (!take) {
                    // A whole proposal goes in only if nothing changed under
                    // it, or a person chose to apply it anyway and it still can.
                    expect(result.ok).toBe(
                      !stale || (action.override && overridable),
                    );
                    if (result.ok && picked.op.kind === "updateElement")
                      expect(
                        getElement(doc, picked.op.elementId),
                      ).toMatchObject(picked.op.changes);
                  }
                  if (result.ok) {
                    const now = listProposals(doc).find(
                      (p) => p.id === picked.id,
                    )!;
                    const keys = partsOf(picked.op).map((p) => p.key);
                    if (now.acceptedParts) {
                      expect(now.acceptedParts.length).toBeGreaterThan(0);
                      expect(now.acceptedParts.length).toBeLessThan(
                        keys.length,
                      );
                      for (const key of now.acceptedParts)
                        expect(keys).toContain(key);
                    }
                  }
                  break;
                }
                case "reject": {
                  if (!picked) break;
                  const result = rejectProposal(
                    doc,
                    picked.id,
                    "Jordan",
                    action.note,
                  );
                  expect(result.ok).toBe(picked.status === "pending");
                  if (result.ok) {
                    const now = listProposals(doc).find(
                      (p) => p.id === picked.id,
                    )!;
                    expect(now.note).toBe(action.note.trim() || undefined);
                  }
                  break;
                }
                case "edit":
                  deckMayChange = true;
                  if (action.remove) deleteElement(doc, action.box);
                  else updateElement(doc, action.box, action.changes);
                  break;
              }
              if (!deckMayChange) expect(deckJson(doc)).toBe(before);

              const now = listProposals(doc);
              const versions = chainVersions(now);
              for (const p of now) {
                // Out of pending once, and never back or on to another status.
                if (p.status !== "pending") {
                  const first = decided.get(p.id) ?? p.status;
                  decided.set(p.id, first);
                  expect(p.status).toBe(first);
                } else expect(decided.has(p.id)).toBe(false);
                if (p.status === "accepted" || p.status === "rejected")
                  expect(PEOPLE).toContain(p.decidedBy);
                if (p.status === "superseded" || p.status === "withdrawn")
                  expect(p.decidedBy).toBe(p.agent.name);
                if (p.status === "superseded")
                  expect(now.some((q) => q.revises === p.id)).toBe(true);
                // Each chain of revisions is one line.
                expect(versions.get(p)).toBeGreaterThan(0);
                expect(now.filter((q) => q.revises === p.id).length <= 1).toBe(
                  true,
                );
              }
              // One live version per chain, so nobody can accept two.
              const pendingFirsts = now
                .filter((p) => p.status === "pending")
                .map((p) => {
                  let first = p;
                  while (first.revises)
                    first = now.find((q) => q.id === first.revises)!;
                  return first.id;
                });
              expect(new Set(pendingFirsts).size).toBe(pendingFirsts.length);
            }
          },
        ),
        settings,
      );
    },
    TIMEOUT,
  );
});

describe("property: people deciding at once converge on a deck someone reviewed", () => {
  // The deck with its proposals, as everyone first loads it.
  function start(changes: Edit[][]) {
    const base = baseDeck();
    const ids = changes.map(
      (edits, i) =>
        addProposal(base, AGENTS[i % 2], `p${i}`, toChange(base, edits)).id,
    );
    return { base, ids };
  }
  const copy = (doc: Y.Doc) => {
    const d = new Y.Doc();
    Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
    return d;
  };
  // Whatever `to` hasn't seen yet, in one message, as a provider sends it.
  const send = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

  // Concurrent adds land in an order Yjs picks, not the order decided, so the
  // replay is compared ignoring the order of slides and boxes.
  const unordered = (deck: Deck) =>
    deck.slides
      .map((s) => ({
        ...s,
        elements: [...s.elements].sort((a, b) => a.id.localeCompare(b.id)),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

  // No deleted boxes: one a taken-back accept deleted comes back as a new
  // copy, so an edit sent to the old one at that moment is lost, like an
  // edit in flight (README, Known limits).
  const noDeleteArb = editArb.filter((e) => e.kind !== "delete");
  // No "Apply anyway": an accept stacked on another person's accept of the
  // same box that hasn't arrived yet meets it like two people typing at
  // once, which README lists as a known limit.
  const stepArb = fc.record({
    who: fc.nat(2),
    kind: fc.constantFrom("accept", "acceptPart", "reject", "receive"),
    pick: fc.nat(),
    parts: fc.nat(255),
  });

  it(
    "reaches the same deck everywhere, equal to applying only the accepted proposals in the order they were decided",
    () => {
      fc.assert(
        fc.property(
          fc.array(changesOf(noDeleteArb), { minLength: 1, maxLength: 5 }),
          fc.integer({ min: 2, max: 3 }),
          fc.array(stepArb, { minLength: 1, maxLength: 30 }),
          (changes, people, steps) => {
            const { base, ids } = start(changes);
            const hub = copy(base);
            watchAccepts(hub);
            const editors = Array.from({ length: people }, () => copy(hub));
            for (const step of steps) {
              const doc = editors[step.who % people];
              const id = ids[step.pick % ids.length];
              const name = PEOPLE[step.who % people];
              const p = listProposals(doc).find((q) => q.id === id)!;
              // Two people taking parts of one proposal at the same moment
              // can leave a mix when the parts write the same field: a
              // known limit. Both taking all of it is still tried.
              const elsewhere = getProposal(hub, id);
              const partly =
                step.kind === "acceptPart" ||
                elsewhere?.acceptedParts !== undefined;
              if (
                partly &&
                elsewhere?.status === "accepted" &&
                p.status === "pending" &&
                (step.kind === "accept" || step.kind === "acceptPart")
              )
                continue;
              if (step.kind === "accept") acceptProposal(doc, id, name);
              if (step.kind === "acceptPart")
                acceptProposal(doc, id, name, {
                  take: someParts(p, step.parts),
                });
              if (step.kind === "reject") rejectProposal(doc, id, name, "no");
              // Editors send each decision as they make it, and hear back
              // from the server whenever it gets to them.
              if (step.kind === "receive") send(hub, doc);
              else send(doc, hub);
            }
            // Then everyone hears everything, including what the server
            // settled.
            for (const doc of editors) send(hub, doc);

            const expected = deckJson(hub);
            for (const doc of editors) {
              expect(deckJson(doc)).toBe(expected);
              expect(statuses(doc)).toEqual(statuses(hub));
            }

            // Never a mix nobody reviewed: the deck is the first deck with
            // exactly the accepted proposals (or the parts taken) applied.
            const replay = copy(base);
            const accepted = listProposals(hub)
              .filter((p) => p.status === "accepted")
              .sort(
                (a, b) =>
                  a.decidedAt! - b.decidedAt! || a.id.localeCompare(b.id),
              );
            for (const p of accepted)
              expect(
                acceptProposal(replay, p.id, "replay", {
                  overrideStale: true,
                  take: p.acceptedParts,
                }),
              ).toEqual({ ok: true });
            expect(unordered(readDeck(replay))).toEqual(
              unordered(readDeck(hub)),
            );
          },
        ),
        settings,
      );
    },
    TIMEOUT,
  );
});

describe("property: undo restores exactly", () => {
  const actionArb = fc.oneof(
    fc.record({
      kind: fc.constant("edit" as const),
      box: fc.constantFrom(...BOXES),
      changes: changesArb,
    }),
    fc.record({
      kind: fc.constant("remove" as const),
      box: fc.constantFrom(...BOXES),
    }),
    fc.record({
      kind: fc.constant("add" as const),
      slide: fc.constantFrom(...SLIDES),
      x: fc.nat(900),
    }),
    fc.record({
      kind: fc.constant("accept" as const),
      pick: fc.nat(),
      parts: fc.option(fc.nat(255)),
    }),
    fc.record({
      kind: fc.constant("reject" as const),
      pick: fc.nat(),
      note: fc.string({ maxLength: 8 }),
    }),
  );

  it(
    "takes a person's steps back one at a time to exactly how each was, and redoes them",
    () => {
      fc.assert(
        fc.property(
          fc.array(changeArb, { minLength: 1, maxLength: 4 }),
          fc.array(actionArb, { minLength: 1, maxLength: 15 }),
          (changes, actions) => {
            const doc = baseDeck();
            for (const [i, edits] of changes.entries())
              addProposal(doc, AGENTS[i % 2], `p${i}`, toChange(doc, edits));
            const undo = createUndoManager(doc);
            const state = () =>
              JSON.stringify({ deck: readDeck(doc), proposals: statuses(doc) });
            // How the deck and proposals were before each step undo can take.
            const before = [state()];
            for (const action of actions) {
              const steps = undo.undoStack.length;
              const pending = listProposals(doc).filter(
                (p) => p.status === "pending",
              );
              const pick = "pick" in action ? action.pick : 0;
              const p = pending.length ? pending[pick % pending.length] : null;
              if (action.kind === "edit")
                updateElement(doc, action.box, action.changes);
              if (action.kind === "remove") deleteElement(doc, action.box);
              if (action.kind === "add")
                addElement(doc, action.slide, { type: "rect", x: action.x });
              if (action.kind === "accept" && p)
                acceptProposal(doc, p.id, "Alex", {
                  take:
                    action.parts === null
                      ? undefined
                      : someParts(p, action.parts),
                });
              if (action.kind === "reject" && p)
                rejectProposal(doc, p.id, "Alex", action.note);
              // Each action is its own step, as when a person pauses.
              undo.stopCapturing();
              if (undo.undoStack.length > steps) before.push(state());
              else expect(state()).toBe(before[before.length - 1]);
            }
            const after = before.pop()!;
            while (before.length > 0) {
              undo.undo();
              expect(state()).toBe(before.pop());
            }
            expect(undo.undoStack).toHaveLength(0);
            while (undo.redoStack.length > 0) undo.redo();
            expect(state()).toBe(after);
          },
        ),
        settings,
      );
    },
    TIMEOUT,
  );
});

describe("property: .pptx export and import round-trip", () => {
  // Text that's tricky in XML and across languages, never control
  // characters, which the export drops. Words are one space apart and fit on
  // a line: where a line wraps, the export drops the spaces, and the import
  // joins a list item's lines back up with one.
  const char = fc.constantFrom(..."aZ09.,$%-<>&\"'éß中文🙂");
  const words = (maxWords: number) =>
    fc
      .array(fc.string({ unit: char, minLength: 1, maxLength: 6 }), {
        maxLength: maxWords,
      })
      .map((list) => list.join(" "));
  const paragraph = fc.tuple(
    fc.nat(2),
    words(4).filter((text) => text.length > 0),
  );
  const hex = fc
    .integer({ min: 0, max: 0xffffff })
    .map((n) => `#${n.toString(16).padStart(6, "0")}`);
  const boxArb = fc.record({
    type: fc.constantFrom(
      "text",
      "rect",
      "ellipse",
      "triangle",
      "diamond",
      "star",
    ),
    x: fc.nat(800),
    y: fc.nat(450),
    w: fc.integer({ min: 240, max: 600 }),
    h: fc.integer({ min: 20, max: 200 }),
    paragraphs: fc.array(paragraph, { minLength: 1, maxLength: 3 }),
    list: fc.constantFrom("none", "bullet", "number"),
    fill: hex,
    color: hex,
    fontSize: fc.integer({ min: 8, max: 32 }),
    bold: fc.boolean(),
    italic: fc.boolean(),
    underline: fc.boolean(),
    align: fc.constantFrom("left", "center", "right"),
    valign: fc.constantFrom("top", "middle", "bottom"),
    rotation: fc.constantFrom(0, 90, 180, 270),
    flipH: fc.boolean(),
    opacity: fc.constantFrom(1, 0.5),
  });
  const deckArb = fc.array(
    fc.record({
      background: hex,
      notes: words(5),
      boxes: fc.array(boxArb, { maxLength: 4 }),
    }),
    { minLength: 1, maxLength: 3 },
  );
  // A paragraph's leading tabs give its level; the first has none.
  const textOf = (paragraphs: [number, string][]) =>
    paragraphs
      .map(([level, text], i) => `${"\t".repeat(i ? level : 0)}${text}`)
      .join("\n");

  it(
    "gets back every slide, box, style and line break",
    async () => {
      await fc.assert(
        fc.asyncProperty(deckArb, async (slides) => {
          const doc = new Y.Doc();
          for (const slide of slides) {
            const slideId = addSlide(doc, {
              background: slide.background,
              notes: slide.notes,
            });
            for (const { paragraphs, ...box } of slide.boxes)
              addElement(doc, slideId, { ...box, text: textOf(paragraphs) });
          }
          const deck = readDeck(doc);
          const back = await readPptx(await exportPptx(deck), async () => null);
          expect(back.slides).toHaveLength(deck.slides.length);
          deck.slides.forEach((slide, i) => {
            expect(back.slides[i].background).toBe(slide.background);
            expect(back.slides[i].notes).toBe(slide.notes);
            expect(back.slides[i].elements).toHaveLength(slide.elements.length);
            slide.elements.forEach((el, j) => {
              const got = back.slides[i].elements[j];
              // The export breaks lines where Redline wraps them, so PowerPoint
              // shows the same lines, and those come back as line breaks.
              expect({ ...got, id: el.id, text: el.text }).toEqual(el);
              const lines = (box: typeof el) =>
                layoutText(box).lines.map((l) => [l.text, l.marker, l.level]);
              expect(lines(got)).toEqual(lines(el));
            });
          });
        }),
        // Each run builds and reads a whole .pptx, so it tries fewer.
        { ...settings, numRuns: Math.ceil(RUNS / 4) },
      );
    },
    TIMEOUT,
  );
});

describe("property: no agent calls change the deck", () => {
  const memory = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  let agents: Client[];
  beforeAll(async () => {
    mcp = await startMcpOnly(memory);
    agents = [
      await connectAgent(mcp.url, CLAUDE.token),
      await connectAgent(mcp.url, SAM.token),
    ];
  });
  afterAll(async () => {
    for (const agent of agents) await agent.close();
    await mcp.close();
  });

  // Anything at all, a sensible value, or an id from the deck as it is when
  // the call is made, picked by number.
  const value = fc.oneof(
    fc.anything({ maxDepth: 2 }),
    fc.constantFrom("Revenue $5M", "#0f172a", 0, 400, true, ""),
  );
  // Mostly changes a tool takes, so proposals get made, and some that
  // aren't.
  const changes = fc.oneof(
    { weight: 3, arbitrary: changesArb },
    {
      weight: 1,
      arbitrary: fc.dictionary(
        fc.constantFrom("text", "x", "fill", "fontSize", "id", "__proto__"),
        value,
        { maxKeys: 3 },
      ),
    },
  );
  const callArb = fc.record({
    agent: fc.nat(1),
    tool: fc.constantFrom(
      "read_deck",
      "lint_deck",
      "list_proposals",
      "preview_proposal",
      "propose_update_box",
      "propose_add_box",
      "propose_delete_box",
      "propose_add_slide",
      "propose_change_set",
      "propose_slide_background",
      "withdraw_proposal",
      "wait_for_decision",
      "claim_request",
      "accept_proposal",
    ),
    pick: fc.nat(),
    stale: fc.constantFrom(false, false, false, true),
    revise: fc.boolean(),
    changes,
    extra: fc.dictionary(fc.string({ maxLength: 6 }), value, { maxKeys: 2 }),
  });
  type Call = typeof callArb extends fc.Arbitrary<infer T> ? T : never;

  function argumentsFor(call: Call, doc: Y.Doc, deck: string) {
    const slides = readDeck(doc).slides;
    const slide = slides[call.pick % slides.length];
    const boxes = slides.flatMap((s) => s.elements);
    const box = boxes[call.pick % boxes.length];
    const proposals = listProposals(doc);
    const proposal = proposals.length
      ? proposals[call.pick % proposals.length].id
      : "nope";
    const baseVersion = call.stale ? "00000000" : elementVersion(box);
    const revises = call.revise ? { revises: proposal } : {};
    const update = {
      kind: "update_box",
      boxId: box.id,
      baseVersion,
      changes: call.changes,
    };
    switch (call.tool) {
      case "propose_update_box":
        return {
          deck,
          summary: "edit",
          boxId: box.id,
          baseVersion,
          changes: call.changes,
          ...revises,
        };
      case "propose_add_box":
        return {
          deck,
          summary: "add",
          slideId: slide.id,
          type: "text",
          ...call.changes,
        };
      case "propose_delete_box":
        return { deck, summary: "delete", boxId: box.id, baseVersion };
      case "propose_add_slide":
        return { deck, summary: "slide", position: call.pick % 5 };
      case "propose_change_set":
        return {
          deck,
          summary: "set",
          edits: [update, { kind: "add_slide", ref: "new" }],
          ...revises,
        };
      case "propose_slide_background":
        return { deck, summary: "bg", slideId: slide.id, color: "#0f172a" };
      case "preview_proposal":
        return call.revise
          ? { deck, proposalId: proposal }
          : { deck, edits: [update] };
      case "withdraw_proposal":
      case "accept_proposal":
        return { deck, proposalId: proposal };
      case "wait_for_decision":
        return { deck, seconds: 0 };
      case "claim_request":
        return { deck, requestId: "nope" };
      default:
        return { deck, ...call.extra };
    }
  }

  it(
    "changes no slide or table, and decides nothing, whatever agents send",
    async () => {
      let run = 0;
      // So a run where every call was refused can't pass unnoticed.
      let proposed = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(callArb, { minLength: 1, maxLength: 12 }),
          async (calls) => {
            const deck = `prop-${run++}`;
            const doc = await memory.withDeck(deck, (d) => d);
            const before = JSON.stringify(readDeck(doc));
            // Agents may only add to the proposal queue and mark requests. A
            // new proposal gets an empty map for its accepts too.
            const allowed: unknown[] = [
              proposalsMap(doc),
              acceptsMap(doc),
              requestsMap(doc),
            ];
            const touched: string[] = [];
            const watch = (tr: Y.Transaction) => {
              for (const type of tr.changed.keys())
                if (!allowed.includes(type)) touched.push(String(type));
            };
            doc.on("afterTransaction", watch);
            try {
              for (const call of calls) {
                const result = await agents[call.agent].callTool({
                  name: call.tool,
                  arguments: argumentsFor(call, doc, deck),
                });
                expect(result.content).toBeDefined();
              }
            } finally {
              doc.off("afterTransaction", watch);
            }
            expect(touched).toEqual([]);
            for (const accepts of acceptsMap(doc).values())
              expect((accepts as Y.Map<unknown>).size).toBe(0);
            expect(JSON.stringify(readDeck(doc))).toBe(before);
            proposed += listProposals(doc).length;
            for (const p of listProposals(doc)) {
              expect(["pending", "superseded", "withdrawn"]).toContain(
                p.status,
              );
              if (p.status !== "pending")
                expect(p.decidedBy).toBe(p.agent.name);
            }
          },
        ),
        // Each call goes over HTTP, so it tries fewer.
        { ...settings, numRuns: Math.ceil(RUNS / 4) },
      );
      expect(proposed).toBeGreaterThan(RUNS / 4);
    },
    TIMEOUT,
  );
});
