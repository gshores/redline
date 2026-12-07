import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  elementVersion,
  getElement,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  rejectProposal,
  staleReason,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import { listVersions, saveVersion } from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };

// Jordan's editor and the server, kept in sync. Updates from the other side
// arrive with "remote" as their origin, as they do through the provider.
function pair() {
  const server = new Y.Doc();
  seedDemoDeck(server);
  const jordan = new Y.Doc();
  Y.applyUpdate(jordan, Y.encodeStateAsUpdate(server), "remote");
  server.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== "remote") Y.applyUpdate(jordan, u, "remote");
  });
  jordan.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin !== "remote") Y.applyUpdate(server, u, "remote");
  });
  const undo = createUndoManager(jordan);
  const box = readDeck(jordan).slides[0].elements[0];
  return { server, jordan, undo, box };
}

describe("undo and redo", () => {
  it("undoes and redoes a person's own edit", () => {
    const { jordan, undo, box } = pair();
    updateElement(jordan, box.id, { text: "Mine" });
    undo.undo();
    expect(getElement(jordan, box.id)?.text).toBe(box.text);
    undo.redo();
    expect(getElement(jordan, box.id)?.text).toBe("Mine");
  });

  it("never undoes someone else's edit", () => {
    const { server, jordan, undo, box } = pair();
    const other = readDeck(server).slides[1].elements[0];
    updateElement(jordan, box.id, { text: "Mine" });
    undo.stopCapturing();
    updateElement(server, other.id, { text: "Sam's" });
    undo.undo();
    expect(getElement(jordan, box.id)?.text).toBe(box.text);
    expect(getElement(jordan, other.id)?.text).toBe("Sam's");
    expect(undo.canUndo()).toBe(false);
  });

  it("puts an accepted suggestion back to pending, and keeps the saved version", () => {
    const { server, jordan, undo, box } = pair();
    const p = addProposal(server, claude, "Title", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Claude's" },
    });
    acceptProposal(jordan, p.id, "Jordan");
    undo.undo();
    expect(getElement(server, box.id)?.text).toBe(box.text);
    expect(listProposals(server)[0].status).toBe("pending");
    expect(listVersions(server)).toHaveLength(1);
  });

  it("holds a suggestion made from an edit that was then undone", () => {
    const { server, jordan, undo, box } = pair();
    updateElement(jordan, box.id, { text: "Mine" });
    const read = getElement(server, box.id)!;
    const p = addProposal(server, claude, "Tweak", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(read),
      changes: { text: "Claude's" },
    });
    undo.undo();
    expect(staleReason(jordan, p.op)).toMatch(/changed the box/);
    expect(acceptProposal(jordan, p.id, "Jordan").ok).toBe(false);
  });

  it("groups quick edits, like typing, into one step", () => {
    const { jordan, undo, box } = pair();
    for (const text of ["M", "Mi", "Min", "Mine"])
      updateElement(jordan, box.id, { text });
    undo.undo();
    expect(getElement(jordan, box.id)?.text).toBe(box.text);
  });

  it("undoes two quick accepts one at a time", () => {
    const { server, jordan, undo } = pair();
    const [a, b] = readDeck(jordan).slides[0].elements;
    const suggest = (id: string, text: string) =>
      addProposal(server, claude, text, {
        kind: "updateElement",
        elementId: id,
        baseVersion: elementVersion(getElement(server, id)!),
        changes: { text },
      });
    const first = suggest(a.id, "First");
    const second = suggest(b.id, "Second");
    const statuses = () =>
      [first, second].map(
        (p) => listProposals(jordan).find((x) => x.id === p.id)?.status,
      );
    acceptProposal(jordan, first.id, "Jordan");
    rejectProposal(jordan, second.id, "Jordan");
    updateElement(jordan, a.id, { text: "Typed" });

    undo.undo();
    expect(getElement(jordan, a.id)?.text).toBe("First");
    expect(statuses()).toEqual(["accepted", "rejected"]);
    undo.undo();
    expect(statuses()).toEqual(["accepted", "pending"]);
    undo.undo();
    expect(getElement(jordan, a.id)?.text).toBe(a.text);
    expect(statuses()).toEqual(["pending", "pending"]);
  });

  it("undoes table edits but not saving a version", () => {
    const { jordan, undo } = pair();
    const table = readDeck(jordan).tables[0];
    setCell(jordan, table.id, 1, 2, "1");
    saveVersion(jordan, "Keep", "Jordan");
    undo.undo();
    expect(readDeck(jordan).tables[0].cells[1][2]).toBe(table.cells[1][2]);
    expect(listVersions(jordan)).toHaveLength(1);
  });

  it("puts a rejected suggestion back to pending, and redoes the reject", () => {
    const { server, jordan, undo } = pair();
    const p = addProposal(server, claude, "Slide", { kind: "addSlide" });
    rejectProposal(jordan, p.id, "Jordan");
    undo.undo();
    expect(listProposals(server)[0]).toMatchObject({ status: "pending" });
    expect(listProposals(server)[0].decidedBy).toBeUndefined();
    undo.redo();
    expect(listProposals(server)[0]).toMatchObject({
      status: "rejected",
      decidedBy: "Jordan",
    });
  });

  // Bug: accept, undo, then someone else edits the box, then redo. The box
  // keeps their text but the suggestion goes back to "accepted", so the
  // record says Claude's edit is on the deck when it isn't. Redo should
  // either reapply both or leave the suggestion pending (and stale).
  it.todo(
    "doesn't mark a suggestion accepted on redo when its box changed since the undo",
  );
});
