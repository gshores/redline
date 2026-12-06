import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  elementVersion,
  getElement,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  changeGroups,
  listProposals,
} from "../src/shared/proposals";
import { listVersions, restoreVersion } from "../src/shared/versions";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const claude = { name: "Claude", color: "#f97316" };

function proposeRestyle(changes = {}) {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  const boxId =
    addElement(doc, slideId, { type: "text", text: "Old", x: 10, y: 20 }) ?? "";
  const p = addProposal(doc, claude, "Restyle", {
    kind: "updateElement",
    elementId: boxId,
    baseVersion: elementVersion(getElement(doc, boxId)!),
    changes: { text: "New", color: "#ff0000", x: 100, y: 200, ...changes },
  });
  return { doc, boxId, p };
}

describe("taking part of a suggestion", () => {
  it("groups changes that only make sense together", () => {
    expect(
      changeGroups({ text: "a", y: 2, w: 3, x: 1, h: 4, flipV: true }),
    ).toEqual([
      { name: "text", fields: ["text"] },
      { name: "position", fields: ["x", "y"] },
      { name: "size", fields: ["w", "h"] },
      { name: "flip", fields: ["flipV"] },
    ]);
  });

  it("applies only the ticked changes and records what was taken", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["text"] })).toEqual({
      ok: true,
    });
    expect(getElement(doc, boxId)).toMatchObject({
      text: "New",
      color: "#1f2937",
      x: 10,
      y: 20,
    });
    expect(listProposals(doc)[0]).toMatchObject({
      status: "accepted",
      decidedBy: "Jordan",
      acceptedFields: ["text"],
    });
  });

  it("applies the taken part in one transaction", () => {
    const { doc, p } = proposeRestyle();
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    acceptProposal(doc, p.id, "Jordan", { take: ["position", "color"] });
    expect(transactions).toBe(1);
  });

  it("never moves a box halfway", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["x"] })).toEqual({
      ok: false,
      reason: "This suggestion doesn't change x.",
    });
    acceptProposal(doc, p.id, "Jordan", { take: ["position"] });
    expect(getElement(doc, boxId)).toMatchObject({ x: 100, y: 200 });
  });

  it("needs at least one change ticked", () => {
    const { doc, boxId, p } = proposeRestyle();
    expect(acceptProposal(doc, p.id, "Jordan", { take: [] }).ok).toBe(false);
    expect(getElement(doc, boxId)?.text).toBe("Old");
    expect(listProposals(doc)[0].status).toBe("pending");
  });

  it("takes everything ticked as a whole accept", () => {
    const { doc, p } = proposeRestyle();
    acceptProposal(doc, p.id, "Jordan", {
      take: ["text", "color", "position"],
    });
    expect(listProposals(doc)[0].acceptedFields).toBeUndefined();
  });

  it("still holds a stale suggestion, and applies only the ticked part on purpose", () => {
    const { doc, boxId, p } = proposeRestyle();
    // Jordan moved the box; Sam wants only Claude's text.
    updateElement(doc, boxId, { x: 50 });
    expect(acceptProposal(doc, p.id, "Sam", { take: ["text"] }).ok).toBe(false);
    expect(
      acceptProposal(doc, p.id, "Sam", { take: ["text"], overrideStale: true })
        .ok,
    ).toBe(true);
    expect(getElement(doc, boxId)).toMatchObject({ text: "New", x: 50 });
  });

  it("names what was taken and left in the version it saves", () => {
    const { doc, boxId, p } = proposeRestyle();
    acceptProposal(doc, p.id, "Jordan", { take: ["text"] });
    const version = listVersions(doc)[0];
    expect(version.name).toBe(
      "Before Claude's suggestion: Restyle (took text; left color, position)",
    );
    restoreVersion(doc, version.id, "Jordan");
    expect(getElement(doc, boxId)?.text).toBe("Old");
  });

  it("can't take part of a suggestion that isn't a box update", () => {
    const doc = new Y.Doc();
    const p = addProposal(doc, claude, "Add", { kind: "addSlide" });
    expect(acceptProposal(doc, p.id, "Jordan", { take: ["text"] }).ok).toBe(
      false,
    );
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
      "propose_update_box",
      {
        deck: "partial",
        summary: "Bigger and lower",
        boxId: box.id,
        baseVersion: box.version,
        changes: { fontSize: 60, x: 40, y: 300 },
      },
    );
    const doc = decks.docs.get("partial") as Y.Doc;
    acceptProposal(doc, proposalId, "Jordan", { take: ["fontSize"] });

    const [listed] = await callJson<object[]>(client, "list_proposals", {
      deck: "partial",
    });
    expect(listed).toMatchObject({
      status: "accepted",
      taken: { fontSize: 60 },
      left: { x: 40, y: 300 },
    });
    await client.close();
  });
});
