import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  currentVersion,
  decisionsBetween,
  describeChange,
  diffDecks,
  diffHighlights,
  diffSlide,
  inOrder,
  slideChanged,
  slideHistory,
  suggestionsByTarget,
} from "../src/shared/compare";
import {
  addElement,
  addSlide,
  deleteElement,
  deleteSlide,
  elementVersion,
  getElement,
  moveElement,
  moveSlide,
  readDeck,
  setCell,
  setNotes,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  rejectProposal,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { listVersions, saveVersion } from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

describe("inOrder", () => {
  it("keeps the longest run that stayed in order", () => {
    expect([...inOrder(["a", "b", "c", "d"], ["b", "c", "d", "a"])]).toEqual([
      "b",
      "c",
      "d",
    ]);
    expect(inOrder(["a", "b"], ["a", "x", "b"])).toEqual(new Set(["a", "b"]));
    expect(inOrder(["a", "b"], ["c"])).toEqual(new Set());
  });
});

describe("diffDecks", () => {
  it("finds nothing between a deck and itself", () => {
    const deck = readDeck(demo());
    const diff = diffDecks(deck, deck);
    expect(diff.tables).toEqual([]);
    expect(diff.slides.every((s) => s.kind === "unchanged" && !s.moved)).toBe(
      true,
    );
    expect(diff.slides.filter(slideChanged)).toEqual([]);
  });

  it("lists each changed property of a box, old and new", () => {
    const doc = demo();
    const before = readDeck(doc);
    const box = before.slides[0].elements[0];
    updateElement(doc, box.id, { text: "New title", x: 120, bold: true });
    const diff = diffDecks(before, readDeck(doc));

    expect(diff.slides[0].kind).toBe("changed");
    expect(diff.slides.slice(1).every((s) => s.kind === "unchanged")).toBe(
      true,
    );
    const [el] = diff.slides[0].elements;
    expect(el.kind).toBe("changed");
    expect(el.kind === "changed" && el.changes).toEqual([
      { key: "x", before: 80, after: 120 },
      { key: "text", before: "FY2026 Business Review", after: "New title" },
      { key: "bold", before: false, after: true },
    ]);
    expect(el.kind === "changed" && el.changes.map(describeChange)).toEqual([
      "x: 80 → 120",
      'text: "FY2026 Business Review" → "New title"',
      "bold: false → true",
    ]);
  });

  it("finds added, removed and reordered boxes", () => {
    const doc = demo();
    const slideId = readDeck(doc).slides[0].id;
    const other = addElement(doc, slideId, { type: "diamond" })!;
    const extra = addElement(doc, slideId, { type: "rect" })!;
    const before = readDeck(doc);
    const [title, subtitle] = before.slides[0].elements;
    deleteElement(doc, subtitle.id);
    const added = addElement(doc, slideId, { type: "ellipse" })!;
    moveElement(doc, extra, 0);
    const diff = diffDecks(before, readDeck(doc));

    const byId = new Map(diff.slides[0].elements.map((el) => [el.id, el]));
    expect(byId.get(added)?.kind).toBe("added");
    expect(byId.get(subtitle.id)?.kind).toBe("removed");
    const moved = byId.get(extra);
    expect(moved?.kind === "changed" && moved.changes).toEqual([
      { key: "layer", before: 4, after: 1 },
    ]);
    // The others kept their places among the boxes that stayed.
    expect(byId.has(title.id)).toBe(false);
    expect(byId.has(other)).toBe(false);

    const highlights = diffHighlights(diff.slides[0]);
    expect(highlights.before).toEqual({
      [extra]: "#d97706",
      [subtitle.id]: "#dc2626",
    });
    expect(highlights.after).toEqual({
      [extra]: "#d97706",
      [added]: "#16a34a",
    });
  });

  it("finds added, removed and moved slides, in the newer deck's order", () => {
    const doc = demo();
    const before = readDeck(doc);
    const [one, two, ...rest] = before.slides.map((s) => s.id);
    deleteSlide(doc, two);
    const added = addSlide(doc, { index: 0 });
    moveSlide(doc, one, rest.length + 1);
    setNotes(doc, one, "Say hello");
    const diff = diffDecks(before, readDeck(doc));

    const summary = diff.slides.map((s) => [
      s.id,
      s.kind,
      s.moved,
      s.beforeIndex,
      s.afterIndex,
    ]);
    expect(summary).toEqual([
      [added, "added", false, null, 0],
      ...rest.map((id, i) => [id, "unchanged", false, i + 2, i + 1]),
      [one, "changed", true, 0, rest.length + 1],
      // Removed slide two followed slide one.
      [two, "removed", false, 1, null],
    ]);
    expect(diff.slides.at(-2)!.changes).toEqual([
      { key: "notes", before: "", after: "Say hello" },
    ]);
    expect(diff.slides.filter(slideChanged).map((s) => s.id)).toEqual([
      added,
      one,
      two,
    ]);
  });

  it("lists changed source-table cells", () => {
    const doc = demo();
    const before = readDeck(doc);
    const table = before.tables[0];
    setCell(doc, table.id, 1, 2, "4800000");
    expect(diffDecks(before, readDeck(doc)).tables).toEqual([
      {
        id: table.id,
        name: "Financials",
        kind: "changed",
        cells: [{ row: 1, col: 2, before: "4600000", after: "4800000" }],
      },
    ]);
  });
});

describe("decisionsBetween", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());
  const tick = () => vi.advanceTimersByTime(1000);

  function propose(doc: Y.Doc, summary: string) {
    const box = readDeck(doc).slides[0].elements[0];
    return addProposal(doc, claude, summary, {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(getElement(doc, box.id)!),
      changes: { text: summary },
    }).id;
  }

  it("records when each suggestion was decided, just after its version", () => {
    const doc = demo();
    const id = propose(doc, "Shorter title");
    tick();
    acceptProposal(doc, id, "Jordan");
    const [p] = listProposals(doc);
    const [version] = listVersions(doc);
    expect(version.createdAt).toBe(Date.now());
    expect(p.decidedAt).toBe(Date.now() + 1);
  });

  it("picks the suggestions decided between two versions", () => {
    const doc = demo();
    saveVersion(doc, "Start", "Jordan");
    tick();
    const first = propose(doc, "First");
    tick();
    acceptProposal(doc, first, "Jordan");
    tick();
    const second = propose(doc, "Second");
    rejectProposal(doc, second, "Sam");
    tick();
    saveVersion(doc, "Middle", "Jordan");
    tick();
    const third = propose(doc, "Third");
    tick();
    acceptProposal(doc, third, "Sam");
    propose(doc, "Still waiting");
    tick();

    const versions = listVersions(doc);
    const named = (name: string) => versions.find((v) => v.name === name)!;
    const beforeFirst = versions.find((v) => v.name.endsWith("First"))!;
    const now = currentVersion(readDeck(doc));
    const proposals = listProposals(doc);
    const ids = (from = named("Start"), to = now) =>
      decisionsBetween(proposals, from, to).map((p) => p.summary);

    expect(ids()).toEqual(["First", "Second", "Third"]);
    expect(ids(named("Start"), named("Middle"))).toEqual(["First", "Second"]);
    expect(ids(beforeFirst, named("Middle"))).toEqual(["First", "Second"]);
    expect(ids(named("Middle"))).toEqual(["Third"]);
  });

  it("splits suggestions accepted in the same millisecond by their versions", () => {
    const doc = demo();
    const slideId = readDeck(doc).slides[0].id;
    const a = addProposal(doc, claude, "Box A", {
      kind: "addElement",
      slideId,
      element: { type: "rect" },
    }).id;
    const b = addProposal(doc, claude, "Box B", {
      kind: "addElement",
      slideId,
      element: { type: "ellipse" },
    }).id;
    tick();
    acceptProposal(doc, a, "Jordan");
    acceptProposal(doc, b, "Jordan");
    tick();

    const versions = listVersions(doc);
    const beforeA = versions.find((v) => v.name.endsWith("Box A"))!;
    const beforeB = versions.find((v) => v.name.endsWith("Box B"))!;
    const proposals = listProposals(doc);
    const now = currentVersion(readDeck(doc));
    const between = (from = beforeA, to = now) =>
      decisionsBetween(proposals, from, to).map((p) => p.summary);
    expect(between(beforeA, beforeB)).toEqual(["Box A"]);
    expect(between(beforeB)).toEqual(["Box B"]);
    expect(between()).toEqual(["Box A", "Box B"]);

    // Each added box points back at the suggestion that added it.
    const byTarget = suggestionsByTarget(
      decisionsBetween(proposals, beforeA, now),
    );
    const diff = diffDecks(beforeA.deck, now.deck);
    const added = diff.slides[0].elements.filter((el) => el.kind === "added");
    expect(added.map((el) => byTarget.get(el.id)?.[0].summary)).toEqual([
      "Box A",
      "Box B",
    ]);
  });
});

