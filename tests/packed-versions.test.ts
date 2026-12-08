import pako from "pako";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { defaultStep, EFFECT_TYPES } from "../src/shared/animations";
import { blameMap } from "../src/shared/blame";
import { diffDecks } from "../src/shared/compare";
import {
  addElement,
  addSlide,
  addTable,
  type Deck,
  deleteSlide,
  elementVersion,
  hasAllFields,
  readDeck,
  setAnimations,
  setCell,
  setNotes,
  setTransition,
  slidesArray,
  slideWithDefaults,
  updateElement,
} from "../src/shared/deck";
import { linkNumber } from "../src/shared/links";
import {
  acceptProposal,
  addProposal,
  listProposals,
} from "../src/shared/proposals";
import { defaultTransition, TRANSITION_TYPES } from "../src/shared/transitions";
import {
  deleteVersion,
  listVersionFields,
  listVersions,
  MAX_VERSION_BYTES,
  readVersion,
  restoreSlide,
  restoreVersion,
  saveVersion,
  type Version,
  versionDifferences,
  versionsMap,
} from "../src/shared/versions";
import { type Rng, rng } from "./random";

// Saved versions used to hold their deck as nested objects. They now hold it
// packed, and must read exactly as before. listVersionsBefore is the old
// reader, verbatim, as the reference.

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTable(table: unknown): boolean {
  return (
    isObject(table) &&
    typeof table.id === "string" &&
    typeof table.name === "string" &&
    isFiniteNumber(table.rows) &&
    isFiniteNumber(table.cols) &&
    Array.isArray(table.cells) &&
    table.cells.every(
      (row) =>
        Array.isArray(row) && row.every((cell) => typeof cell === "string"),
    )
  );
}

function isVersion(value: unknown): value is Version {
  if (!isObject(value) || !isObject(value.deck)) return false;
  const { slides, tables } = value.deck;
  return (
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.savedBy === "string" &&
    isFiniteNumber(value.createdAt) &&
    typeof value.auto === "boolean" &&
    Array.isArray(slides) &&
    slides.every(isObject) &&
    Array.isArray(tables) &&
    tables.every(isTable)
  );
}

const filledIn = new WeakMap<Version, Version | null>();

function withDefaults(version: Version): Version | null {
  if (!isObject(version)) return null;
  let found = filledIn.get(version);
  if (found === undefined) {
    found = !isVersion(version)
      ? null
      : version.deck.slides.every(hasAllFields)
        ? version
        : {
            ...version,
            deck: {
              ...version.deck,
              slides: version.deck.slides.map(slideWithDefaults),
            },
          };
    filledIn.set(version, found);
  }
  return found;
}

