import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addSlide,
  deleteSlide,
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
  staleReason,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import {
  AUTO_VERSIONS_KEPT,
  deleteVersion,
  listVersions,
  restoreVersion,
  saveVersion,
} from "../src/shared/versions";

const claude = { name: "Claude", color: "#f97316" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const deck = readDeck(doc);
  return { doc, box: deck.slides[0].elements[0], table: deck.tables[0] };
}

// A change that reaches every part of a version: a box, the slide list and a
// source cell.
function editEverything(doc: Y.Doc, boxId: string, tableId: string) {
  updateElement(doc, boxId, { text: "Changed", x: 300 });
  deleteSlide(doc, readDeck(doc).slides[1].id);
  addSlide(doc);
  setCell(doc, tableId, 1, 2, "1");
}

describe("version history", () => {
  it("restores slides, boxes, linked numbers and source tables", () => {
    const { doc, box, table } = demo();
    const saved = JSON.stringify(readDeck(doc));
    const id = saveVersion(doc, "Before the board meeting", "Jordan");

    editEverything(doc, box.id, table.id);
    expect(JSON.stringify(readDeck(doc))).not.toBe(saved);

    expect(restoreVersion(doc, id, "Jordan")).toBe(true);
    expect(JSON.stringify(readDeck(doc))).toBe(saved);
  });

  it("saves the deck before a restore, so the restore can be undone", () => {
    const { doc, box, table } = demo();
    const id = saveVersion(doc, "Start", "Jordan");
    editEverything(doc, box.id, table.id);
    const edited = JSON.stringify(readDeck(doc));

    restoreVersion(doc, id, "Sam");
    const before = listVersions(doc)[0];
    expect(before.name).toBe('Before restoring "Start"');
    expect(before.savedBy).toBe("Sam");
    expect(before.auto).toBe(true);

    restoreVersion(doc, before.id, "Sam");
    expect(JSON.stringify(readDeck(doc))).toBe(edited);
  });

  it("saves the deck before each accepted suggestion, so it can be undone", () => {
    const { doc, box } = demo();
    const original = JSON.stringify(readDeck(doc));
    const p = addProposal(doc, claude, "Sharper title", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: getElementVersion(doc, box.id),
      changes: { text: "Claude's title" },
    });
    expect(listVersions(doc)).toHaveLength(0);

    acceptProposal(doc, p.id, "Jordan");
    const [version] = listVersions(doc);
    expect(version.name).toBe("Before Claude's suggestion: Sharper title");
    expect(version.savedBy).toBe("Jordan");

    restoreVersion(doc, version.id, "Jordan");
    expect(JSON.stringify(readDeck(doc))).toBe(original);
    // The suggestion's own record isn't rewritten by the restore.
    expect(listProposals(doc)[0].status).toBe("accepted");
  });

  it("holds a pending suggestion whose box a restore changed", () => {
    const { doc, box } = demo();
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, box.id, { text: "Edited after the save" });
    const p = addProposal(doc, claude, "Tweak", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: getElementVersion(doc, box.id),
      changes: { text: "Claude's tweak" },
    });

    restoreVersion(doc, id, "Jordan");
    expect(staleReason(doc, p.op)).toMatch(/changed the box/);
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(false);
    expect(getElement(doc, box.id)?.text).toBe(box.text);
  });

  it("keeps pending suggestions on boxes a restore didn't change", () => {
    const { doc, box } = demo();
    const id = saveVersion(doc, "Start", "Jordan");
    const other = readDeck(doc).slides[1].elements[0];
    const p = addProposal(doc, claude, "Tweak", {
      kind: "updateElement",
      elementId: other.id,
      baseVersion: elementVersion(other),
      changes: { text: "Claude's tweak" },
    });
    updateElement(doc, box.id, { text: "Edited after the save" });

    restoreVersion(doc, id, "Jordan");
    expect(staleReason(doc, p.op)).toBeNull();
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(getElement(doc, other.id)?.text).toBe("Claude's tweak");
  });

  it(`keeps only the latest ${AUTO_VERSIONS_KEPT} automatic versions and every named one`, () => {
    const { doc } = demo();
    saveVersion(doc, "Named", "Jordan");
    for (let i = 0; i < AUTO_VERSIONS_KEPT + 5; i++)
      saveVersion(doc, `Auto ${i}`, "Jordan", { auto: true });

    const versions = listVersions(doc);
    expect(versions.filter((v) => v.auto)).toHaveLength(AUTO_VERSIONS_KEPT);
    expect(versions.some((v) => v.name === "Named")).toBe(true);
    expect(versions.some((v) => v.name === "Auto 0")).toBe(false);
    expect(
      versions.some((v) => v.name === `Auto ${AUTO_VERSIONS_KEPT + 4}`),
    ).toBe(true);
  });

  it("deletes a version, and does nothing for one that doesn't exist", () => {
    const { doc } = demo();
    const id = saveVersion(doc, "Start", "Jordan");
    const deck = JSON.stringify(readDeck(doc));

    expect(restoreVersion(doc, "nope", "Jordan")).toBe(false);
    expect(JSON.stringify(readDeck(doc))).toBe(deck);
    deleteVersion(doc, id);
    expect(listVersions(doc)).toHaveLength(0);
    expect(restoreVersion(doc, id, "Jordan")).toBe(false);
  });

  it("restores the same deck for everyone editing it", () => {
    const { doc: a, box, table } = demo();
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    a.on("update", (u: Uint8Array) => Y.applyUpdate(b, u));
    b.on("update", (u: Uint8Array) => Y.applyUpdate(a, u));

    const saved = JSON.stringify(readDeck(a));
    const id = saveVersion(b, "Start", "Sam");
    editEverything(a, box.id, table.id);
    restoreVersion(b, id, "Sam");

    expect(JSON.stringify(readDeck(a))).toBe(saved);
    expect(JSON.stringify(readDeck(b))).toBe(saved);
    expect(listVersions(a)).toEqual(listVersions(b));
  });

  // A known limit (README): a restore replaces every slide, so an edit made
  // while the restore is on its way lands on a slide that no longer exists.
  // If restores ever keep such edits, this test should flip.
  it("loses an edit made at the same time as a restore, as documented", () => {
    const { doc: jordan, box } = demo();
    const id = saveVersion(jordan, "Start", "Jordan");
    const sam = new Y.Doc();
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));

    updateElement(sam, box.id, { text: "Sam's" });
    restoreVersion(jordan, id, "Jordan");
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));
    Y.applyUpdate(jordan, Y.encodeStateAsUpdate(sam));

    expect(getElement(jordan, box.id)?.text).toBe(box.text);
    expect(readDeck(sam)).toEqual(readDeck(jordan));
  });
});

function getElementVersion(doc: Y.Doc, id: string) {
  return elementVersion(getElement(doc, id)!);
}
