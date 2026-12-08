import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  type Deck,
  readDeck,
  setNotes,
  type SlideElement,
} from "../src/shared/deck";
import { layoutText } from "../src/shared/render";
import { seedDemoDeck } from "../src/shared/seed";
import { children, parseXml, type XmlNode } from "../src/shared/xml";
import { rng } from "./random";

const EMU_PER_PX = 9525;

async function unzip(deck: Deck) {
  const zip = await JSZip.loadAsync(await exportPptx(deck));
  const slides: string[] = [];
  for (let i = 1; zip.file(`ppt/slides/slide${i}.xml`); i++)
    slides.push(await zip.file(`ppt/slides/slide${i}.xml`)!.async("string"));
  return { zip, slides };
}

// The shapes in a slide's XML, in order, with what we check against.
function shapes(xml: string) {
  return [...xml.matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)].map(([, sp]) => ({
    off: /<a:off x="(\d+)" y="(\d+)"\/>/.exec(sp)!.slice(1).map(Number),
    ext: /<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(sp)!.slice(1).map(Number),
    geometry: /<a:prstGeom prst="(\w+)"/.exec(sp)?.[1],
    fill: /<a:solidFill><a:srgbClr val="(\w+)"/.exec(
      /<p:spPr>([\s\S]*?)<\/p:spPr>/.exec(sp)?.[1] ?? "",
    )?.[1],
    textColor: /<a:rPr[^>]*><a:solidFill><a:srgbClr val="(\w+)"/.exec(sp)?.[1],
    size: /<a:rPr[^>]* sz="(\d+)"/.exec(sp)?.[1],
    lines: [...sp.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) =>
      m[1]
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&"),
    ),
  }));
}

function expectMatches(xml: string, elements: SlideElement[]) {
  const found = shapes(xml);
  expect(found).toHaveLength(elements.length);
  elements.forEach((el, i) => {
    const shape = found[i];
    expect(shape.off).toEqual([
      Math.round(el.x * EMU_PER_PX),
      Math.round(el.y * EMU_PER_PX),
    ]);
    expect(shape.ext).toEqual([
      Math.round(el.w * EMU_PER_PX),
      Math.round(el.h * EMU_PER_PX),
    ]);
    expect(shape.geometry).toBe(el.type === "ellipse" ? "ellipse" : "rect");
    expect(shape.fill).toBe(
      el.fill === "none" ? undefined : el.fill.slice(1).toUpperCase(),
    );
    if (el.text.trim()) {
      expect(shape.textColor).toBe(el.color.slice(1).toUpperCase());
      expect(Number(shape.size)).toBe(Math.round(el.fontSize * 75));
    }
    // Same line breaks as the editor's renderer.
    expect(shape.lines.filter((l) => l !== "")).toEqual(
      layoutText(el)
        .lines.map((l) => l.text)
        .filter((l) => l !== ""),
    );
  });
}

