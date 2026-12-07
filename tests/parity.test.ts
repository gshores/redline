import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  duplicateSlide,
  moveSlide,
  readDeck,
  setNotes,
} from "../src/shared/deck";
import { indentParagraphs, MAX_LEVEL } from "../src/shared/indent";
import { lintDeck } from "../src/shared/lint";
import {
  LINE_HEIGHT,
  layoutText,
  LIST_INDENT,
  renderSlideSvg,
} from "../src/shared/render";
import {
  listVersions,
  restoreVersion,
  saveVersion,
  versionsMap,
} from "../src/shared/versions";
import { parseXml, type XmlNode } from "../src/shared/xml";

function deckWith(...boxes: Parameters<typeof addElement>[2][]) {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  for (const box of boxes) addElement(doc, slideId, box);
  return { doc, slideId, deck: readDeck(doc) };
}

const render = (box: Parameters<typeof addElement>[2]) =>
  renderSlideSvg(deckWith(box).deck.slides[0]);

// Every element of an SVG with this name, depth first.
function find(svg: string, name: string): XmlNode[] {
  const walk = (node: XmlNode): XmlNode[] => [
    ...(node.name === name ? [node] : []),
    ...node.children.flatMap(walk),
  ];
  return walk(parseXml(svg));
}

// Each line of text drawn, with the decoration of the <text> it's in.
const tspans = (svg: string) =>
  find(svg, "text").flatMap((text) =>
    text.children.map((span) => ({
      x: Number(span.attrs.x),
      y: Number(span.attrs.y),
      text: span.text,
      decoration: text.attrs["text-decoration"],
    })),
  );

const points = (polygon: XmlNode) =>
  polygon.attrs.points.split(" ").map((p) => p.split(",").map(Number));

// A 400x300 box at (100, 50) with 20 px text.
const BOX = { x: 100, y: 50, w: 400, h: 300, fontSize: 20 };
const STEP = BOX.fontSize * LIST_INDENT;

describe("lists", () => {
  it("hangs bullets to the left of each level's text", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "bullet",
      text: "One\n\tTwo\nThree",
    });
    const spans = tspans(svg);
    const marks = spans.filter((s) => ["•", "–"].includes(s.text));
    const lines = spans.filter((s) => !marks.includes(s));
    expect(marks.map((m) => m.text)).toEqual(["•", "–", "•"]);
    expect(lines.map((l) => l.text)).toEqual(["One", "Two", "Three"]);
    // Each bullet hangs one step left of its line, on the same baseline.
    lines.forEach((line, i) => {
      expect(line.x - marks[i].x).toBe(STEP);
      expect(line.y).toBe(marks[i].y);
    });
    // A level indents one more step.
    expect(lines.map((l) => l.x - lines[0].x)).toEqual([0, STEP, 0]);
    const lineHeight = BOX.fontSize * LINE_HEIGHT;
    expect(lines.map((l) => l.y - lines[0].y)).toEqual([
      0,
      lineHeight,
      2 * lineHeight,
    ]);
  });

  it("numbers each level on its own and skips empty paragraphs", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "number",
      text: "One\n\tSub\n\tSub\n\nTwo\n\tSub",
    });
    const markers = tspans(svg)
      .map((s) => s.text)
      .filter((t) => /\.$/.test(t));
    expect(markers).toEqual(["1.", "a.", "b.", "2.", "a."]);
  });

  it("puts the bullet in the line when the text isn't left aligned", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "bullet",
      align: "center",
      text: "Hello",
    });
    expect(svg).toContain(">• Hello</tspan>");
  });

  it("wraps list text in the space right of the bullet", () => {
    const words = "word ".repeat(40).trim();
    const lines = (list: "none" | "bullet") =>
      layoutText(
        deckWith({ type: "text", ...BOX, list, text: `\t\t${words}` }).deck
          .slides[0].elements[0],
      ).lines.length;
    expect(lines("bullet")).toBeGreaterThan(lines("none"));
  });

  it("moves the paragraphs under the cursor a level in or out", () => {
    expect(indentParagraphs("a\nb\nc", 2, 3, 1)).toEqual({
      text: "a\n\tb\nc",
      start: 3,
      end: 4,
    });
    // A selection over two paragraphs moves both.
    expect(indentParagraphs("a\nb\nc", 0, 2, 1).text).toBe("\ta\n\tb\nc");
    expect(indentParagraphs("\t\ta\nb", 3, 3, -1)).toEqual({
      text: "\ta\nb",
      start: 2,
      end: 2,
    });
    expect(indentParagraphs("a", 0, 0, -1).text).toBe("a");
    const deepest = "\t".repeat(MAX_LEVEL) + "a";
    expect(indentParagraphs(deepest, 0, 0, 1).text).toBe(deepest);
  });
});