describe("decidedAt", () => {
  it("is set on every way a suggestion is decided", () => {
    const doc = demo();
    const deck = readDeck(doc);
    const [title, other] = deck.slides[0].elements;
    const edit = (el: typeof title, text: string) => ({
      kind: "updateElement" as const,
      elementId: el.id,
      baseVersion: elementVersion(el),
      changes: { text },
    });
    const one = addProposal(doc, claude, "One edit", edit(title, "A")).id;
    const set = addProposal(doc, claude, "A change set", {
      kind: "changeSet",
      ops: [
        edit(other, "B"),
        { kind: "addSlide", index: 1, ref: "new" },
        { kind: "addElement", slideId: "new", element: { type: "rect" } },
      ],
    }).id;
    const rejected = addProposal(doc, claude, "Rejected", {
      kind: "addSlide",
    }).id;
    acceptProposal(doc, one, "Jordan");
    acceptProposal(doc, set, "Jordan");
    rejectProposal(doc, rejected, "Sam", "Not needed");

    const byId = new Map(listProposals(doc).map((p) => [p.id, p]));
    const times = [one, set, rejected].map((id) => byId.get(id)!.decidedAt);
    expect(times.every((t) => typeof t === "number")).toBe(true);
    expect(times).toEqual([...times].sort((a, b) => a! - b!));
    expect(new Set(times).size).toBe(3);
    expect(byId.get(rejected)!.note).toBe("Not needed");

    // A change set is credited with every slide and box it touched.
    const added = readDeck(doc).slides[1];
    expect(byId.get(set)!.createdIds).toEqual([added.id, added.elements[0].id]);
    const byTarget = suggestionsByTarget(listProposals(doc));
    for (const id of [other.id, added.id, added.elements[0].id])
      expect(byTarget.get(id)?.map((p) => p.summary)).toEqual(["A change set"]);
  });
});

