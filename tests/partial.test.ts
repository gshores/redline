import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { animationsWithDefaults } from "../src/shared/animations";
import { blameOf } from "../src/shared/blame";
import {
  addElement,
  addSlide,
  deleteElement,
  elementVersion,
  getElement,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import { proposedDeck } from "../src/shared/preview";
import {
  acceptProposal,
  addProposal,
  type ChangeSet,
  listProposals,
  partialResult,
  partsOf,
  pickParts,
  staleReason,
  togglePart,
} from "../src/shared/proposals";
import { createUndoManager } from "../src/shared/undo";
import { listVersions, restoreVersion } from "../src/shared/versions";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const claude = { name: "Claude", color: "#f97316" };

function deckWithBox() {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  const boxId =
    addElement(doc, slideId, { type: "text", text: "Old", x: 10, y: 20 }) ?? "";
  const base = () => elementVersion(getElement(doc, boxId)!);
  return { doc, slideId, boxId, base };
}

function proposeRestyle() {
  const { doc, boxId, base } = deckWithBox();
  const p = addProposal(doc, claude, "Restyle", {
    kind: "updateElement",
    elementId: boxId,
    baseVersion: base(),
    changes: { text: "New", color: "#ff0000", x: 100, y: 200 },
  });
  return { doc, boxId, p };
}

// Restyles the box, deletes a second box, and adds a slide with a box on it.
function proposeSet() {
  const { doc, slideId, boxId, base } = deckWithBox();
  const otherId = addElement(doc, slideId, { type: "rect" }) ?? "";
  const set: ChangeSet = {
    kind: "changeSet",
    ops: [
      {
        kind: "updateElement",
        elementId: boxId,
        baseVersion: base(),
        changes: { text: "New", x: 100, y: 200 },
      },
      {
        kind: "deleteElement",
        elementId: otherId,
        baseVersion: elementVersion(getElement(doc, otherId)!),
      },
      { kind: "addSlide", ref: "extra" },
      {
        kind: "addElement",
        slideId: "extra",
        element: { type: "text", text: "Added" },
      },
    ],
  };
  const p = addProposal(doc, claude, "Tidy up", set);
  return { doc, boxId, otherId, p };
}

describe("taking part of a box update", () => {
  it("splits it into parts, keeping linked properties together", () => {
    const parts = partsOf({
      kind: "updateElement",
      elementId: "box",
      baseVersion: "",
      changes: { text: "a", y: 2, w: 3, x: 1, h: 4, flipV: true },
    });
    expect(parts.map((p) => [p.key, p.name, p.fields])).toEqual([
      ["1:text", "text", ["text"]],
      ["1:position", "position", ["x", "y"]],
      ["1:size", "size", ["w", "h"]],
      ["1:flip", "flip", ["flipV"]],
    ]);
  });

  it("applies only the ticked changes and records what was taken", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["1:text"] })).toEqual({
      ok: true,
    });
    expect(getElement(doc, boxId)).toMatchObject({
      text: "New",
      color: "#1f2937",
      x: 10,
      y: 20,
    });
    const [accepted] = listProposals(doc);
    expect(accepted).toMatchObject({
      status: "accepted",
      decidedBy: "Jordan",
      acceptedParts: ["1:text"],
    });
    // The review report places it between versions by this.
    expect(accepted.decidedAt).toEqual(expect.any(Number));
    expect(partialResult(accepted)).toEqual({
      taken: [expect.objectContaining({ edit: 1, changes: { text: "New" } })],
      left: [
        expect.objectContaining({
          edit: 1,
          changes: { color: "#ff0000", x: 100, y: 200 },
        }),
      ],
    });
  });

  it("applies the taken part in one transaction", () => {
    const { doc, p } = proposeRestyle();
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    acceptProposal(doc, p.id, "Jordan", { take: ["1:position", "1:color"] });
    expect(transactions).toBe(1);
  });

  it("never moves a box halfway", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["1:x"] })).toEqual({
      ok: false,
      reason: 'This suggestion has no part "1:x".',
    });
    acceptProposal(doc, p.id, "Jordan", { take: ["1:position"] });
    expect(getElement(doc, boxId)).toMatchObject({ x: 100, y: 200 });
  });

  it("needs at least one part ticked", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: [] }).ok).toBe(false);
    expect(getElement(doc, boxId)?.text).toBe("Old");
    expect(listProposals(doc)[0].status).toBe("pending");
  });

  it("takes everything ticked as a whole accept", () => {
    const { doc, p } = proposeRestyle();
    acceptProposal(doc, p.id, "Jordan", {
      take: ["1:text", "1:color", "1:position"],
    });
    expect(listProposals(doc)[0].acceptedParts).toBeUndefined();
    expect(listVersions(doc)[0].name).toBe(
      "Before Claude's suggestion: Restyle",
    );
  });

  it("still holds a stale update, and applies only the ticked part on purpose", () => {
    const { doc, boxId, p } = proposeRestyle();
    // Jordan moved the box; Sam wants only Claude's text.
    updateElement(doc, boxId, { x: 50 });
    expect(acceptProposal(doc, p.id, "Sam", { take: ["1:text"] }).ok).toBe(
      false,
    );
    expect(
      acceptProposal(doc, p.id, "Sam", {
        take: ["1:text"],
        overrideStale: true,
      }).ok,
    ).toBe(true);
    expect(getElement(doc, boxId)).toMatchObject({ text: "New", x: 50 });
  });

  it("names what was taken and left in the version it saves", () => {
    const { doc, boxId, p } = proposeRestyle();
    acceptProposal(doc, p.id, "Jordan", { take: ["1:text"] });
    const version = listVersions(doc)[0];
    expect(version.name).toBe(
      "Before Claude's suggestion: Restyle (took text; left color, position)",
    );
    restoreVersion(doc, version.id, "Jordan");
    expect(getElement(doc, boxId)?.text).toBe("Old");
  });

  it("credits the agent in the box history only for what was taken", () => {
    const { doc, boxId, p } = proposeRestyle();
    acceptProposal(doc, p.id, "Jordan", { take: ["1:position"] });
    const blame = blameOf(doc, boxId, ["x", "y", "text", "color"]);
    expect(blame.last.x).toMatchObject({ by: "Jordan", proposalId: p.id });
    expect(blame.last.y?.proposalId).toBe(p.id);
    expect(blame.last.text?.proposalId).toBeUndefined();
    expect(blame.last.color?.proposalId).toBeUndefined();
    expect(blame.history[0]).toMatchObject({
      proposalId: p.id,
      keys: ["x", "y"],
    });
  });

  it("is undone in one step, back to pending", () => {
    const { doc, boxId, p } = proposeRestyle();
    const undo = createUndoManager(doc);
    acceptProposal(doc, p.id, "Jordan", { take: ["1:text"] });
    undo.undo();
    expect(getElement(doc, boxId)?.text).toBe("Old");
    const [back] = listProposals(doc);
    expect(back.status).toBe("pending");
    expect(back.acceptedParts).toBeUndefined();
  });

  it("can't take part of a single edit that isn't a box update", () => {
    const doc = new Y.Doc();
    const p = addProposal(doc, claude, "Add", { kind: "addSlide" });
    expect(partsOf(p.op).map((part) => part.key)).toEqual(["1"]);
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["1:text"] }).ok).toBe(
      false,
    );
  });
});