describe(".pptx export", () => {
  it("writes a 16:9 deck with one PowerPoint slide per slide", async () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    const { zip, slides } = await unzip(deck);
    expect(slides).toHaveLength(deck.slides.length);
    const presentation = await zip
      .file("ppt/presentation.xml")!
      .async("string");
    expect(presentation).toContain('<p:sldSz cx="9144000" cy="5143500"');
    deck.slides.forEach((slide, i) => expectMatches(slides[i], slide.elements));
  });

  it("keeps position, size, color and text for random decks", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(seed);
      const doc = new Y.Doc();
      for (let s = 0; s < 1 + r.int(4); s++) {
        const slideId = addSlide(doc);
        for (let e = 0; e < r.int(6); e++) {
          const type = r.pick(["text", "rect", "ellipse"] as const);
          const hexColor = () =>
            `#${r.int(0xffffff).toString(16).padStart(6, "0")}`;
          addElement(doc, slideId, {
            type,
            x: r.int(800),
            y: r.int(450),
            w: 40 + r.int(400),
            h: 30 + r.int(200),
            fill: type === "text" && r.chance(0.5) ? "none" : hexColor(),
            color: hexColor(),
            fontSize: 12 + r.int(40),
            text: r.pick([
              "",
              'Revenue <up> & "steady"',
              "A longer line of text that should wrap onto more than one line in a narrow box",
              "Two\nparagraphs",
            ]),
          });
        }
      }
      const deck = readDeck(doc);
      const { slides } = await unzip(deck);
      expect(slides).toHaveLength(deck.slides.length);
      deck.slides.forEach((slide, i) =>
        expectMatches(slides[i], slide.elements),
      );
    }
  });

  it("writes slides that read back as XML, with the text as written", async () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    addElement(doc, readDeck(doc).slides[0].id, {
      type: "text",
      text: 'Revenue <up> & "steady"',
    });
    const deck = readDeck(doc);
    const { slides } = await unzip(deck);
    deck.slides.forEach((slide, i) => {
      expect(slides[i]).not.toMatch(NOT_XML);
      const root = parseXml(slides[i]);
      expect(root.children.map((c) => c.name)).toEqual(["p:sld"]);
      expect(runs(root).filter(Boolean)).toEqual(
        slide.elements
          .flatMap((el) => layoutText(el).lines.map((l) => l.text))
          .filter(Boolean),
      );
    });
  });

  it("leaves out characters XML forbids, like U+0001 and U+000B", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, { type: "text", text: "a\u0001b\u000bc" });
    setNotes(doc, slideId, "say\u0002 this");
    const { zip, slides } = await unzip(readDeck(doc));
    expect(slides[0]).not.toMatch(NOT_XML);
    expect(runs(parseXml(slides[0])).filter(Boolean)).toEqual(["abc"]);
    const notes = await zip
      .file("ppt/notesSlides/notesSlide1.xml")!
      .async("string");
    expect(notes).not.toMatch(NOT_XML);
    expect(notes).toContain("say this");
  });

  it("writes font names as text, never as markup", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const fonts = ["AT&T Sans", 'Evil"/><a:hlinkClick r:id=""/><a:latin x="'];
    for (const font of fonts)
      addElement(doc, slideId, { type: "text", text: "Hi", font });
    const { slides } = await unzip(readDeck(doc));
    expect(slides[0]).not.toContain("<a:hlinkClick");
    const typefaces: string[] = [];
    const visit = (node: XmlNode) => {
      if (node.name === "a:latin") typefaces.push(node.attrs.typeface);
      node.children.forEach(visit);
    };
    visit(parseXml(slides[0]));
    expect(typefaces).toEqual(fonts);
  });

  it("keeps sizes PowerPoint can read, whatever numbers a box holds", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, {
      type: "rect",
      text: "Big",
      x: -1e308,
      y: 1e308,
      w: 1e308,
      h: 1e308,
      fontSize: 1e308,
      strokeWidth: 1e308,
      stroke: "#000000",
      rotation: 1e308,
    });
    addElement(doc, slideId, { type: "text", text: "Tiny", fontSize: 5e-324 });
    const { slides } = await unzip(readDeck(doc));
    expect(slides[0]).not.toMatch(/Infinity|NaN|e\+/);
    const sizes = [...slides[0].matchAll(/ sz="(\d+)"/g)].map((m) =>
      Number(m[1]),
    );
    // PowerPoint's font sizes run from 1 pt to 4000 pt, in hundredths.
    expect(sizes.length).toBeGreaterThan(0);
    for (const size of sizes) {
      expect(size).toBeGreaterThanOrEqual(100);
      expect(size).toBeLessThanOrEqual(400_000);
    }
  });
});

// Characters XML 1.0 doesn't allow anywhere, even escaped.
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

function runs(node: XmlNode): string[] {
  return [
    ...children(node, "a:t").map((t) => t.text),
    ...node.children.flatMap(runs),
  ];
}
