import pako from "pako";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  defaultElement,
  ELEMENT_KEYS,
  elementVersion,
  getElement,
  moveElement,
  moveSlide,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  readDeck,
  setCell,
  slidesArray,
  tablesMap,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  getProposal,
  listProposals,
  reviseProposal,
  type ProposalOp,
  proposalsMap,
} from "../src/shared/proposals";
import { blameMap, blameOf } from "../src/shared/blame";
import { getRequest, listRequests, requestsMap } from "../src/shared/requests";
import { renderSlideSvg } from "../src/shared/render";
import { seedDemoDeck } from "../src/shared/seed";
import { listVersions, saveVersion, versionsMap } from "../src/shared/versions";
import { previewSlide } from "../src/shared/preview";

// Anyone in the editor can write anything into the shared document, not just
// what the editor writes. None of it may put script in the slides everyone
// sees, or stop the deck from showing.
const ATTACK = '1"/><image href="x" onerror="alert(1)"/><g a="';

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const elements = slidesArray(doc).get(0).get("elements") as Y.Array<
    Y.Map<unknown>
  >;
  return { doc, elements, box: elements.get(0) };
}

// A deck as saveVersion stores it.
const packDeck = (deck: unknown) =>
  pako.deflate(new TextEncoder().encode(JSON.stringify(deck)));

// Text may say "onerror" (escaped); only a real attribute is a problem.
const injected = (svg: string) => /onerror="|<image href="x"/.test(svg);

function firstSlideSvg(doc: Y.Doc) {
  return renderSlideSvg(readDeck(doc).slides[0]);
}

describe("a hand-made client", () => {
  it("can't put markup in a slide through any field", () => {
    for (const key of ELEMENT_KEYS) {
      const { doc, box } = demo();
      box.set(key, ATTACK);
      const svg = firstSlideSvg(doc);
      expect(injected(svg), key).toBe(false);
    }
  });

  it("can't put markup in through the slide's own fields", () => {
    const { doc } = demo();
    slidesArray(doc).get(0).set("background", ATTACK);
    slidesArray(doc).get(0).set("id", ATTACK);
    expect(injected(firstSlideSvg(doc))).toBe(false);
  });

  it("gets the default for a value the field can't hold", () => {
    const { doc, box } = demo();
    const type = box.get("type") as "text";
    box.set("fontSize", "24");
    box.set("rotation", Infinity);
    box.set("x", NaN);
    box.set("bold", "yes");
    box.set("text", { not: "text" });
    box.set("align", "justify");
    const read = readDeck(doc).slides[0].elements[0];
    const defaults = defaultElement(type);
    expect(read.fontSize).toBe(defaults.fontSize);
    expect(read.rotation).toBe(defaults.rotation);
    expect(read.x).toBe(defaults.x);
    expect(read.bold).toBe(defaults.bold);
    expect(read.text).toBe(defaults.text);
    expect(read.align).toBe(defaults.align);
  });

  it("can't make up a kind of box", () => {
    const { doc, box } = demo();
    box.set("type", "script");
    expect(readDeck(doc).slides[0].elements[0].type).toBe("rect");
  });

  it("can't slip bad number links past the linter", () => {
    const { doc, box } = demo();
    const good = {
      tableId: "t",
      row: 1,
      col: 1,
      format: "plain",
      shown: "5",
    };
    box.set("links", [good, { ...good, format: "<b>" }, null, "x"]);
    expect(readDeck(doc).slides[0].elements[0].links).toEqual([good]);
    box.set("links", "not a list");
    expect(readDeck(doc).slides[0].elements[0].links).toEqual([]);
  });

  it("can't stop the deck from showing with things that aren't slides or boxes", () => {
    const { doc, elements } = demo();
    const before = readDeck(doc);
    elements.push(["not a box" as unknown as Y.Map<unknown>]);
    slidesArray(doc).push([42 as unknown as Y.Map<unknown>]);
    const odd = new Y.Map<unknown>();
    slidesArray(doc).push([odd]);
    odd.set("elements", "not a list");
    const after = readDeck(doc);
    expect(after.slides.slice(0, -1)).toEqual(before.slides);
    expect(after.slides.at(-1)).toEqual({
      id: "",
      background: "#ffffff",
      notes: "",
      transition: { type: "none", option: "", duration: 0 },
      animations: [],
      elements: [],
    });
  });

  it("can't make a source table so big it hangs the editor", () => {
    const { doc } = demo();
    const table = new Y.Map<unknown>();
    tablesMap(doc).set("huge", table);
    table.set("id", "huge");
    table.set("name", 7);
    table.set("rows", 1e12);
    table.set("cols", 1e12);
    table.set("cells", "not a map");
    const read = readDeck(doc).tables.find((t) => t.id === "huge")!;
    expect(read.rows).toBe(MAX_TABLE_ROWS);
    expect(read.cols).toBe(MAX_TABLE_COLS);
    expect(read.name).toBe("");
    expect(read.cells[0][0]).toBe("");
  });

  it("can't put markup in a saved version, packed or as it used to be", () => {
    for (const packed of [true, false]) {
      const { doc } = demo();
      const id = saveVersion(doc, "v1", "Jordan");
      const { deck, ...fields } = listVersions(doc)[0];
      const slide = deck.slides[0];
      const attack = {
        ...deck,
        slides: [
          {
            ...slide,
            elements: [{ ...slide.elements[0], fontSize: ATTACK as never }],
          },
        ],
      };
      versionsMap(doc).set(
        id,
        packed
          ? { ...fields, packed: packDeck(attack) }
          : { ...fields, deck: attack },
      );
      const version = listVersions(doc).find((v) => v.id === id)!;
      expect(injected(renderSlideSvg(version.deck.slides[0]))).toBe(false);
    }
  });

  it("can't put markup in a suggestion's preview", () => {
    const { doc } = demo();
    const slide = readDeck(doc).slides[0];
    const edit = {
      kind: "updateElement",
      elementId: slide.elements[0].id,
      changes: { rotation: ATTACK },
    } as unknown as ProposalOp;
    const add = {
      kind: "addElement",
      slideId: slide.id,
      element: { type: "rect", strokeWidth: ATTACK },
    } as unknown as ProposalOp;
    for (const op of [edit, add])
      expect(injected(renderSlideSvg(previewSlide(slide, op)!))).toBe(false);
  });
});

