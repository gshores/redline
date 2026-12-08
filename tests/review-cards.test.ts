import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  heldDetail,
  NOTE_SHOWN_MS,
  noteLine,
  rejectHeld,
  sentBack,
  warningLines,
} from "../src/client/ReviewPanel";
import { slideViews } from "../src/client/slideViews";
import type { Presence } from "../src/client/useDeck";
import { lintChange } from "../src/server/mcp";
import {
  addElement,
  elementVersion,
  formatNumber,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import {
  addProposal,
  deckFinder,
  getProposal,
  latestVersions,
  listProposals,
  type ProposedChange,
  rejectProposal,
  reviseProposal,
  staleReason,
  withdrawProposal,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";

const writer = { name: "Writer", color: "#f97316" };
const designer = { name: "Designer", color: "#a855f7" };
const OVERFLOW = "Text doesn't fit in its box.";
const longText = "Risks are owned by named executives and reviewed monthly";

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

describe("the warnings a review card shows", () => {
  it("are the ones accepting would add, as lint_deck would see them", () => {
    const doc = demo();
    const slide = readDeck(doc).slides[1];
    const box = slide.elements[0];
    // One box already overflows, so making it overflow more adds nothing.
    addElement(doc, slide.id, {
      type: "rect",
      text: longText,
      w: 200,
      h: 40,
      fontSize: 20,
    });
    const deck = readDeck(doc);
    const crowded = deck.slides[1].elements.at(-1)!;
    const changes: ProposedChange[] = [
      {
        kind: "addElement",
        slideId: slide.id,
        element: { type: "rect", text: longText, w: 200, h: 40, fontSize: 20 },
      },
      {
        kind: "updateElement",
        elementId: box.id,
        baseVersion: elementVersion(box),
        changes: { x: 900 },
      },
      {
        kind: "updateElement",
        elementId: crowded.id,
        baseVersion: elementVersion(crowded),
        changes: { fontSize: 24 },
      },
      {
        kind: "changeSet",
        ops: [
          { kind: "addSlide", ref: "s" },
          {
            kind: "addElement",
            slideId: "s",
            element: { type: "text", text: longText, w: 100, h: 20 },
          },
        ],
      },
      { kind: "deleteElement", elementId: crowded.id, baseVersion: "x" },
    ];
    const { newIssues } = slideViews()(deck);
    const found = changes.map((c) => newIssues(c).map((i) => i.message));
    expect(found).toEqual([
      [OVERFLOW],
      ["Box goes past the edge of the slide."],
      [],
      [OVERFLOW],
      [],
    ]);
    for (const [i, change] of changes.entries())
      expect(found[i]).toEqual(
        lintChange(deck, change).added.map((a) => a.message),
      );
  });

  it("are worked out again only for slides that changed", () => {
    const doc = demo();
    const views = slideViews();
    const [first, second] = readDeck(doc).slides;
    const change: ProposedChange = {
      kind: "addElement",
      slideId: second.id,
      element: { type: "rect", text: longText, w: 200, h: 40, fontSize: 20 },
    };
    const before = views(readDeck(doc)).newIssues(change);
    // Someone edits another slide: the card's warnings are the same object.
    updateElement(doc, first.elements[0].id, { text: "New title" });
    expect(views(readDeck(doc)).newIssues(change)).toBe(before);
    // Someone makes room on its slide: they're checked again.
    updateElement(doc, second.elements[0].id, { text: "Moved" });
    const after = views(readDeck(doc)).newIssues(change);
    expect(after).not.toBe(before);
    expect(after).toEqual(before);
  });

  it("are checked again after a table edit only where a box is linked", () => {
    const doc = demo();
    const views = slideViews();
    const deck = readDeck(doc);
    const [title, results] = deck.slides;
    const heading = title.elements[0];
    const revenue = results.elements[1];
    const plain: ProposedChange = {
      kind: "updateElement",
      elementId: heading.id,
      baseVersion: elementVersion(heading),
      changes: { text: "Shorter" },
    };
    const relinked: ProposedChange = {
      kind: "updateElement",
      elementId: revenue.id,
      baseVersion: elementVersion(revenue),
      changes: { text: `${formatNumber("5000000", "millions")} revenue` },
    };
    let { newIssues } = views(deck);
    const plainBefore = newIssues(plain);
    expect(newIssues(relinked).map((i) => i.kind)).toEqual(["number"]);
    setCell(doc, deck.tables[0].id, 1, 2, "5000000");
    ({ newIssues } = views(readDeck(doc)));
    expect(newIssues(plain)).toBe(plainBefore);
    expect(newIssues(relinked)).toEqual([]);
  });

  it("read as one line per kind of warning", () => {
    const issue = (message: string) => ({
      kind: "layout" as const,
      slideId: "s",
      slideNumber: 1,
      elementId: "b",
      message,
    });
    expect(
      warningLines([issue(OVERFLOW), issue("Off"), issue(OVERFLOW)]),
    ).toEqual([`${OVERFLOW} (×2)`, "Off"]);
  });

  it("stay cheap with hundreds of suggestions on a big deck", () => {
    const doc = demo();
    const slides = readDeck(doc).slides;
    for (let i = 0; i < 100; i++)
      addElement(doc, slides[i % slides.length].id, {
        type: "text",
        text: `Box ${i}`,
      });
    const deck = readDeck(doc);
    const boxes = deck.slides.flatMap((s) => s.elements);
    const changes: ProposedChange[] = Array.from({ length: 600 }, (_, i) => {
      const box = boxes[i % boxes.length];
      return {
        kind: "updateElement",
        elementId: box.id,
        baseVersion: elementVersion(box),
        changes: { text: `${longText} ${i}` },
      };
    });
    const views = slideViews();
    let { newIssues } = views(deck);
    let started = performance.now();
    for (const c of changes) newIssues(c);
    const first = performance.now() - started;
    ({ newIssues } = views(deck));
    started = performance.now();
    for (const c of changes) newIssues(c);
    const again = performance.now() - started;
    // Generous for a busy machine; it's about 1 ms here once cached.
    expect(again).toBeLessThan(50);
    expect(again).toBeLessThan(first);
  });
});

describe("a held card", () => {
  it("says who changed the box since, and what", () => {
    const doc = demo();
    const box = readDeck(doc).slides[0].elements[0];
    const p = addProposal(doc, writer, "Retitle", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "New title" },
    });
    const later = (by: string, extra = {}) => ({
      by,
      color: "#000",
      at: p.createdAt + 1000,
      ...extra,
    });
    updateElement(doc, box.id, { fontSize: 20 }, later("Jordan"));
    expect(heldDetail(doc, p, deckFinder(doc))).toBe(
      "Jordan changed fontSize. This suggestion changes none of those.",
    );
    updateElement(
      doc,
      box.id,
      { text: "Other title" },
      later("Alex", { proposalId: "x", agent: designer }),
    );
    expect(heldDetail(doc, p, deckFinder(doc))).toBe(
      "Alex (taking Designer's suggestion) changed text; Jordan changed fontSize.",
    );
  });

  it("says nothing more when history doesn't know", () => {
    const doc = demo();
    const box = readDeck(doc).slides[0].elements[0];
    const p = addProposal(doc, writer, "Retitle", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "New title" },
    });
    // Unrecorded, as from a script.
    updateElement(doc, box.id, { fontSize: 20 }, null);
    expect(staleReason(doc, p.op)).not.toBeNull();
    expect(heldDetail(doc, p, deckFinder(doc))).toBeNull();
  });
});

