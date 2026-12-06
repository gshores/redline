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
  latestVersions,
  listProposals,
  type Proposal,
  proposalChain,
  proposalsMap,
  rejectProposal,
  reviseProposal,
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

describe("rejecting with a note and revising", () => {
  const sam = { name: "Claude (Sam)", color: "#a855f7" };

  function rename(boxId: string, version: string, text: string) {
    return {
      kind: "updateElement" as const,
      elementId: boxId,
      baseVersion: version,
      changes: { text },
    };
  }

  function revise(doc: Y.Doc, id: string, text: string, agent = claude) {
    const box = readDeck(doc).slides[0].elements[0];
    const result = reviseProposal(
      doc,
      agent,
      id,
      text,
      rename(box.id, elementVersion(box), text),
    );
    if (!result.ok) throw new Error(result.reason);
    return result.proposal;
  }

  it("keeps the reason a person gave and who gave it", () => {
    const { doc, boxId, version } = deckWithTitle();
    const p = addProposal(
      doc,
      claude,
      "Long",
      rename(boxId, version, "A very long title"),
    );
    expect(rejectProposal(doc, p.id, "Jordan", "  too wordy ")).toEqual({
      ok: true,
    });
    expect(listProposals(doc)[0]).toMatchObject({
      status: "rejected",
      decidedBy: "Jordan",
      note: "too wordy",
    });

    const q = addProposal(doc, claude, "Other", rename(boxId, version, "x"));
    rejectProposal(doc, q.id, "Jordan", "   ");
    expect(proposalsMap(doc).get(q.id)).not.toHaveProperty("note");
  });

  it("links a revision to the rejected proposal and leaves the deck alone", () => {
    const { doc, boxId, version } = deckWithTitle();
    const v1 = addProposal(
      doc,
      claude,
      "Long",
      rename(boxId, version, "A very long title"),
    );
    rejectProposal(doc, v1.id, "Jordan", "too wordy");
    const v2 = revise(doc, v1.id, "Short");
    expect(v2).toMatchObject({ status: "pending", revises: v1.id });
    expect(proposalsMap(doc).get(v1.id)?.status).toBe("rejected");
    expect(getElement(doc, boxId)?.text).toBe("Old");
    expect(acceptProposal(doc, v2.id, "Jordan").ok).toBe(true);
    expect(getElement(doc, boxId)?.text).toBe("Short");
  });

  it("supersedes a still-pending proposal so only one version can be accepted", () => {
    const { doc, boxId, version } = deckWithTitle();
    const v1 = addProposal(doc, claude, "Long", rename(boxId, version, "Long"));
    const v2 = revise(doc, v1.id, "Short");
    expect(proposalsMap(doc).get(v1.id)).toMatchObject({
      status: "superseded",
      decidedBy: "Claude",
    });
    expect(acceptProposal(doc, v1.id, "Jordan")).toEqual({
      ok: false,
      reason: "Already superseded.",
    });
    expect(proposalsMap(doc).get(v2.id)?.status).toBe("pending");
  });

  it("only lets the same agent revise its own proposal", () => {
    const { doc, boxId, version } = deckWithTitle();
    const v1 = addProposal(doc, claude, "Long", rename(boxId, version, "Long"));
    rejectProposal(doc, v1.id, "Jordan", "too wordy");
    expect(() => revise(doc, v1.id, "Mine now", sam)).toThrow(
      /Only Claude can revise/,
    );
    expect(listProposals(doc)).toHaveLength(1);
  });

  it("refuses to revise an accepted, missing or already revised proposal", () => {
    const { doc, boxId, version } = deckWithTitle();
    const v1 = addProposal(doc, claude, "Long", rename(boxId, version, "Long"));
    rejectProposal(doc, v1.id, "Jordan", "too wordy");
    const v2 = revise(doc, v1.id, "Short");
    expect(() => revise(doc, v1.id, "Fork")).toThrow(/already revised/);
    expect(() => revise(doc, "nope", "x")).toThrow(/No such proposal/);
    acceptProposal(doc, v2.id, "Jordan");
    expect(() => revise(doc, v2.id, "Again")).toThrow(/accepted/);
    expect(listProposals(doc)).toHaveLength(2);
  });

  it("orders a chain oldest first from any of its versions", () => {
    const { doc, boxId, version } = deckWithTitle();
    const v1 = addProposal(doc, claude, "v1", rename(boxId, version, "1"));
    const other = addProposal(
      doc,
      claude,
      "other",
      rename(boxId, version, "o"),
    );
    rejectProposal(doc, v1.id, "Jordan", "too wordy");
    const v2 = revise(doc, v1.id, "v2");
    rejectProposal(doc, v2.id, "Jordan", "keep the brand blue");
    const v3 = revise(doc, v2.id, "v3");
    // Timestamps can tie or run backwards across machines; the links decide.
    const map = proposalsMap(doc);
    doc.transact(() =>
      map.set(v1.id, { ...(map.get(v1.id) as Proposal), createdAt: 9e15 }),
    );

    const all = listProposals(doc);
    for (const id of [v1.id, v2.id, v3.id])
      expect(proposalChain(all, id).map((p) => p.summary)).toEqual([
        "v1",
        "v2",
        "v3",
      ]);
    expect(proposalChain(all, other.id)).toHaveLength(1);
    expect(proposalChain(all, "nope")).toEqual([]);
    expect(
      latestVersions(all)
        .map((p) => p.summary)
        .sort(),
    ).toEqual(["other", "v3"]);
  });
});