describe("taking part of a change set", () => {
  it("lists each edit, and each change of an update, as a part", () => {
    const { p } = proposeSet();
    expect(partsOf(p.op).map((part) => [part.key, part.name])).toEqual([
      ["1:text", "edit 1 text"],
      ["1:position", "edit 1 position"],
      ["2", "edit 2"],
      ["3", "edit 3"],
      ["4", "edit 4"],
    ]);
  });

  it("applies only the ticked edits, in one transaction", () => {
    const { doc, boxId, otherId, p } = proposeSet();
    const slides = readDeck(doc).slides.length;
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    expect(
      acceptProposal(doc, p.id, "Jordan", { take: ["1:text", "3", "4"] }),
    ).toEqual({ ok: true });
    expect(transactions).toBe(1);
    expect(getElement(doc, boxId)).toMatchObject({ text: "New", x: 10 });
    expect(getElement(doc, otherId)).not.toBeNull();
    const deck = readDeck(doc);
    expect(deck.slides).toHaveLength(slides + 1);
    expect(deck.slides.at(-1)?.elements[0].text).toBe("Added");
    expect(listVersions(doc)[0].name).toBe(
      "Before Claude's suggestion: Tidy up (took edit 1 text, edit 3, edit 4; left edit 1 position, edit 2)",
    );
  });

  it("tells the agent which edits were taken and left, by number", () => {
    const { doc, p } = proposeSet();
    acceptProposal(doc, p.id, "Jordan", { take: ["1:position", "2"] });
    const result = partialResult(listProposals(doc)[0]);
    expect(result?.taken).toEqual([
      expect.objectContaining({ edit: 1, changes: { x: 100, y: 200 } }),
      expect.objectContaining({ edit: 2, kind: "deleteElement" }),
    ]);
    expect(result?.left).toEqual([
      expect.objectContaining({ edit: 1, changes: { text: "New" } }),
      expect.objectContaining({ edit: 3, kind: "addSlide" }),
      expect.objectContaining({ edit: 4, kind: "addElement" }),
    ]);
  });

  it("won't put a box on a slide it isn't taking", () => {
    const { doc, p } = proposeSet();
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["4"] })).toEqual({
      ok: false,
      reason: "Edit 4 needs the slide edit 3 adds.",
    });
  });

  it("ticks a new slide with the edits that use it", () => {
    const { p } = proposeSet();
    const all = partsOf(p.op).map((part) => part.key);
    const withoutSlide = togglePart(p.op, all, "3");
    expect(withoutSlide).toEqual(["1:text", "1:position", "2"]);
    expect(togglePart(p.op, withoutSlide, "4")).toEqual(all);
    expect(togglePart(p.op, all, "2")).toEqual([
      "1:text",
      "1:position",
      "3",
      "4",
    ]);
    // A part it doesn't have, from a card drawn before a revision, is ignored.
    expect(togglePart(p.op, withoutSlide, "9")).toBe(withoutSlide);
  });

  it("lets a person leave out a stale edit instead of overriding it", () => {
    const { doc, boxId, otherId, p } = proposeSet();
    deleteElement(doc, otherId);
    expect(staleReason(doc, p.op)).toBe(
      "Edit 2 of 4: The box was deleted after the agent read it.",
    );
    const take = ["1:text", "1:position", "3", "4"];
    expect(staleReason(doc, p.op, take)).toBeNull();
    expect(acceptProposal(doc, p.id, "Jordan", { take }).ok).toBe(true);
    expect(getElement(doc, boxId)?.text).toBe("New");
    expect(listVersions(doc)[0].name).toBe(
      "Before Claude's suggestion: Tidy up (took edit 1, edit 3, edit 4; left edit 2)",
    );
  });

  it("won't animate a box it isn't taking", () => {
    const { doc, slideId } = deckWithBox();
    const p = addProposal(doc, claude, "Chart", {
      kind: "changeSet",
      ops: [
        {
          kind: "addElement",
          slideId,
          ref: "chart",
          element: { type: "text", text: "Chart" },
        },
        {
          kind: "setAnimations",
          slideId,
          animations: animationsWithDefaults([
            { elementId: "chart", effect: "fade" },
          ]),
        },
      ],
    });
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["2"] })).toEqual({
      ok: false,
      reason: "Edit 2 animates the box edit 1 adds.",
    });
    expect(readDeck(doc).slides[0].animations).toEqual([]);
    // Ticking the animation ticks the box; unticking the box unticks it.
    expect(togglePart(p.op, [], "2")).toEqual(["1", "2"]);
    expect(togglePart(p.op, ["1", "2"], "1")).toEqual([]);
  });

  it("previews only the ticked parts", () => {
    const { doc, boxId, otherId, p } = proposeSet();
    const deck = readDeck(doc);
    const after = proposedDeck(deck, pickParts(p.op, ["1:text"]));
    expect(after.slides).toHaveLength(deck.slides.length);
    const box = after.slides[0].elements.find((el) => el.id === boxId);
    expect(box).toMatchObject({ text: "New", x: 10 });
    expect(after.slides[0].elements.some((el) => el.id === otherId)).toBe(true);
  });
});

