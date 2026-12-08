import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { baseSlide, previewSlide, touchedSlides } from "../src/shared/preview";
import {
  deleteElement,
  elementVersion,
  getElement,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  type ChangeSet,
  changeSetProblem,
  listProposals,
  rejectProposal,
  staleReason,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import { listVersions } from "../src/shared/versions";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const claude = { name: "Claude", color: "#f97316" };

// Retitles slide 1, drops slide 2's first box, and adds a slide after slide 1
// with two boxes on it.
function restructure() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const before = readDeck(doc);
  const title = before.slides[0].elements[0];
  const dropped = before.slides[1].elements[0];
  const set: ChangeSet = {
    kind: "changeSet",
    ops: [
      {
        kind: "updateElement",
        elementId: title.id,
        baseVersion: elementVersion(title),
        changes: { text: "FY2026 at a glance" },
      },
      {
        kind: "deleteElement",
        elementId: dropped.id,
        baseVersion: elementVersion(dropped),
      },
      { kind: "addSlide", index: 1, ref: "agenda" },
      {
        kind: "addElement",
        slideId: "agenda",
        element: { type: "text", text: "Agenda" },
      },
      {
        kind: "addElement",
        slideId: "agenda",
        element: { type: "rect", x: 500 },
      },
    ],
  };
  const p = addProposal(doc, claude, "Restructure the opening", set);
  return { doc, before, title, dropped, set, p };
}

describe("change sets", () => {
  it("applies every edit in one transaction and saves one version", () => {
    const { doc, before, title, dropped, p } = restructure();
    let updates = 0;
    doc.on("update", () => updates++);
    expect(acceptProposal(doc, p.id, "Jordan")).toEqual({ ok: true });
    expect(updates).toBe(1);

    const after = readDeck(doc);
    expect(after.slides).toHaveLength(before.slides.length + 1);
    expect(getElement(doc, title.id)?.text).toBe("FY2026 at a glance");
    expect(getElement(doc, dropped.id)).toBeNull();
    const agenda = after.slides[1];
    expect(agenda.elements.map((el) => [el.type, el.x])).toEqual([
      ["text", 80],
      ["rect", 500],
    ]);
    expect(agenda.elements[0].text).toBe("Agenda");
    expect(listProposals(doc)[0]).toMatchObject({
      status: "accepted",
      decidedBy: "Jordan",
    });
    expect(listVersions(doc)).toHaveLength(1);
  });

  it("holds the whole set when one edit is stale, and says which", () => {
    const { doc, before, dropped, p } = restructure();
    updateElement(doc, dropped.id, { text: "Jordan's" });
    const snapshot = JSON.stringify(readDeck(doc));
    expect(staleReason(doc, p.op)).toBe(
      "Edit 2 of 5: Someone changed the box after the agent read it.",
    );
    expect(acceptProposal(doc, p.id, "Jordan")).toEqual({
      ok: false,
      reason: "Edit 2 of 5: Someone changed the box after the agent read it.",
    });
    expect(JSON.stringify(readDeck(doc))).toBe(snapshot);
    expect(listVersions(doc)).toHaveLength(0);

    // Applying anyway still applies all of it.
    expect(
      acceptProposal(doc, p.id, "Jordan", { overrideStale: true }),
    ).toEqual({ ok: true });
    expect(readDeck(doc).slides).toHaveLength(before.slides.length + 1);
    expect(getElement(doc, dropped.id)).toBeNull();
  });

  it("can't apply anyway once a box it edits is gone", () => {
    const { doc, title, p } = restructure();
    deleteElement(doc, title.id);
    expect(staleReason(doc, p.op)).toMatch(/^Edit 1 of 5: .*deleted/);
    const result = acceptProposal(doc, p.id, "Jordan", { overrideStale: true });
    expect(result.ok).toBe(false);
    expect(listProposals(doc)[0].status).toBe("pending");
  });

  it("rejects the whole set", () => {
    const { doc, before, p } = restructure();
    expect(rejectProposal(doc, p.id, "Jordan")).toEqual({ ok: true });
    expect(readDeck(doc)).toEqual(before);
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(false);
  });

  it("undoes the whole set in one step", () => {
    const { doc, before, p } = restructure();
    const undo = createUndoManager(doc);
    acceptProposal(doc, p.id, "Jordan");
    undo.undo();
    expect(readDeck(doc)).toEqual(before);
    expect(listProposals(doc)[0].status).toBe("pending");
    undo.redo();
    expect(readDeck(doc).slides).toHaveLength(before.slides.length + 1);
  });

  it("only lets an edit use a slide ref an earlier edit adds", () => {
    const { doc, before } = restructure();
    const box = { type: "text" as const };
    expect(
      changeSetProblem(doc, [
        { kind: "addElement", slideId: "later", element: box },
        { kind: "addSlide", ref: "later" },
      ]),
    ).toMatch(/^Edit 1 uses the slide "later" before/);
    expect(
      changeSetProblem(doc, [
        { kind: "addSlide", ref: "x" },
        { kind: "addSlide", ref: "x" },
      ]),
    ).toMatch(/^Edit 2: the ref "x" is already taken/);
    expect(
      changeSetProblem(doc, [{ kind: "addSlide", ref: before.slides[0].id }]),
    ).toMatch(/already taken/);
    // A box's ref names it for animations, so two boxes can't share one.
    const slideId = before.slides[0].id;
    expect(
      changeSetProblem(doc, [
        { kind: "addElement", slideId, element: box, ref: "badge" },
        { kind: "addElement", slideId, element: box, ref: "badge" },
      ]),
    ).toMatch(/^Edit 2: the ref "badge" is already taken/);
    expect(
      staleReason(doc, {
        kind: "changeSet",
        ops: [{ kind: "addElement", slideId: "nowhere", element: box }],
      }),
    ).toMatch(/slide was deleted/);
  });

  it("previews every slide it touches, new ones included", () => {
    const { before, title, dropped, set } = restructure();
    const touched = touchedSlides(before, set);
    expect(touched).toEqual([
      { id: before.slides[0].id, number: 1, isNew: false },
      { id: "agenda", number: 2, isNew: true },
      { id: before.slides[1].id, number: 2, isNew: false },
    ]);
    const first = previewSlide(before.slides[0], set)!;
    expect(first.elements.find((el) => el.id === title.id)?.text).toBe(
      "FY2026 at a glance",
    );
    const agenda = previewSlide(baseSlide(before, "agenda"), set)!;
    expect(agenda.elements.map((el) => el.type)).toEqual(["text", "rect"]);
    // A deleted box stays in the preview, so it can be highlighted.
    const second = previewSlide(before.slides[1], set)!;
    expect(second.elements.some((el) => el.id === dropped.id)).toBe(true);
    expect(previewSlide(before.slides[2], set)).toBeNull();
  });
});