describe("text and shape looks", () => {
  it("underlines and strikes text, but not its bullets", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "bullet",
      underline: true,
      strike: true,
      text: "Hi",
    });
    expect(tspans(svg).map((s) => [s.text, s.decoration])).toEqual([
      ["•", undefined],
      ["Hi", "underline line-through"],
    ]);
  });

  it("spaces lines by the line spacing", () => {
    const svg = render({
      type: "text",
      ...BOX,
      lineSpacing: 2,
      text: "One\nTwo",
    });
    const [one, two] = tspans(svg);
    expect(two.x).toBe(one.x);
    expect(two.y - one.y).toBe(BOX.fontSize * LINE_HEIGHT * 2);
  });

  it("turns, mirrors and fades shapes", () => {
    const svg = render({
      type: "triangle",
      ...BOX,
      rotation: 30,
      flipV: true,
      opacity: 0.5,
    });
    expect(svg).toContain('transform="rotate(30 300 200)"');
    // Flipped top to bottom, the point is in the middle of the bottom edge
    // and the base along the top.
    const [tip, ...base] = points(find(svg, "polygon")[0]);
    expect(tip).toEqual([BOX.x + BOX.w / 2, BOX.y + BOX.h]);
    expect(base.map(([, y]) => y)).toEqual([BOX.y, BOX.y]);
    expect(svg).toContain('fill-opacity="0.5"');
  });

  it("draws every shape in the gallery, each its own way, inside its box", () => {
    const outlines = (
      [
        "triangle",
        "diamond",
        "hexagon",
        "blockArrow",
        "chevron",
        "star",
      ] as const
    ).map((type) => {
      const [polygon] = find(render({ type, ...BOX }), "polygon");
      for (const [x, y] of points(polygon)) {
        expect(x).toBeGreaterThanOrEqual(BOX.x);
        expect(x).toBeLessThanOrEqual(BOX.x + BOX.w);
        expect(y).toBeGreaterThanOrEqual(BOX.y);
        expect(y).toBeLessThanOrEqual(BOX.y + BOX.h);
      }
      return polygon.attrs.points;
    });
    expect(new Set(outlines).size).toBe(outlines.length);
  });

  it("draws lines and arrows from end to end, and no text on them", () => {
    const line = render({
      type: "line",
      x: 100,
      y: 50,
      w: 200,
      h: 100,
      flipH: true,
      text: "ignored",
    });
    // Flipped side to side, it runs from top right to bottom left.
    expect(find(line, "line")[0].attrs).toMatchObject({
      x1: "300",
      y1: "50",
      x2: "100",
      y2: "150",
    });
    expect(line).not.toContain("ignored");

    const arrow = render({ type: "arrow", x: 100, y: 50, w: 200, h: 0 });
    const shaft = find(arrow, "line")[0].attrs;
    const [tip, ...base] = points(find(arrow, "polygon")[0]);
    expect(tip).toEqual([300, 50]);
    expect([shaft.x1, shaft.y1].map(Number)).toEqual([100, 50]);
    // The shaft stops where the head starts, and the head is centered on it.
    for (const [x] of base) expect(x).toBe(Number(shaft.x2));
    expect(base[0][1] + base[1][1]).toBe(2 * Number(shaft.y2));
    expect(Number(shaft.x2)).toBeLessThan(300);

    const { deck } = deckWith({ type: "arrow", x: 10, y: 10, w: 200, h: 0 });
    expect(lintDeck(deck)).toEqual([]);
  });
});