describe("clearing away held suggestions", () => {
  it("rejects them all at once, telling each agent why", () => {
    const doc = demo();
    const [a, b] = readDeck(doc).slides[0].elements;
    const held = [a, b].map((box) =>
      addProposal(doc, writer, "Edit", {
        kind: "updateElement",
        elementId: box.id,
        baseVersion: "stale",
        changes: { text: "x" },
      }),
    );
    const updates: Uint8Array[] = [];
    doc.on("update", (u: Uint8Array) => updates.push(u));
    rejectHeld(doc, held, "Gabe");
    expect(updates).toHaveLength(1);
    for (const p of held)
      expect(getProposal(doc, p.id)).toMatchObject({
        status: "rejected",
        decidedBy: "Gabe",
        note: expect.stringContaining("the deck changed after you read it"),
      });
  });

  it("lets an agent withdraw only its own pending suggestion", () => {
    const doc = demo();
    const before = JSON.stringify(readDeck(doc));
    const p = addProposal(doc, writer, "Slide", { kind: "addSlide" });
    expect(withdrawProposal(doc, p.id, designer)).toEqual({
      ok: false,
      reason: "Only Writer can withdraw their own proposal.",
    });
    expect(withdrawProposal(doc, p.id, writer)).toEqual({ ok: true });
    expect(getProposal(doc, p.id)).toMatchObject({
      status: "withdrawn",
      decidedBy: "Writer",
    });
    expect(withdrawProposal(doc, p.id, writer)).toEqual({
      ok: false,
      reason: "Already withdrawn.",
    });
    expect(JSON.stringify(readDeck(doc))).toBe(before);
  });
});