// Reading skips bad data; editing must too, or one bad value written by any
// client would stop every edit and accept in the deck.
describe("editing a deck with bad data in it", () => {
  it("keeps editing and accepting on other slides", () => {
    const { doc } = demo();
    const [first, second] = readDeck(doc).slides;
    const box = second.elements[0];
    const broken = slidesArray(doc).get(0);
    broken.set("elements", "not a list");
    slidesArray(doc).push([42 as unknown as Y.Map<unknown>]);
    expect(updateElement(doc, box.id, { x: 11 })).toBe(true);
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Move", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(getElement(doc, box.id)!),
      changes: { x: 22 },
    });
    expect(acceptProposal(doc, p.id, "Sam").ok).toBe(true);
    expect(readDeck(doc).slides[1].elements[0].x).toBe(22);
    // A new box on the broken slide starts it a fresh list.
    const added = addElement(doc, first.id, { type: "rect" });
    expect(readDeck(doc).slides[0].elements.map((e) => e.id)).toEqual([added]);
  });

  it("shows a box's history around blame that isn't any", () => {
    const { doc, box } = demo();
    const id = box.get("id") as string;
    const sam = { by: "Sam", color: "#000000", at: 1 };
    const blame = blameMap(doc);
    blame.set(id, "x" as never);
    blame.set(`${id}:text`, 7 as never);
    blame.set(`history:${id}`, [
      { ...sam, keys: ["text"] },
      { ...sam, at: "bad", keys: ["text"] },
      { ...sam, agent: null, keys: ["x"] },
      { ...sam, keys: [3] },
    ] as never);
    const found = blameOf(doc, id, ["text", "x"]);
    expect(found.made).toBeUndefined();
    expect(found.last).toEqual({ text: undefined, x: undefined });
    expect(found.history).toEqual([{ ...sam, keys: ["text"] }]);
  });

  it("keeps editing a box among things that aren't boxes", () => {
    const { doc, elements } = demo();
    elements.insert(0, ["not a box" as unknown as Y.Map<unknown>]);
    const box = readDeck(doc).slides[0].elements[0];
    expect(updateElement(doc, box.id, { x: 5 })).toBe(true);
    expect(readDeck(doc).slides[0].elements[0].x).toBe(5);
  });

  it("keeps recording edits when a box's history isn't a list", () => {
    const { doc } = demo();
    const box = readDeck(doc).slides[0].elements[0];
    const sam = { by: "Sam", color: "#000000", at: 1 };
    blameMap(doc).set(`history:${box.id}`, 7 as never);
    expect(updateElement(doc, box.id, { x: 5 }, sam)).toBe(true);
    blameMap(doc).set(`history:${box.id}`, [3, null] as never);
    expect(updateElement(doc, box.id, { y: 6 }, { ...sam, at: 2 })).toBe(true);
    expect(readDeck(doc).slides[0].elements[0].y).toBe(6);
  });

  it("skips a table cell write on a table that isn't one", () => {
    const { doc } = demo();
    tablesMap(doc).set("bad", 5 as never);
    const odd = new Y.Map<unknown>();
    tablesMap(doc).set("odd", odd);
    odd.set("cells", "not a map");
    expect(() => setCell(doc, "bad", 0, 0, "1")).not.toThrow();
    expect(() => setCell(doc, "odd", 0, 0, "1")).not.toThrow();
  });

  it("lists proposals and requests around entries that aren't any", () => {
    const { doc } = demo();
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Hi", {
      kind: "setBackground",
      slideId: readDeck(doc).slides[0].id,
      color: "#000000",
    });
    proposalsMap(doc).set("x", null as never);
    proposalsMap(doc).set("y", { id: 5 } as never);
    // Shaped almost right: each would break the agent tools that read it.
    const half = { id: "h", createdAt: 1, status: "pending" };
    proposalsMap(doc).set("h", half as never);
    proposalsMap(doc).set("n", { ...p, id: "n", agent: null } as never);
    proposalsMap(doc).set("o", { ...p, id: "o", op: null } as never);
    proposalsMap(doc).set("s", {
      ...p,
      id: "s",
      op: { kind: "changeSet", ops: "x" },
    } as never);
    requestsMap(doc).set("z", "junk" as never);
    requestsMap(doc).set("w", {
      id: "w",
      createdAt: 1,
      status: "open",
    } as never);
    expect(listProposals(doc).map((q) => q.id)).toEqual([p.id]);
    expect(listRequests(doc)).toEqual([]);
    expect(getProposal(doc, "n")).toBeUndefined();
    expect(getRequest(doc, "w")).toBeUndefined();
    const claude = { name: "Claude", color: "#f97316" };
    const op = { kind: "setBackground" as const, slideId: "x", color: "#fff" };
    expect(reviseProposal(doc, claude, p.id, "Again", op).ok).toBe(true);
    expect(reviseProposal(doc, claude, "n", "Again", op).ok).toBe(false);
  });

  it("moves boxes and slides to where people see them among junk", () => {
    const { doc, elements } = demo();
    elements.insert(0, ["junk" as unknown as Y.Map<unknown>]);
    const boxes = readDeck(doc).slides[0].elements;
    expect(moveElement(doc, boxes[0].id, boxes.length - 1)).toBe(true);
    expect(readDeck(doc).slides[0].elements.at(-1)?.id).toBe(boxes[0].id);
    slidesArray(doc).insert(0, [42 as unknown as Y.Map<unknown>]);
    const slides = readDeck(doc).slides;
    expect(moveSlide(doc, slides[0].id, slides.length - 1)).toBe(true);
    expect(readDeck(doc).slides.at(-1)?.id).toBe(slides[0].id);
    expect(moveSlide(doc, slides[0].id, 0)).toBe(true);
    expect(readDeck(doc).slides[0].id).toBe(slides[0].id);
  });
});