interface Box {
  id: string;
  text: string;
  version: string;
}
interface ReadDeck {
  slides: { number: number; id: string; boxes: Box[] }[];
}

describe("propose_change_set", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  it("queues the edits as one proposal that changes nothing until accepted", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", {
      deck: "sets",
    });
    const doc = decks.docs.get("sets")!;
    const before = JSON.stringify(readDeck(doc));
    const title = slides[0].boxes[0];
    const result = await callJson<{ proposalId: string }>(
      client,
      "propose_change_set",
      {
        deck: "sets",
        summary: "Add an agenda",
        edits: [
          {
            kind: "update_box",
            boxId: title.id,
            baseVersion: title.version,
            changes: { text: "Review" },
          },
          { kind: "add_slide", position: 2, ref: "agenda" },
          {
            kind: "add_box",
            slideId: "agenda",
            box: { type: "text", text: "Agenda", fontSize: 40 },
          },
        ],
      },
    );
    expect(JSON.stringify(readDeck(doc))).toBe(before);
    const [proposal] = listProposals(doc);
    expect(proposal.id).toBe(result.proposalId);
    expect(proposal.op).toEqual({
      kind: "changeSet",
      ops: [
        {
          kind: "updateElement",
          elementId: title.id,
          baseVersion: title.version,
          changes: { text: "Review" },
        },
        // Placed after the slide that was first, not only by number.
        {
          kind: "addSlide",
          index: 1,
          ref: "agenda",
          after: readDeck(doc).slides[0].id,
          skip: 0,
        },
        {
          kind: "addElement",
          slideId: "agenda",
          element: { type: "text", text: "Agenda", fontSize: 40 },
        },
      ],
    });

    const listed = await callJson<{ id: string; edits?: number }[]>(
      client,
      "list_proposals",
      { deck: "sets" },
    );
    expect(listed[0]).toEqual({
      id: proposal.id,
      agent: "Claude",
      summary: expect.any(String),
      status: "pending",
      edits: 3,
      boxes: [title.id],
    });

    acceptProposal(doc, proposal.id, "Jordan");
    const agenda = readDeck(doc).slides[1];
    expect(agenda.elements[0]).toMatchObject({ text: "Agenda", fontSize: 40 });
    await client.close();
  });

  it("refuses a stale set, a bad ref and an empty change, naming the edit", async () => {
    const client = await connectAgent(mcp.url);
    const { slides } = await callJson<ReadDeck>(client, "read_deck", {
      deck: "refused",
    });
    const box = slides[0].boxes[0];
    const propose = (edits: unknown[]) =>
      callJson(client, "propose_change_set", {
        deck: "refused",
        summary: "Bad",
        edits,
      });
    await expect(
      propose([
        { kind: "add_slide" },
        {
          kind: "delete_box",
          boxId: box.id,
          baseVersion: "00000000",
        },
      ]),
    ).rejects.toThrow(/^Edit 2 of 2: Someone changed the box/);
    await expect(
      propose([{ kind: "add_box", slideId: "new", box: { type: "text" } }]),
    ).rejects.toThrow(/no slide "new"/);
    await expect(
      propose([
        { kind: "add_box", slideId: "new", box: { type: "text" } },
        { kind: "add_slide", ref: "new" },
      ]),
    ).rejects.toThrow(/before the edit that adds that slide/);
    await expect(
      propose([
        {
          kind: "update_box",
          boxId: box.id,
          baseVersion: box.version,
          changes: {},
        },
      ]),
    ).rejects.toThrow(/Edit 1: `changes` is empty/);
    await expect(propose([])).rejects.toThrow();
    expect(listProposals(decks.docs.get("refused")!)).toHaveLength(0);
    await client.close();
  });
});