describe("slideHistory", () => {
  beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
  afterEach(() => vi.useRealTimers());
  const tick = () => vi.advanceTimersByTime(1000);

  function history(doc: Y.Doc, slideId: string) {
    return slideHistory(
      slideId,
      readDeck(doc),
      listVersions(doc),
      listProposals(doc),
    );
  }

  it("lists only the versions where the slide looks different, newest first", () => {
    const doc = demo();
    const [first, second] = readDeck(doc).slides;
    const title = first.elements[0];
    saveVersion(doc, "Start", "Jordan");
    tick();
    // Changes another slide only: this slide's history skips it.
    updateElement(doc, second.elements[0].id, { text: "Elsewhere" });
    saveVersion(doc, "Other slide edited", "Jordan");
    tick();
    const id = addProposal(doc, claude, "Shorter title", {
      kind: "updateElement",
      elementId: title.id,
      baseVersion: elementVersion(title),
      changes: { text: "Short" },
    }).id;
    acceptProposal(doc, id, "Sam");
    tick();
    saveVersion(doc, "After", "Jordan");
    tick();

    const entries = history(doc, first.id);
    expect(entries.map((e) => [e.version.name, e.kind])).toEqual([
      ["Current deck", "same"],
      ["After", "changed"],
      ["Start", "first"],
    ]);
    expect(entries[1].version.savedBy).toBe("Jordan");
    expect(entries[1].suggestions.map((p) => p.summary)).toEqual([
      "Shorter title",
    ]);
    expect(entries[1].slide.elements[0].text).toBe("Short");
    expect(entries[2].slide.elements[0].text).toBe(title.text);
    expect(entries[0].suggestions).toEqual([]);

    // The other slide changed once, by a person, before any suggestion.
    expect(
      history(doc, second.id).map((e) => [
        e.version.name,
        e.kind,
        e.suggestions.length,
      ]),
    ).toEqual([
      ["Current deck", "same", 0],
      ["Other slide edited", "changed", 0],
      ["Start", "first", 0],
    ]);
  });

  it("marks where the slide was added and credits the change to now", () => {
    const doc = demo();
    saveVersion(doc, "Before", "Jordan");
    tick();
    const id = addProposal(doc, claude, "New slide", {
      kind: "changeSet",
      ops: [
        { kind: "addSlide", ref: "s" },
        { kind: "addElement", slideId: "s", element: { type: "rect" } },
      ],
    }).id;
    acceptProposal(doc, id, "Sam");
    const added = readDeck(doc).slides.at(-1)!;
    tick();
    updateElement(doc, added.elements[0].id, { x: 400 });

    const entries = history(doc, added.id);
    // "Before Claude's suggestion" has no copy of the slide, so it's skipped.
    expect(entries.map((e) => e.kind)).toEqual(["added"]);
    expect(entries[0].version.id).toBe("now");
    expect(entries[0].index).toBe(readDeck(doc).slides.length - 1);
    expect(entries[0].suggestions.map((p) => p.summary)).toEqual(["New slide"]);
  });

  it("gives a diff of the slide between any two entries", () => {
    const doc = demo();
    const slide = readDeck(doc).slides[0];
    saveVersion(doc, "Start", "Jordan");
    tick();
    updateElement(doc, slide.elements[0].id, { bold: true });
    const [now, start] = history(doc, slide.id);
    const diff = diffSlide(start.slide, now.slide);
    expect(diff.kind).toBe("changed");
    expect(diff.elements.map((el) => el.id)).toEqual([slide.elements[0].id]);
    expect(diffHighlights(diff).after).toEqual({
      [slide.elements[0].id]: "#d97706",
    });
    expect(diffSlide(null, now.slide).kind).toBe("added");
  });
});