function listVersionsBefore(doc: Y.Doc): Version[] {
  return [...doc.getMap<Version>("versions").values()]
    .map(withDefaults)
    .filter((v) => v !== null)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

// Ids and times pinned, so the same steps on two decks give the same ids.
function pin(seed: number) {
  const r = rng(seed ^ 0x5bd1e995);
  let clock = 1_700_000_000_000;
  crypto.randomUUID = () =>
    `${r.int(2 ** 30).toString(16)}${r.int(2 ** 30).toString(16)}` as `${string}-${string}-${string}-${string}-${string}`;
  Date.now = () => clock++;
}
const { randomUUID } = crypto;
const { now } = Date;
afterEach(() => {
  crypto.randomUUID = randomUUID;
  Date.now = now;
});

const TEXTS = [
  "Revenue grew 12% to $4.2M",
  'Ünïcødé — 数字 😀 "quoted" and back\\slash',
  "a\n\tb\n\t\tc",
  "",
  "<b>not markup</b> & </svg>",
];

function randomStep(r: Rng, doc: Y.Doc) {
  const deck = readDeck(doc);
  const slide = deck.slides.length ? r.pick(deck.slides) : null;
  const box = slide?.elements.length ? r.pick(slide.elements) : null;
  const versions = listVersions(doc);
  const roll = r.next();
  if (!slide || roll < 0.06) addSlide(doc, { index: r.int(4) });
  else if (roll < 0.08 && deck.slides.length > 2) deleteSlide(doc, slide.id);
  else if (!box || roll < 0.2)
    addElement(doc, slide.id, {
      type: r.pick(["text", "rect", "ellipse", "star", "arrow", "image"]),
      x: r.int(900) - 50,
      y: r.int(500),
      w: 1 + r.int(400) + r.pick([0, 0.5, 0.25]),
      text: r.pick(TEXTS),
      ...(r.chance(0.2) ? { name: `Box ${r.int(5)}` } : {}),
    });
  else if (roll < 0.3)
    updateElement(
      doc,
      box.id,
      r.pick([
        { text: r.pick(TEXTS) },
        { rotation: r.int(360), flipV: r.chance(0.5), opacity: 0.35 },
        { fontSize: 10 + r.int(40), lineSpacing: r.pick([1, 1.15, 2]) },
        { list: r.pick(["none", "bullet", "number"] as const) },
      ]),
    );
  else if (roll < 0.34) setNotes(doc, slide.id, r.pick(TEXTS));
  else if (roll < 0.38)
    setTransition(doc, slide.id, defaultTransition(r.pick(TRANSITION_TYPES)));
  else if (roll < 0.42)
    setAnimations(
      doc,
      slide.id,
      slide.elements
        .slice(0, 3)
        .map((el, i) => defaultStep(`s${i}`, el.id, r.pick(EFFECT_TYPES))),
    );
  else if (roll < 0.46 && deck.tables.length < 3)
    addTable(doc, `Table ${r.int(9)}`, [
      ["Year", "Sales"],
      ["2024", String(r.int(1e6))],
    ]);
  else if (roll < 0.5 && deck.tables.length > 0) {
    const table = r.pick(deck.tables);
    if (box.type === "text" && r.chance(0.5)) {
      updateElement(doc, box.id, { text: `Sales were ${table.cells[1][1]}` });
      linkNumber(doc, box.id, {
        tableId: table.id,
        row: 1,
        col: 1,
        format: r.pick(["plain", "number", "currency"] as const),
      });
    } else setCell(doc, table.id, 1, 1, String(r.int(1e6)));
  } else if (roll < 0.7) {
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Edit", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: r.pick([{ text: r.pick(TEXTS) }, { y: r.int(400) }]),
    });
    acceptProposal(doc, p.id, "Jordan");
  } else if (roll < 0.8)
    saveVersion(doc, r.pick(TEXTS), "Jordan", { auto: r.chance(0.5) });
  else if (roll < 0.86 && versions.length > 0)
    restoreVersion(doc, r.pick(versions).id, "Sam");
  else if (roll < 0.92 && versions.length > 0) {
    const version = r.pick(versions);
    const slides = version.deck.slides;
    if (slides.length > 0)
      restoreSlide(doc, version.id, r.pick(slides).id, "Sam");
  } else if (versions.length > 0) deleteVersion(doc, r.pick(versions).id);
}

const state = (doc: Y.Doc) =>
  JSON.stringify({
    deck: readDeck(doc),
    proposals: listProposals(doc),
    versions: listVersions(doc),
    blame: [...blameMap(doc).entries()].sort(([a], [b]) => a.localeCompare(b)),
  });

