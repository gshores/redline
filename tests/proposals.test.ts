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
import { animationsWithDefaults } from "../src/shared/animations";
import {
  acceptProposal,
  addProposal,
  changeSetProblem,
  latestVersions,
  listProposals,
  type Proposal,
  proposalChain,
  proposalsMap,
  rejectProposal,
  reviseProposal,
  staleReason,
} from "../src/shared/proposals";
import { askAgent, claimRequest, reopenRequest } from "../src/shared/requests";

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

  it("refuses a ref in a change set that's already an id in the deck", () => {
    const { doc, slideId, boxId } = deckWithTitle();
    const other = addSlide(doc);
    expect(
      changeSetProblem(doc, [
        {
          kind: "addElement",
          slideId,
          ref: other,
          element: { type: "rect" },
        },
        { kind: "setBackground", slideId: other, color: "#ff0000" },
      ]),
    ).toBe(`Edit 1: the ref "${other}" is already taken.`);
    expect(
      changeSetProblem(doc, [
        { kind: "addSlide", ref: boxId },
        {
          kind: "setAnimations",
          slideId,
          animations: animationsWithDefaults([
            { elementId: boxId, effect: "fade" },
          ]),
        },
      ]),
    ).toBe(`Edit 1: the ref "${boxId}" is already taken.`);
    expect(
      changeSetProblem(doc, [
        { kind: "addElement", slideId, ref: "a", element: { type: "rect" } },
        { kind: "addSlide", ref: "a" },
      ]),
    ).toBe('Edit 2: the ref "a" is already taken.');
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
    const ids = readDeck(doc).slides.map((s) => s.id);
    const created = ids.find((id) => id !== slideId);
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
    links: [{ tableId: "t", row: 1, col: 0, format: "plain" }],
    name: "Title",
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

  it("won't take over a request someone else claimed since", () => {
    const { doc, boxId, version } = deckWithTitle();
    const { id } = askAgent(doc, "Shorter title", {}, "Jordan");
    claimRequest(doc, id, claude);
    const v1 = addProposal(
      doc,
      claude,
      "Long",
      rename(boxId, version, "Long"),
      id,
    );
    rejectProposal(doc, v1.id, "Jordan");
    reopenRequest(doc, id, "Jordan");
    claimRequest(doc, id, sam);
    expect(() => revise(doc, v1.id, "Short")).toThrow(
      "Claude (Sam) is already working on the request it answers.",
    );
    // Sam's own proposals answer it as before.
    const s1 = addProposal(doc, sam, "Sam's", rename(boxId, version, "S"), id);
    rejectProposal(doc, s1.id, "Jordan");
    expect(revise(doc, s1.id, "Short", sam).requestId).toBe(id);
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

describe("two people deciding at once", () => {
  const sync = (a: Y.Doc, b: Y.Doc) => {
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  };

  it("adds a suggested box and slide once when both accept it", () => {
    const { doc, slideId } = deckWithTitle();
    const p = addProposal(doc, claude, "Add a box and a slide", {
      kind: "changeSet",
      ops: [
        { kind: "addElement", slideId, element: { type: "rect" } },
        { kind: "addSlide", ref: "new" },
        { kind: "addElement", slideId: "new", element: { type: "ellipse" } },
      ],
    });
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(acceptProposal(other, p.id, "Sam").ok).toBe(true);
    sync(doc, other);
    for (const d of [doc, other]) {
      const { slides } = readDeck(d);
      expect(slides).toHaveLength(2);
      expect(slides[0].elements).toHaveLength(2);
      expect(slides[1].elements).toHaveLength(1);
    }
    expect(readDeck(doc)).toEqual(readDeck(other));
  });
});
