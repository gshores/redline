import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  deleteElement,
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
});
