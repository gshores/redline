import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BURST_MS,
  blameMap,
  blameOf,
  HISTORY_KEPT,
  setEditor,
} from "../src/shared/blame";
import {
  addElement,
  addSlides,
  defaultElement,
  duplicateElement,
  duplicateSlide,
  ELEMENT_KEYS,
  moveElement,
  moveSlide,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import { acceptProposal, addProposal } from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import { restoreVersion, saveVersion } from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };
const jordan = { name: "Jordan", color: "#2563eb" };
const sam = { name: "Sam", color: "#047857" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  setEditor(doc, jordan);
  const deck = readDeck(doc);
  return { doc, slide: deck.slides[0], box: deck.slides[0].elements[0] };
}

const blame = (doc: Y.Doc, id: string) => blameOf(doc, id, ELEMENT_KEYS);

beforeEach(() => vi.useFakeTimers({ now: 1_000_000, toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

describe("box history", () => {
  it("credits each property to the person who last changed it", () => {
    const { doc, box } = demo();
    updateElement(doc, box.id, { text: "New title", x: box.x });
    const b = blame(doc, box.id);
    expect(b.last.text).toMatchObject({ by: "Jordan", color: jordan.color });
    // x didn't change, and nothing is known about the seeded box otherwise.
    expect(b.last.x).toBeUndefined();
    expect(b.history).toEqual([
      expect.objectContaining({ by: "Jordan", keys: ["text"] }),
    ]);
  });

  it("records nothing for edits with no one to credit", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    updateElement(doc, readDeck(doc).slides[0].elements[0].id, { text: "x" });
    expect(blameMap(doc).size).toBe(0);
  });

  it("credits an accepted suggestion to its agent and the person who accepted it", () => {
    const { doc, box, slide } = demo();
    const p = addProposal(doc, claude, "Punchier title", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: "0",
      changes: { text: "Up 18%", fill: "#000000" },
    });
    vi.setSystemTime(2_000_000);
    acceptProposal(doc, p.id, "Jordan", { overrideStale: true });
    const b = blame(doc, box.id);
    expect(b.last.text).toEqual({
      by: "Jordan",
      color: jordan.color,
      at: 2_000_000,
      proposalId: p.id,
      agent: claude,
    });
    expect(b.last.fill).toEqual(b.last.text);
    expect(b.history[0].keys).toEqual(["text", "fill"]);

    const add = addProposal(doc, claude, "Add a note", {
      kind: "addElement",
      slideId: slide.id,
      element: { type: "text", text: "Note" },
    });
    acceptProposal(doc, add.id, "Jordan");
    const added = readDeck(doc).slides[0].elements.at(-1)!;
    expect(blame(doc, added.id).last.text).toMatchObject({
      proposalId: add.id,
      note: "Added",
    });
  });

  it("counts a drag as one change, but a new one after a pause", () => {
    const { doc, box } = demo();
    for (let i = 0; i < 50; i++) {
      vi.setSystemTime(1_000_000 + i * 100);
      updateElement(doc, box.id, { x: box.x + i + 1 });
    }
    expect(blame(doc, box.id).history).toHaveLength(1);
    expect(blame(doc, box.id).last.x?.at).toBe(1_000_000);
    vi.setSystemTime(1_000_000 + BURST_MS * 2);
    updateElement(doc, box.id, { x: 1 });
    expect(blame(doc, box.id).history).toHaveLength(2);
  });

  it("keeps only the latest few changes", () => {
    const { doc, box } = demo();
    for (let i = 0; i < HISTORY_KEPT + 5; i++) {
      vi.setSystemTime(1_000_000 + i * BURST_MS);
      updateElement(doc, box.id, { text: `v${i}` });
    }
    expect(blame(doc, box.id).history).toHaveLength(HISTORY_KEPT);
  });

  it("goes back and forth with undo and redo", () => {
    const { doc, box } = demo();
    setEditor(doc, sam);
    updateElement(doc, box.id, { text: "Sam's" });
    setEditor(doc, jordan);
    const undo = createUndoManager(doc);
    vi.setSystemTime(1_000_000 + BURST_MS);
    updateElement(doc, box.id, { text: "Jordan's" });
    expect(blame(doc, box.id).last.text?.by).toBe("Jordan");
    undo.undo();
    expect(blame(doc, box.id).last.text?.by).toBe("Sam");
    expect(blame(doc, box.id).history).toHaveLength(1);
    undo.redo();
    expect(blame(doc, box.id).last.text?.by).toBe("Jordan");
  });

  it("keeps a box's history when it or its slide moves", () => {
    const { doc, box, slide } = demo();
    updateElement(doc, box.id, { text: "Moved" });
    moveElement(doc, box.id, 1);
    moveSlide(doc, slide.id, 2);
    expect(blame(doc, box.id).last.text?.by).toBe("Jordan");
  });

  it("gives a copy the original's history, and credits the copy's position", () => {
    const { doc, box, slide } = demo();
    setEditor(doc, sam);
    updateElement(doc, box.id, { text: "Sam's" });
    setEditor(doc, jordan);
    const copy = duplicateElement(doc, box.id)!;
    const b = blame(doc, copy);
    expect(b.last.text?.by).toBe("Sam");
    expect(b.last.x).toMatchObject({ by: "Jordan", note: "Duplicated" });
    expect(b.history.map((h) => h.by)).toEqual(["Jordan", "Sam"]);

    const newSlide = duplicateSlide(doc, slide.id)!;
    const copied = readDeck(doc).slides.find((s) => s.id === newSlide)!;
    expect(blame(doc, copied.elements[0].id).last.text?.by).toBe("Sam");
    // The seeded boxes had no history, so their copies start with the copy.
    expect(blame(doc, copied.elements[1].id).last.text).toMatchObject({
      by: "Jordan",
      note: "Duplicated",
    });
  });

  it("credits new and imported boxes to the person who added them", () => {
    const { doc, slide } = demo();
    const id = addElement(doc, slide.id, { type: "rect" })!;
    expect(blame(doc, id).last.fill).toMatchObject({
      by: "Jordan",
      note: "Added",
    });
    const [imported] = addSlides(
      doc,
      [
        {
          background: "#ffffff",
          elements: [{ ...defaultElement("text"), id: "imp1" }],
        },
      ],
      0,
      "Imported from q3.pptx",
    );
    expect(imported).toBeTruthy();
    expect(blame(doc, "imp1").last.text?.note).toBe("Imported from q3.pptx");
  });

  it("credits a restore only with what it changed", () => {
    const { doc, box } = demo();
    const other = readDeck(doc).slides[0].elements[1];
    const version = saveVersion(doc, "Draft", "Jordan");
    setEditor(doc, sam);
    updateElement(doc, box.id, { text: "Sam's" });
    updateElement(doc, other.id, { fontSize: 40 });
    vi.setSystemTime(2_000_000);
    setEditor(doc, jordan);
    updateElement(doc, other.id, { fontSize: 20 });
    // Same as the version now, so the restore doesn't touch it.
    updateElement(doc, other.id, { fontSize: other.fontSize });
    restoreVersion(doc, version, "Jordan");
    expect(blame(doc, box.id).last.text).toMatchObject({
      by: "Jordan",
      note: 'Restored "Draft"',
    });
    expect(blame(doc, other.id).last.fontSize).toMatchObject({
      by: "Jordan",
      at: 2_000_000,
    });
    expect(blame(doc, other.id).last.fontSize?.note).toBeUndefined();
  });

  it("stays out of what agents read, and syncs to everyone", () => {
    const { doc, box } = demo();
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    updateElement(doc, box.id, { text: box.text + "!" });
    expect(JSON.stringify(readDeck(doc))).not.toContain("Jordan");
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    expect(blame(other, box.id).last.text?.by).toBe("Jordan");
  });
});