describe("a partial accept over MCP", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("shows the agent what was taken and what was left", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<{
      slides: { boxes: { id: string; version: string }[] }[];
    }>(client, "read_deck", { deck: "partial" });
    const box = slides[0].boxes[0];
    const { proposalId } = await callJson<{ proposalId: string }>(
      client,
      "propose_change_set",
      {
        deck: "partial",
        summary: "Bigger, lower, and a new slide",
        edits: [
          {
            kind: "update_box",
            boxId: box.id,
            baseVersion: box.version,
            changes: { fontSize: 60, x: 40, y: 300 },
          },
          { kind: "add_slide" },
        ],
      },
    );
    const doc = decks.docs.get("partial") as Y.Doc;
    acceptProposal(doc, proposalId, "Jordan", { take: ["1:fontSize"] });

    const taken = {
      taken: [expect.objectContaining({ edit: 1, changes: { fontSize: 60 } })],
      left: [
        expect.objectContaining({ edit: 1, changes: { x: 40, y: 300 } }),
        expect.objectContaining({ edit: 2, kind: "addSlide" }),
      ],
    };
    const listed = await callJson<object[]>(client, "list_proposals", {
      deck: "partial",
      detail: true,
    });
    // Listed briefly, it's named in words instead.
    const brief = await callJson<object[]>(client, "list_proposals", {
      deck: "partial",
    });
    expect(brief.at(-1)).toMatchObject({
      status: "accepted",
      partly: "took edit 1 fontSize; left edit 1 position, edit 2",
    });
    expect(listed.at(-1)).toMatchObject({ status: "accepted", ...taken });
    const waited = await callJson<{ decided: object[] }>(
      client,
      "wait_for_decision",
      { deck: "partial", proposalIds: [proposalId], seconds: 0 },
    );
    expect(waited.decided[0]).toMatchObject({ status: "accepted", ...taken });
    await client.close();
  });
});
