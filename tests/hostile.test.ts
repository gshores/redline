import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  defaultElement,
  ELEMENT_KEYS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  readDeck,
  slidesArray,
  tablesMap,
} from "../src/shared/deck";
import type { ProposalOp } from "../src/shared/proposals";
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

  it("can't put markup in a saved version", () => {
    const { doc } = demo();
    const id = saveVersion(doc, "v1", "Jordan");
    const saved = versionsMap(doc).get(id)!;
    const slide = saved.deck.slides[0];
    versionsMap(doc).set(id, {
      ...saved,
      deck: {
        ...saved.deck,
        slides: [
          {
            ...slide,
            elements: [{ ...slide.elements[0], fontSize: ATTACK as never }],
          },
        ],
      },
    });
    const version = listVersions(doc).find((v) => v.id === id)!;
    expect(injected(renderSlideSvg(version.deck.slides[0]))).toBe(false);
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
