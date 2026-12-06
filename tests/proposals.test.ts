import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  defaultElement,
  deleteElement,
  deleteSlide,
  type ElementFields,
  elementVersion,
  getElement,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  rejectProposal,
  staleReason,
} from "../src/shared/proposals";

const claude = { name: "Claude", color: "#f97316" };

function deckWithTitle() {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  const boxId = addElement(doc, slideId, { type: "text", text: "Old" }) ?? "";
  const version = elementVersion(getElement(doc, boxId)!);
  return { doc, slideId, boxId, version };
}

describe("proposals", () => {
  it("applies an accepted edit and records who accepted it", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(doc, claude, "Rename", {
      kind: "updateElement",
      elementId: boxId,
      baseVersion: version,
      changes: { text: "New" },
    });
    expect(getElement(doc, boxId)?.text).toBe("Old");
    expect(acceptProposal(doc, p.id, "Jordan")).toEqual({ ok: true });
    expect(getElement(doc, boxId)?.text).toBe("New");
    expect(listProposals(doc)[0]).toMatchObject({
      status: "accepted",
      decidedBy: "Jordan",
    });
  });

  it("discards a rejected edit", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(doc, claude, "Delete", {
      kind: "deleteElement",
      elementId: boxId,
      baseVersion: version,
    });
    expect(rejectProposal(doc, p.id, "Jordan")).toEqual({ ok: true });
    expect(getElement(doc, boxId)?.text).toBe("Old");
    expect(acceptProposal(doc, p.id, "Sam").ok).toBe(false);
  });

  it("holds an edit to a box someone changed after the agent read it", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(doc, claude, "Rename", {
      kind: "updateElement",
      elementId: boxId,
      baseVersion: version,
      changes: { text: "From Claude" },
    });
    updateElement(doc, boxId, { text: "From Jordan" });
    expect(staleReason(doc, p.op)).toMatch(/changed the box/);
    expect(acceptProposal(doc, p.id, "Sam").ok).toBe(false);
    expect(getElement(doc, boxId)?.text).toBe("From Jordan");
    expect(listProposals(doc)[0].status).toBe("pending");

    // A person can still choose to apply it, but only on purpose.
    expect(acceptProposal(doc, p.id, "Sam", { overrideStale: true }).ok).toBe(
      true,
    );
    expect(getElement(doc, boxId)?.text).toBe("From Claude");
  });

  it("makes a second agent's edit stale once the first is accepted", () => {
    const { doc, boxId, version } = deckWithTitle();
    const first = addProposal(doc, claude, "A", {
      kind: "updateElement",
      elementId: boxId,
      baseVersion: version,
      changes: { text: "A" },
    });
    const second = addProposal(
      doc,
      { name: "Claude 2", color: "#a855f7" },
      "B",
      {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: version,
        changes: { text: "B" },
      },
    );
    expect(acceptProposal(doc, first.id, "Jordan").ok).toBe(true);
    expect(acceptProposal(doc, second.id, "Jordan").ok).toBe(false);
    expect(getElement(doc, boxId)?.text).toBe("A");
  });

  it("can't apply an edit to a deleted box, even on override", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(doc, claude, "Rename", {
      kind: "updateElement",
      elementId: boxId,
      baseVersion: version,
      changes: { text: "New" },
    });
    deleteElement(doc, boxId);
    expect(staleReason(doc, p.op)).toMatch(/deleted/);
    expect(acceptProposal(doc, p.id, "Sam", { overrideStale: true }).ok).toBe(
      false,
    );
    expect(readDeck(doc).slides[0].elements).toHaveLength(0);
  });

  it("adds a box or a slide on accept", () => {
    const { doc, slideId } = deckWithTitle();
    const box = addProposal(doc, claude, "Add", {
      kind: "addElement",
      slideId,
      element: { type: "rect", fill: "#000000" },
    });
    const slide = addProposal(doc, claude, "Add", {
      kind: "addSlide",
      index: 0,
    });
    acceptProposal(doc, box.id, "Jordan");
    acceptProposal(doc, slide.id, "Jordan");
    const deck = readDeck(doc);
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0].elements).toHaveLength(0);
    expect(deck.slides[1].elements.map((e) => e.type)).toEqual([
      "text",
      "rect",
    ]);
  });

  it("refuses a proposal that doesn't exist", () => {
    const { doc } = deckWithTitle();
    const missing = { ok: false, reason: "No such proposal." };
    expect(acceptProposal(doc, "nope", "Jordan")).toEqual(missing);
    expect(rejectProposal(doc, "nope", "Jordan")).toEqual(missing);
  });

  it("decides a proposal only once", () => {
    const { doc } = deckWithTitle();
    const p = addProposal(doc, claude, "Add", { kind: "addSlide" });
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    const already = { ok: false, reason: "Already accepted." };
    expect(acceptProposal(doc, p.id, "Sam")).toEqual(already);
    expect(rejectProposal(doc, p.id, "Sam")).toEqual(already);
    expect(readDeck(doc).slides).toHaveLength(2);
    expect(listProposals(doc)[0].decidedBy).toBe("Jordan");
  });

  it("can't add a box to a deleted slide, even on override", () => {
    const { doc, slideId } = deckWithTitle();
    const p = addProposal(doc, claude, "Add", {
      kind: "addElement",
      slideId,
      element: { type: "rect" },
    });
    deleteSlide(doc, slideId);
    expect(staleReason(doc, p.op)).toMatch(/slide was deleted/);
    expect(acceptProposal(doc, p.id, "Sam").ok).toBe(false);
    expect(acceptProposal(doc, p.id, "Sam", { overrideStale: true }).ok).toBe(
      false,
    );
    expect(readDeck(doc).slides).toHaveLength(0);
    expect(listProposals(doc)[0].status).toBe("pending");
  });

  it("holds deleting a box someone changed, unless overridden", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(doc, claude, "Delete", {
      kind: "deleteElement",
      elementId: boxId,
      baseVersion: version,
    });
    updateElement(doc, boxId, { text: "Jordan's" });
    expect(staleReason(doc, p.op)).toMatch(/changed the box/);
    expect(acceptProposal(doc, p.id, "Sam").ok).toBe(false);
    expect(getElement(doc, boxId)?.text).toBe("Jordan's");

    expect(acceptProposal(doc, p.id, "Sam", { overrideStale: true }).ok).toBe(
      true,
    );
    expect(getElement(doc, boxId)).toBeNull();
  });

  it.each([
    [99, "last"],
    [-5, "first"],
  ] as const)("puts a new slide at index %i %s", (index, where) => {
    const { doc, slideId } = deckWithTitle();
    const p = addProposal(doc, claude, "Add", { kind: "addSlide", index });
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    const created = listProposals(doc)[0].createdId;
    const ids = readDeck(doc).slides.map((s) => s.id);
    expect(ids).toEqual(
      where === "last" ? [slideId, created] : [created, slideId],
    );
  });

  // Otherwise a person's change to that field wouldn't hold the agent's edit.
  const changes: ElementFields = {
    type: "rect",
    x: 1,
    y: 1,
    w: 1,
    h: 1,
    text: "Changed",
    fill: "#000000",
    color: "#000000",
    fontSize: 10,
    font: "Georgia",
    bold: true,
    italic: true,
    underline: true,
    strike: true,
    align: "center",
    valign: "bottom",
    list: "bullet",
    lineSpacing: 1.5,
    stroke: "#000000",
    strokeWidth: 5,
    radius: 4,
    rotation: 90,
    flipH: true,
    flipV: true,
    opacity: 0.5,
    src: "/api/images/a.png",
    links: [{ tableId: "t", row: 1, col: 0, format: "plain", shown: "1" }],
  };

  it("covers every box field in the box's version", () => {
    expect(Object.keys(changes).sort()).toEqual(
      Object.keys(defaultElement("text")).sort(),
    );
  });

  it.each(Object.entries(changes))(
    "changes the box's version when %s changes",
    (key, value) => {
      const { doc, boxId, version } = deckWithTitle();
      updateElement(doc, boxId, { [key]: value });
      expect(elementVersion(getElement(doc, boxId)!)).not.toBe(version);
    },
  );
});