describe("packed saved versions", () => {
  it("read, list, compare and restore exactly as unpacked ones did", () => {
    for (let seed = 1; seed <= 12; seed++) {
      // The same steps on two decks: one keeps the new packed versions, the
      // other has each turned into what saveVersion used to store, the deck
      // as it was just before the step.
      const run = (unpack: boolean) => {
        pin(seed);
        const r = rng(seed);
        const doc = new Y.Doc();
        const states: string[] = [];
        for (let step = 0; step < 90; step++) {
          const before = readDeck(doc);
          const had = new Set(versionsMap(doc).keys());
          randomStep(r, doc);
          for (const [id, saved] of versionsMap(doc).entries()) {
            if (had.has(id)) continue;
            const { packed, ...fields } = saved as { packed: Uint8Array };
            expect(packed).toBeInstanceOf(Uint8Array);
            const version = { ...fields, deck: before } as Version;
            // What was packed is what was saved.
            expect(listVersions(doc).find((v) => v.id === id)).toEqual(
              withDefaults(version),
            );
            if (unpack) versionsMap(doc).set(id, version);
          }
          if (unpack)
            expect(listVersions(doc)).toEqual(listVersionsBefore(doc));
          states.push(state(doc));
        }
        return { doc, states };
      };
      const packed = run(false);
      const unpacked = run(true);
      expect(packed.states).toEqual(unpacked.states);

      const a = listVersions(packed.doc);
      const b = listVersionsBefore(unpacked.doc);
      expect(a.length).toBeGreaterThan(5);
      expect(a).toEqual(b);
      const current = readDeck(packed.doc);
      a.forEach((v, i) => {
        expect(versionDifferences(v.deck, current)).toEqual(
          versionDifferences(b[i].deck, current),
        );
        expect(diffDecks(v.deck, current)).toEqual(
          diffDecks(b[i].deck, current),
        );
      });
    }
  });

  it("keeps the newest 20 automatic versions across both kinds", () => {
    const doc = new Y.Doc();
    addSlide(doc);
    for (let i = 0; i < 5; i++)
      versionsMap(doc).set(`old${i}`, {
        id: `old${i}`,
        name: "Old",
        savedBy: "Jordan",
        createdAt: i + 1,
        auto: true,
        deck: readDeck(doc),
      });
    for (let i = 0; i < 18; i++)
      saveVersion(doc, `New ${i}`, "Jordan", { auto: true });
    expect(listVersions(doc).map((v) => v.id)).toHaveLength(20);
    expect(versionsMap(doc).has("old2")).toBe(false);
    expect(versionsMap(doc).has("old3")).toBe(true);
  });

  it("keeps a deck JSON can't hold the way it always did", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, { type: "text" });
    // Only a hand-made client could put a bigint in a link.
    const [el] = (
      slidesArray(doc).get(0).get("elements") as Y.Array<Y.Map<unknown>>
    ).toArray();
    el.set("links", [
      { tableId: "t", row: 1, col: 1, format: "plain", extra: 1n },
    ]);
    const id = saveVersion(doc, "v", "Jordan");
    expect(versionsMap(doc).get(id)).toHaveProperty("deck");
    expect(listVersions(doc)[0].deck).toEqual(readDeck(doc));
  });

  it("keeps a deck too deep to unpack the way it always did", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, { type: "text" });
    let extra: unknown = 1;
    for (let i = 0; i < 120; i++) extra = { extra };
    // Only a hand-made client could nest a link this deep.
    const [el] = (
      slidesArray(doc).get(0).get("elements") as Y.Array<Y.Map<unknown>>
    ).toArray();
    el.set("links", [{ tableId: "t", row: 1, col: 1, format: "plain", extra }]);
    const id = saveVersion(doc, "v", "Jordan");
    expect(versionsMap(doc).get(id)).toHaveProperty("deck");
    expect(listVersions(doc).map((v) => v.id)).toEqual([id]);
    expect(restoreVersion(doc, id, "Jordan")).toBe(true);
  });

  it("skips a packed version that isn't one, instead of breaking", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const box = addElement(doc, slideId, { type: "text", text: "Hi" })!;
    const good = saveVersion(doc, "Good", "Jordan");
    const fields = { name: "x", savedBy: "y", createdAt: 5, auto: true };
    const packJson = (json: string) =>
      pako.deflate(new TextEncoder().encode(json));
    const bad: Record<string, unknown> = {
      garbage: new Uint8Array([1, 2, 3, 4]),
      empty: new Uint8Array(),
      truncated: packJson(JSON.stringify(readDeck(doc))).slice(0, 20),
      notJson: packJson("{nope"),
      notDeck: packJson('{"slides":"no","tables":[]}'),
      badTable: packJson('{"slides":[],"tables":[{"id":1}]}'),
      deep: packJson(
        `{"slides":[{"x":${"[".repeat(100_000)}${"]".repeat(100_000)}}],"tables":[]}`,
      ),
      // A deck, but one that inflates past the limit from a few KB.
      bomb: packJson(
        `{"slides":[],"tables":[]}${" ".repeat(MAX_VERSION_BYTES)}`,
      ),
    };
    for (const [id, packed] of Object.entries(bad))
      versionsMap(doc).set(id, { id, ...fields, packed });
    versionsMap(doc).set("noFields", { id: "noFields", packed: bad.notJson });
    versionsMap(doc).set("notBytes", { id: "notBytes", ...fields, packed: 7 });

    expect(listVersions(doc).map((v) => v.id)).toEqual([good]);
    for (const id of [...Object.keys(bad), "noFields", "notBytes"]) {
      expect(restoreVersion(doc, id, "Jordan")).toBe(false);
      expect(restoreSlide(doc, id, slideId, "Jordan")).toBe(false);
    }
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Edit", {
      kind: "updateElement",
      elementId: box,
      baseVersion: elementVersion(readDeck(doc).slides[0].elements[0]),
      changes: { text: "Bye" },
    });
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(restoreVersion(doc, good, "Jordan")).toBe(true);
    expect(readDeck(doc).slides[0].elements[0].text).toBe("Hi");
  });

  it("lists versions without unpacking them, and unpacks one as it's read", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const box = addElement(doc, slideId, { type: "text", text: "Hi" })!;
    saveVersion(doc, "First", "Jordan");
    updateElement(doc, box, { text: "Bye" });
    saveVersion(doc, "Second", "Sam", { auto: true });
    versionsMap(doc).set("bad", {
      id: "bad",
      name: "Bad",
      savedBy: "x",
      createdAt: 1,
      auto: true,
      packed: new Uint8Array([1, 2, 3]),
    });
    // A fresh copy, so nothing is unpacked yet.
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
    const inflate = vi.spyOn(pako, "Inflate");
    try {
      const fields = listVersionFields(copy);
      expect(fields.map((v) => [v.name, v.savedBy, v.auto])).toEqual([
        ["Second", "Sam", true],
        ["First", "Jordan", false],
        ["Bad", "x", true],
      ]);
      expect(inflate).not.toHaveBeenCalled();

      const second = readVersion(copy, fields[0].id);
      expect(inflate).toHaveBeenCalledTimes(1);
      expect(second).toEqual(listVersions(doc)[0]);
      expect(second!.deck.slides[0].elements[0].text).toBe("Bye");
      expect(readVersion(copy, "bad")).toBeNull();
      expect(readVersion(copy, "missing")).toBeNull();
      expect(listVersions(copy)).toEqual(listVersions(doc));
    } finally {
      inflate.mockRestore();
    }
  });

  it("packs a deck into far less than it takes as objects", () => {
    const doc = new Y.Doc();
    for (let s = 0; s < 20; s++) {
      const slideId = addSlide(doc);
      for (let b = 0; b < 10; b++)
        addElement(doc, slideId, { type: "text", text: `Point ${s}.${b}` });
    }
    const deck: Deck = readDeck(doc);
    const before = Y.encodeStateAsUpdate(doc).length;
    saveVersion(doc, "v", "Jordan");
    const grew = Y.encodeStateAsUpdate(doc).length - before;
    expect(grew).toBeLessThan(JSON.stringify(deck).length / 5);
  });
});
