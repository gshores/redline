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
import { renderSlideSvg } from "../src/shared/render";
import {
  listVersions,
  restoreVersion,
  saveVersion,
  versionsMap,
} from "../src/shared/versions";

function deckWith(...boxes: Parameters<typeof addElement>[2][]) {
  const doc = new Y.Doc();
  const slideId = addSlide(doc);
  for (const box of boxes) addElement(doc, slideId, box);
  return { doc, slideId, deck: readDeck(doc) };
}

const render = (box: Parameters<typeof addElement>[2]) =>
  renderSlideSvg(deckWith(box).deck.slides[0]);

// A 400x300 box at (100, 50) with 20 px text: text starts 8 px in, and a list
// level is 30 px.
const BOX = { x: 100, y: 50, w: 400, h: 300, fontSize: 20 };

describe("lists", () => {
  it("hangs bullets to the left of each level's text", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "bullet",
      text: "One\n\tTwo\nThree",
    });
    // Baselines are 24 px apart, the first at 50 + 8 + 18.
    expect(svg).toContain(
      '<tspan x="108" y="76">•</tspan><tspan x="138" y="100">–</tspan><tspan x="108" y="124">•</tspan>',
    );
    expect(svg).toContain(
      '<tspan x="138" y="76">One</tspan><tspan x="168" y="100">Two</tspan><tspan x="138" y="124">Three</tspan>',
    );
  });

  it("numbers each level on its own and skips empty paragraphs", () => {
    const svg = render({
      type: "text",
      ...BOX,
      list: "number",
      text: "One\n\tSub\n\tSub\n\nTwo\n\tSub",
    });
    const markers = [...svg.matchAll(/<tspan x="(?:108|138)"[^>]*>([^<]+)</g)]
      .map((m) => m[1])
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
      render({ type: "text", ...BOX, list, text: `\t\t${words}` }).split(
        "<tspan",
      ).length;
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
    expect(svg).toMatch(/<text [^>]*>(<tspan[^>]*>•<\/tspan>)<\/text>/);
    expect(svg).toContain('text-decoration="underline line-through"');
  });

  it("spaces lines by the line spacing", () => {
    const svg = render({
      type: "text",
      ...BOX,
      lineSpacing: 2,
      text: "One\nTwo",
    });
    expect(svg).toContain('y="76">One</tspan><tspan x="108" y="124">Two');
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
    // Flipped top to bottom, the point is at the bottom.
    expect(svg).toContain('points="300,350 500,50 100,50"');
    expect(svg).toContain('fill-opacity="0.5"');
  });

  it("draws every shape in the gallery", () => {
    for (const type of [
      "diamond",
      "hexagon",
      "blockArrow",
      "chevron",
      "star",
    ] as const)
      expect(render({ type, ...BOX })).toContain("<polygon");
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
    expect(line).toContain('<line x1="300" y1="50" x2="100" y2="150"');
    expect(line).not.toContain("ignored");

    const arrow = render({ type: "arrow", x: 100, y: 50, w: 200, h: 0 });
    // The line stops where the 12 px head starts.
    expect(arrow).toContain('<line x1="100" y1="50" x2="288" y2="50"');
    expect(arrow).toContain('<polygon points="300,50 288,56 288,44"');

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
    const id = saveVersion(doc, "Now", "Jordan");
    expect(listVersions(doc)[0]).toBe(versionsMap(doc).get(id));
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
