import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  duplicateElement,
  duplicateSlide,
  elementVersion,
  getElement,
  moveSlide,
  readDeck,
} from "../src/shared/deck";
import { acceptProposal, addProposal } from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

describe("duplicating and moving", () => {
  it("duplicates a box onto the same slide, offset and with a new id", () => {
    const doc = demo();
    const slide = readDeck(doc).slides[1];
    const box = slide.elements.find((el) => el.links.length > 0)!;

    const id = duplicateElement(doc, box.id)!;
    const after = readDeck(doc).slides[1];
    expect(after.elements).toHaveLength(slide.elements.length + 1);
    expect(after.elements.at(-1)).toEqual({
      ...box,
      id,
      x: box.x + 20,
      y: box.y + 20,
    });
    expect(getElement(doc, box.id)).toEqual(box);
    expect(duplicateElement(doc, "missing")).toBeNull();
  });

  it("duplicates a slide right after it, with new ids for everything", () => {
    const doc = demo();
    const before = readDeck(doc).slides;

    const id = duplicateSlide(doc, before[0].id)!;
    const after = readDeck(doc).slides;
    expect(after.map((s) => s.id)).toEqual([
      before[0].id,
      id,
      before[1].id,
      before[2].id,
    ]);
    const strip = (els: (typeof before)[0]["elements"]) =>
      els.map((el) => ({ ...el, id: "" }));
    expect(strip(after[1].elements)).toEqual(strip(before[0].elements));
    const ids = after.flatMap((s) => s.elements.map((el) => el.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(duplicateSlide(doc, "missing")).toBeNull();
  });

  it("moves a slide and keeps its ids, so suggestions for it still apply", () => {
    const doc = demo();
    const before = readDeck(doc).slides;
    const box = before[2].elements[0];
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Edit", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Moved and edited" },
    });

    expect(moveSlide(doc, before[2].id, 0)).toBe(true);
    const after = readDeck(doc).slides;
    expect(after).toEqual([before[2], before[0], before[1]]);
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(getElement(doc, box.id)?.text).toBe("Moved and edited");
  });

  it("shows a slide once when two people move it at once, the same for both", () => {
    const a = demo();
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const id = readDeck(a).slides[0].id;
    moveSlide(a, id, 2);
    moveSlide(b, id, 1);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));

    expect(readDeck(a)).toEqual(readDeck(b));
    expect(readDeck(a).slides.filter((s) => s.id === id)).toHaveLength(1);
    expect(readDeck(a).slides).toHaveLength(3);
  });

  it("keeps a move inside the deck, and does nothing for no move", () => {
    const doc = demo();
    const ids = () => readDeck(doc).slides.map((s) => s.id);
    const [a, b, c] = ids();
    expect(moveSlide(doc, a, 99)).toBe(true);
    expect(ids()).toEqual([b, c, a]);
    expect(moveSlide(doc, b, -5)).toBe(false);
    expect(moveSlide(doc, "missing", 0)).toBe(false);
    expect(ids()).toEqual([b, c, a]);
  });
});
