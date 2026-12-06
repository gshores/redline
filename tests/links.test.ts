import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addTable,
  findNumber,
  formatNumber,
  getElement,
  linkNumber,
  readDeck,
  refreshNumber,
  setCell,
  unlinkNumber,
  updateElement,
} from "../src/shared/deck";
import { lintDeck } from "../src/shared/lint";
import { seedDemoDeck } from "../src/shared/seed";

function deckWithBox(text: string) {
  const doc = new Y.Doc();
  const tableId = addTable(doc, "Sales", [
    ["Metric", "Q1"],
    ["Revenue", "4600000"],
    ["Margin", "62"],
  ]);
  const slideId = addSlide(doc);
  const boxId = addElement(doc, slideId, { type: "text", text }) ?? "";
  return { doc, tableId, boxId };
}

describe("formatNumber", () => {
  it("formats cells the way slides show them", () => {
    expect(formatNumber("4600000", "millions")).toBe("$4.6M");
    expect(formatNumber("4600000", "currency")).toBe("$4,600,000");
    expect(formatNumber("1240", "number")).toBe("1,240");
    expect(formatNumber("62", "percent")).toBe("62%");
    expect(formatNumber(" 12.5 ", "plain")).toBe("12.5");
    expect(formatNumber("n/a", "number")).toBe("n/a");
  });
});

describe("findNumber", () => {
  it("only matches whole numbers", () => {
    expect(findNumber("62% margin", "62%")).toBe(0);
    expect(findNumber("62% margin", "2%")).toBe(-1);
    expect(findNumber("11,240 users", "1,240")).toBe(-1);
    expect(findNumber("$4.65M", "$4.6M")).toBe(-1);
    expect(findNumber("up 4.6.", "4.6")).toBe(3);
    expect(findNumber("1,240, then", "1,240")).toBe(0);
  });
});

describe("linking numbers", () => {
  it("adds the cell's value to the box and links it", () => {
    const { doc, tableId, boxId } = deckWithBox("Revenue was");
    linkNumber(doc, boxId, { tableId, row: 1, col: 1, format: "millions" });
    const el = getElement(doc, boxId)!;
    expect(el.text).toBe("Revenue was $4.6M");
    expect(el.links).toEqual([
      { tableId, row: 1, col: 1, format: "millions", shown: "$4.6M" },
    ]);
  });

  it("doesn't add the value twice if the text already shows it", () => {
    const { doc, tableId, boxId } = deckWithBox("62% margin");
    linkNumber(doc, boxId, { tableId, row: 2, col: 1, format: "percent" });
    expect(getElement(doc, boxId)!.text).toBe("62% margin");
  });

  it("refreshes a drifted number in place and can unlink", () => {
    const { doc, tableId, boxId } = deckWithBox("$4.6M in revenue");
    linkNumber(doc, boxId, { tableId, row: 1, col: 1, format: "millions" });
    setCell(doc, tableId, 1, 1, "4800000");
    refreshNumber(doc, boxId, 0);
    expect(getElement(doc, boxId)!.text).toBe("$4.8M in revenue");
    expect(getElement(doc, boxId)!.links[0].shown).toBe("$4.8M");
    unlinkNumber(doc, boxId, 0);
    expect(getElement(doc, boxId)!.links).toEqual([]);
  });
});

describe("lintDeck", () => {
  it("passes the demo deck", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    expect(lintDeck(readDeck(doc))).toEqual([]);
  });

  it("flags every slide that uses a changed cell", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    setCell(doc, deck.tables[0].id, 1, 2, "4800000");
    const issues = lintDeck(readDeck(doc));
    expect(issues.map((i) => i.slideNumber)).toEqual([2, 3]);
    expect(issues[0].message).toContain('"$4.6M" is out of date');
    expect(issues[0].expected).toBe("$4.8M");
  });

  it("flags a linked number someone edited on the slide", () => {
    const { doc, tableId, boxId } = deckWithBox("");
    linkNumber(doc, boxId, { tableId, row: 2, col: 1, format: "percent" });
    updateElement(doc, boxId, { text: "65%" });
    const [issue] = lintDeck(readDeck(doc));
    expect(issue.message).toMatch(/was edited; it should be 62%/);
  });

  it("flags a number whose cell no longer exists", () => {
    const { doc, tableId, boxId } = deckWithBox("");
    linkNumber(doc, boxId, { tableId, row: 1, col: 1, format: "millions" });
    updateElement(doc, boxId, {
      links: [{ ...getElement(doc, boxId)!.links[0], row: 9 }],
    });
    expect(lintDeck(readDeck(doc))[0].message).toMatch(/no longer exists/);
  });

  it("flags boxes off the slide and text that doesn't fit", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, { type: "rect", x: 900, w: 200 });
    addElement(doc, slideId, {
      type: "text",
      h: 30,
      text: "a lot of words that will need more than one line here",
    });
    expect(lintDeck(readDeck(doc)).map((i) => i.message)).toEqual([
      "Box goes past the edge of the slide.",
      "Text doesn't fit in its box.",
    ]);
  });

  it("checks the edge against a turned box as it's drawn", () => {
    const offSlide = (box: Parameters<typeof addElement>[2]) => {
      const doc = new Y.Doc();
      addElement(doc, addSlide(doc), { y: 100, ...box });
      return lintDeck(readDeck(doc)).some((i) => i.message.includes("edge"));
    };
    const square = { type: "rect", x: 860, w: 90, h: 90 } as const;
    expect(offSlide(square)).toBe(false);
    // Its corner reaches 905 + 45 * √2 ≈ 968.6.
    expect(offSlide({ ...square, rotation: 45 })).toBe(true);
    // A quarter turn of a square takes the same room, even to the last px.
    expect(offSlide({ ...square, x: 870, rotation: 90 })).toBe(false);
    expect(offSlide({ ...square, x: 870, rotation: 180 })).toBe(false);

    // Too wide lying down, but fits standing up.
    const bar = { type: "rect", x: 800, w: 200, h: 20 } as const;
    expect(offSlide(bar)).toBe(true);
    expect(offSlide({ ...bar, rotation: 90 })).toBe(false);

    // Lines are flat: a turned line takes its length the other way.
    const line = { type: "line", x: 800, w: 200, h: 0 } as const;
    expect(offSlide(line)).toBe(true);
    expect(offSlide({ ...line, rotation: 90 })).toBe(false);
    expect(offSlide({ type: "line", x: 950, w: 0, h: 100, rotation: 90 })).toBe(
      true,
    );
  });
});
