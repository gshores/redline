import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addSlide,
  deleteSlide,
  elementVersion,
  getElement,
  readDeck,
  setCell,
  slidesArray,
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
  restoreSlide,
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

  it("shows each slide once when two people restore at the same time", () => {
    const { doc: jordan } = demo();
    const saved = readDeck(jordan);
    const id = saveVersion(jordan, "Start", "Jordan");
    const sam = new Y.Doc();
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));

    restoreVersion(jordan, id, "Jordan");
    restoreVersion(sam, id, "Sam");
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));
    Y.applyUpdate(jordan, Y.encodeStateAsUpdate(sam));

    expect(readDeck(jordan)).toEqual(saved);
    expect(readDeck(sam)).toEqual(saved);
  });

  it("skips a version that isn't shaped like one, instead of breaking", () => {
    const { doc, box } = demo();
    const id = saveVersion(doc, "Start", "Jordan");
    // Anyone with the deck open can write this into the shared map.
    const versions = doc.getMap("versions");
    versions.set("bad", { id: "bad", name: "x", createdAt: 1 });
    versions.set("worse", null);
    versions.set("late", { ...versions.get(id)!, createdAt: "soon" });

    expect(listVersions(doc).map((v) => v.id)).toEqual([id]);
    const p = addProposal(doc, claude, "Edit", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(getElement(doc, box.id)!),
      changes: { text: "Claude's" },
    });
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(restoreVersion(doc, "bad", "Jordan")).toBe(false);
    expect(restoreSlide(doc, "bad", "x", "Jordan")).toBe(false);
    expect(restoreVersion(doc, id, "Jordan")).toBe(true);
    expect(getElement(doc, box.id)?.text).toBe(box.text);
  });
});

function getElementVersion(doc: Y.Doc, id: string) {
  return elementVersion(getElement(doc, id)!);
}

describe("restoreSlide", () => {
  it("puts back one slide and leaves the rest of the deck alone", () => {
    const { doc, box, table } = demo();
    const [first, second] = readDeck(doc).slides;
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, box.id, { text: "Changed", x: 300 });
    updateElement(doc, second.elements[0].id, { text: "Also changed" });
    setCell(doc, table.id, 1, 1, "999");
    addSlide(doc, { index: 0 });

    expect(restoreSlide(doc, id, first.id, "Sam")).toBe(true);
    const deck = readDeck(doc);
    // It stays where it is now, one down from where it was saved.
    expect(deck.slides[1]).toEqual(first);
    expect(deck.slides.length).toBe(4);
    expect(deck.slides[2].elements[0].text).toBe("Also changed");
    expect(deck.tables[0].cells[1][1]).toBe("999");
    expect(listVersions(doc)[0].name).toBe(
      'Before restoring slide 2 from "Start"',
    );
    expect(listVersions(doc)[0].deck.slides[1].elements[0].text).toBe(
      "Changed",
    );
  });

  it("replaces the right slide when the list holds an entry that isn't one", () => {
    const { doc } = demo();
    const [first, second] = readDeck(doc).slides;
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, second.elements[0].id, { text: "Changed" });
    // Any client can write one of these into the list.
    slidesArray(doc).insert(0, ["junk" as never]);
    expect(restoreSlide(doc, id, second.id, "Sam")).toBe(true);
    const slides = readDeck(doc).slides;
    expect(slides[0]).toEqual(first);
    expect(slides[1]).toEqual(second);
  });

  it("is one transaction, live for everyone", () => {
    const { doc, box } = demo();
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const slideId = readDeck(doc).slides[0].id;
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, box.id, { text: "Changed" });
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    let updates = 0;
    doc.on("update", (update: Uint8Array) => {
      updates++;
      Y.applyUpdate(other, update);
    });
    restoreSlide(doc, id, slideId, "Sam");
    expect(updates).toBe(1);
    expect(readDeck(other)).toEqual(readDeck(doc));
    expect(getElement(other, box.id)!.text).toBe(box.text);
  });

  it("brings back a deleted slide where it was", () => {
    const { doc } = demo();
    const slides = readDeck(doc).slides;
    const id = saveVersion(doc, "Start", "Jordan");
    deleteSlide(doc, slides[1].id);
    restoreSlide(doc, id, slides[1].id, "Sam");
    expect(readDeck(doc).slides.map((s) => s.id)).toEqual(
      slides.map((s) => s.id),
    );
  });

  it("can be undone by restoring the version saved before it", () => {
    const { doc, box } = demo();
    const slideId = readDeck(doc).slides[0].id;
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, box.id, { text: "Changed" });
    restoreSlide(doc, id, slideId, "Sam");
    restoreSlide(doc, listVersions(doc)[0].id, slideId, "Sam");
    expect(getElement(doc, box.id)!.text).toBe("Changed");
  });

  it("holds a pending suggestion for a box it changed", () => {
    const { doc, box } = demo();
    const slideId = readDeck(doc).slides[0].id;
    const id = saveVersion(doc, "Start", "Jordan");
    updateElement(doc, box.id, { text: "Changed" });
    const proposal = addProposal(doc, claude, "Retitle", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(getElement(doc, box.id)!),
      changes: { text: "Agent title" },
    });
    restoreSlide(doc, id, slideId, "Sam");
    expect(staleReason(doc, proposal.op)).not.toBeNull();
  });

  it("shows the slide once when two people restore it at the same time", () => {
    const { doc: jordan } = demo();
    const slideId = readDeck(jordan).slides[0].id;
    const id = saveVersion(jordan, "Start", "Jordan");
    updateElement(jordan, readDeck(jordan).slides[0].elements[0].id, {
      text: "Changed",
    });
    const sam = new Y.Doc();
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));

    restoreSlide(jordan, id, slideId, "Jordan");
    restoreSlide(sam, id, slideId, "Sam");
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));
    Y.applyUpdate(jordan, Y.encodeStateAsUpdate(sam));

    const saved = listVersions(jordan).find((v) => v.id === id)!.deck;
    expect(readDeck(jordan).slides).toEqual(saved.slides);
    expect(readDeck(sam)).toEqual(readDeck(jordan));

    // Restoring it again leaves one copy in the document, not just on screen.
    restoreSlide(sam, id, slideId, "Sam");
    expect(
      sam
        .getArray<Y.Map<unknown>>("slides")
        .toArray()
        .filter((s) => s.get("id") === slideId),
    ).toHaveLength(1);
  });

  it("does nothing for a version or slide that isn't there", () => {
    const { doc } = demo();
    const slideId = readDeck(doc).slides[0].id;
    const id = saveVersion(doc, "Start", "Jordan");
    expect(restoreSlide(doc, "nope", slideId, "Sam")).toBe(false);
    expect(restoreSlide(doc, id, "nope", "Sam")).toBe(false);
    expect(listVersions(doc)).toHaveLength(1);
  });
});