describe("speaker notes", () => {
  it("keeps a slide's notes through copies, moves and versions", () => {
    const doc = new Y.Doc();
    const first = addSlide(doc);
    addSlide(doc);
    setNotes(doc, first, "Open with the numbers");
    const copy = duplicateSlide(doc, first)!;
    moveSlide(doc, first, 2);
    const notes = () =>
      Object.fromEntries(readDeck(doc).slides.map((s) => [s.id, s.notes]));
    expect(notes()[first]).toBe("Open with the numbers");
    expect(notes()[copy]).toBe("Open with the numbers");

    const saved = saveVersion(doc, "Notes", "Jordan");
    setNotes(doc, first, "");
    restoreVersion(doc, saved, "Jordan");
    expect(notes()[first]).toBe("Open with the numbers");
  });
});

describe("saved versions", () => {
  it("uses a version that has every field as it is, without a copy", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, { type: "star" });
    // As versions were saved before they were packed.
    const old = {
      id: "old",
      name: "Then",
      savedBy: "Jordan",
      createdAt: 1,
      auto: false,
      deck: readDeck(doc),
    };
    versionsMap(doc).set("old", old);
    expect(listVersions(doc)[0]).toBe(old);
  });

  it("unpacks each version once", () => {
    const doc = new Y.Doc();
    addElement(doc, addSlide(doc), { type: "star" });
    saveVersion(doc, "Now", "Jordan");
    const [first] = listVersions(doc);
    saveVersion(doc, "Later", "Jordan");
    expect(listVersions(doc)[1]).toBe(first);
  });
});

describe("export of lists, shapes and notes", () => {
  async function slideXml(deckOf: ReturnType<typeof deckWith>) {
    const zip = await JSZip.loadAsync(await exportPptx(deckOf.deck));
    return {
      zip,
      xml: await zip.file("ppt/slides/slide1.xml")!.async("string"),
    };
  }

  it("writes PowerPoint's own bullets and numbers, a level each", async () => {
    const { xml } = await slideXml(
      deckWith(
        { type: "text", ...BOX, list: "bullet", text: "One\n\tTwo" },
        { type: "text", ...BOX, list: "number", text: "One\n\tTwo" },
      ),
    );
    expect(xml).toContain('<a:buChar char="&#x2022;"/>');
    expect(xml).toContain('<a:buChar char="&#x2013;"/>');
    expect(xml).toContain('<a:buAutoNum type="arabicPeriod"');
    expect(xml).toContain('<a:buAutoNum type="alphaLcPeriod"');
    expect(xml).toMatch(/<a:pPr[^>]* lvl="1"/);
  });

  it("keeps a wrapped paragraph whole, under one bullet", async () => {
    const words = "word ".repeat(40).trim();
    const { xml } = await slideXml(
      deckWith({ type: "text", ...BOX, list: "bullet", text: words }),
    );
    const paragraphs = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map(
      (m) => m[1],
    );
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]).toContain("<a:br/>");
    // PowerPoint allows one set of paragraph properties per paragraph.
    expect(paragraphs[0].match(/<a:pPr/g)).toHaveLength(1);
  });

  it("writes underline, strikethrough, spacing, rotation, flips and transparency", async () => {
    const { xml } = await slideXml(
      deckWith({
        type: "triangle",
        ...BOX,
        text: "Hi",
        fill: "#00ff00",
        underline: true,
        strike: true,
        lineSpacing: 1.5,
        rotation: 30,
        flipH: true,
        opacity: 0.5,
      }),
    );
    expect(xml).toContain('prst="triangle"');
    expect(xml).toMatch(/<a:rPr[^>]* strike="sngStrike"/);
    expect(xml).toMatch(/<a:rPr[^>]* u="sng"/);
    expect(xml).toContain('<a:spcPct val="150000"/>');
    expect(xml).toContain('rot="1800000"');
    expect(xml).toContain('flipH="1"');
    expect(xml).toContain('<a:alpha val="50000"/>');
  });

  it("writes lines with their arrowheads, and speaker notes", async () => {
    const deckOf = deckWith({ type: "arrow", x: 96, y: 96, w: 192, h: 0 });
    setNotes(deckOf.doc, deckOf.slideId, "Point at the chart");
    deckOf.deck = readDeck(deckOf.doc);
    const { zip, xml } = await slideXml(deckOf);
    expect(xml).toContain('prst="line"');
    expect(xml).toContain('<a:tailEnd type="triangle"/>');
    const notes = Object.keys(zip.files).find((f) =>
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f),
    )!;
    expect(await zip.file(notes)!.async("string")).toContain(
      "Point at the chart",
    );
  });
});