describe("a suggestion rejected with a note", () => {
  const writerHere = (look: Partial<Presence>): Presence => ({
    clientId: 7,
    user: writer,
    agent: true,
    ...look,
  });

  function rejected(note: string) {
    const doc = demo();
    const { id } = addProposal(doc, writer, "Shout", { kind: "addSlide" });
    rejectProposal(doc, id, "Gabe", note);
    return { doc, p: getProposal(doc, id)! };
  }

  it("says whether its agent has read the note, is revising, or stopped", () => {
    const { p } = rejected("Too loud");
    const heard = new Set<string>();
    const revising = writerHere({
      activity: "revising",
      about: [{ id: p.id, summary: p.summary }],
    });
    const states = (peers: Presence[]) =>
      sentBack([p], peers, heard, p.decidedAt!).map((s) => s.state);

    expect(states([])).toEqual(["unread"]);
    // Another agent with the same name isn't this one.
    const namesake = { ...revising, user: { ...writer, color: "#000000" } };
    expect(states([namesake])).toEqual(["unread"]);
    expect(states([revising])).toEqual(["revising"]);
    expect(states([writerHere({ activity: "listening" })])).toEqual([
      "dropped",
    ]);
  });

  it("stays a while, or for as long as its agent works from it", () => {
    const { p } = rejected("Too loud");
    const later = p.decidedAt! + NOTE_SHOWN_MS;
    const revising = writerHere({
      activity: "revising",
      about: [{ id: p.id, summary: p.summary }],
    });
    expect(sentBack([p], [], new Set(), later - 1)).toHaveLength(1);
    expect(sentBack([p], [], new Set(), later)).toEqual([]);
    expect(sentBack([p], [revising], new Set(), later)).toHaveLength(1);
  });

  it("isn't shown without a note, once revised, or when cleared as held", () => {
    const { doc, p } = rejected("Too loud");
    reviseProposal(doc, writer, p.id, "Quieter", { kind: "addSlide" });
    const bare = addProposal(doc, writer, "Bare", { kind: "addSlide" });
    rejectProposal(doc, bare.id, "Gabe");
    const held = addProposal(doc, writer, "Held", { kind: "addSlide" });
    rejectHeld(doc, [held], "Gabe");
    const latest = latestVersions(listProposals(doc));
    expect(latest.map((q) => q.summary).sort()).toEqual([
      "Bare",
      "Held",
      "Quieter",
    ]);
    expect(sentBack(latest, [], new Set(), Date.now())).toEqual([]);
  });

  it("reads as what its agent is doing with whose note", () => {
    const { p } = rejected("Too loud");
    expect(noteLine({ proposal: p, state: "unread" }, "Gabe")).toBe(
      "Waiting for Writer to read your note",
    );
    expect(noteLine({ proposal: p, state: "revising" }, "Sam")).toBe(
      "Writer got Gabe's note · revising…",
    );
    expect(noteLine({ proposal: p, state: "dropped" }, "Gabe")).toBe(
      "Writer read your note but hasn't sent a revision",
    );
  });
});
