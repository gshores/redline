import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import { MAX_TEXT } from "../src/server/mcp";
import {
  addElement,
  addSlide,
  readDeck,
  type SlideElement,
  withDefaults,
} from "../src/shared/deck";
import { lintDeck } from "../src/shared/lint";
import {
  fontStack,
  layoutText,
  renderSlideSvg,
  TEXT_PADDING,
  textWidth,
} from "../src/shared/render";
import { parseXml, type XmlNode } from "../src/shared/xml";
import { callJson, connectAgent, memoryDecks, startMcpOnly } from "./helpers";

const VP = "VP of Technology, Aperture Partners";

const box = (fields: Partial<SlideElement>) =>
  withDefaults({ type: "text", ...fields });
const linesOf = (fields: Partial<SlideElement>) =>
  layoutText(box(fields)).lines.map((line) => line.text);

describe("measuring text", () => {
  it("fits a line on one line when the real font does", () => {
    // It's about 229 px at 14 px in Arial. Redline once guessed 0.55 em a
    // letter, wrapped it, and pushed a list out of its card.
    for (const fontSize of [12, 13, 14]) {
      expect(textWidth(VP, "Arial", fontSize)).toBeLessThan(249 - 16);
      expect(linesOf({ text: VP, fontSize, w: 249 })).toEqual([VP]);
    }
  });

  it("measures text as wide as the real fonts, to within a pixel", () => {
    // Sums of advance widths read from Microsoft's own font files, at 100 px.
    const known: [string, string, boolean, boolean, number][] = [
      [VP, "Arial", false, false, 1634.18],
      [VP, "Arial", true, false, 1750.34],
      [VP, "Helvetica", false, false, 1634.18],
      ["Quarterly revenue grew 14%", "Times New Roman", false, false, 1157.81],
      ["Quarterly revenue grew 14%", "Calibri", false, false, 1167.14],
      ["Next steps: hire two engineers", "Calibri", false, true, 1223.05],
      ["monospace", "Courier New", false, false, 540.09],
      ["Résumé – naïve café", "Cambria", false, false, 860.69],
    ];
    for (const [text, font, bold, italic, width] of known)
      expect(
        Math.abs(textWidth(text, font, 100, bold, italic) - width),
        `${font} ${text}`,
      ).toBeLessThan(1);
    // Names are matched without regard to case.
    expect(textWidth(VP, "arial", 14)).toBe(textWidth(VP, "Arial", 14));
  });

  it("measures bold wider, and italic as its own font", () => {
    for (const font of ["Arial", "Times New Roman", "Calibri", "Georgia"]) {
      expect(textWidth(VP, font, 20, true)).toBeGreaterThan(
        textWidth(VP, font, 20),
      );
    }
    expect(textWidth(VP, "Calibri", 20, false, true)).not.toBe(
      textWidth(VP, "Calibri", 20),
    );
    // A bold line that fits in regular can need two.
    const text = "Northeast region revenue";
    const w = Math.ceil(textWidth(text, "Arial", 24) + 2 * TEXT_PADDING + 2);
    expect(linesOf({ text, w })).toHaveLength(1);
    expect(linesOf({ text, w, bold: true })).toHaveLength(2);
  });

  it("measures fonts it doesn't know as Arial, which browsers fall back to", () => {
    expect(textWidth(VP, "Some Brand Font", 14)).toBe(
      textWidth(VP, "Arial", 14),
    );
    expect(fontStack("Some Brand Font")).toBe(
      "'Some Brand Font', Arial, 'Liberation Sans', sans-serif",
    );
    // Fonts with an open twin fall back to it.
    expect(fontStack("Calibri")).toBe("'Calibri', Carlito, sans-serif");
  });

  it("measures Chinese, Japanese and Korean as 1 em, and emoji once", () => {
    expect(textWidth("数据", "Arial", 20)).toBe(40);
    expect(textWidth("🙂", "Arial", 20)).toBe(20);
  });
});

describe("wrapping", () => {
  it("breaks at spaces and after hyphens, where Chrome does", () => {
    const at = (text: string, w: number) => linesOf({ text, w });
    const room = (text: string) =>
      Math.ceil(textWidth(text, "Arial", 24) + 2 * TEXT_PADDING);
    expect(at("Well-known", room("Well-known") - 1)).toEqual([
      "Well-",
      "known",
    ]);
    // A space is still the better place.
    expect(at("A well-known fact", room("A well-known fact") - 1)).toEqual([
      "A well-known",
      "fact",
    ]);
    expect(at("Growth 2020-21 up", room("Growth 2020-"))).toEqual([
      "Growth 2020-",
      "21 up",
    ]);
    // Not after a hyphen that starts a word, nor inside a run of them.
    expect(at("Down -5 now", room("Down -"))).toEqual(["Down", "-5 now"]);
    expect(at("Big---deal now", room("Big---"))).toEqual([
      "Big---",
      "deal",
      "now",
    ]);
    // A space left at the end of a line takes no room there.
    expect(at("One two", room("One"))).toEqual(["One", "two"]);
  });

  it("lays out a long run of spaces quickly, keeping it mid-line", () => {
    // Trimming it with a regex took seconds, and the server lays text out
    // for every proposal.
    const spaces = " ".repeat(60_000);
    const start = Date.now();
    expect(linesOf({ text: `a${spaces}b   `, w: 960, fontSize: 0.01 })).toEqual(
      [`a${spaces}b`],
    );
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("reads a size or spacing of 0 or less as the default", () => {
    // Lines 0 apart would pile up, and lint would never see them overflow.
    for (const bad of [0, -1])
      expect(box({ fontSize: bad, lineSpacing: bad })).toMatchObject({
        fontSize: 24,
        lineSpacing: 1,
      });
  });

  it("moves a word after leading spaces down whole", () => {
    const w = Math.ceil(textWidth("    hell", "Arial", 24)) + 2 * TEXT_PADDING;
    expect(linesOf({ text: "    hello", w })).toEqual(["", "hello"]);
  });

  it("fills a line with Chinese, Japanese or Korean, which has no spaces", () => {
    const text = "Hi 数据数据数据数据";
    const w =
      Math.ceil(textWidth("Hi 数据数据", "Arial", 24)) + 2 * TEXT_PADDING;
    expect(linesOf({ text, w })).toEqual(["Hi 数据数据", "数据数据"]);
    // "。" never starts a line.
    const end = Math.ceil(textWidth("数据数", "Arial", 24)) + 2 * TEXT_PADDING;
    expect(linesOf({ text: "数据数。", w: end })).toEqual(["数据", "数。"]);
  });

  it("keeps a no-break space or tab at a line's end in the line", () => {
    const w = Math.ceil(textWidth("ab ", "Arial", 24)) + 2 * TEXT_PADDING;
    expect(linesOf({ text: "ab  cd", w })).toEqual(["ab ", "cd"]);
  });

  it("breaks a word too wide for a line between its letters", () => {
    const lines = linesOf({ text: "a supercalifragilistic word", w: 120 });
    expect(lines[0]).toBe("a");
    expect(lines.join("")).toBe("asupercalifragilisticword");
    for (const line of layoutText(
      box({ text: "a supercalifragilistic word", w: 120 }),
    ).lines)
      expect(line.width).toBeLessThanOrEqual(120 - 2 * TEXT_PADDING);
  });

  it("never draws a line wider than its box, and says how wide it is", () => {
    const text =
      "  Quarterly revenue grew 14% to $2.4M, led by the  Northeast region — and the pilot ships by March 31, a state-of-the-art 🙂 launch. ";
    for (const font of ["Arial", "Times New Roman", "Calibri", "Verdana"])
      for (const bold of [false, true])
        for (const w of [60, 120, 200, 333])
          for (const line of layoutText(
            box({ text, w, font, bold, fontSize: 18 }),
          ).lines) {
            expect(line.width).toBeLessThanOrEqual(w - 2 * TEXT_PADDING);
            expect(line.width).toBeCloseTo(
              textWidth(line.text, font, 18, bold),
              6,
            );
          }
  });
});

// Each line of a box's text as drawn (bullets are in a <text> of their own).
function drawnLines(fields: Partial<SlideElement>): string[] {
  const doc = new Y.Doc();
  addElement(doc, addSlide(doc), { type: "text", ...fields });
  const svg = parseXml(renderSlideSvg(readDeck(doc).slides[0]));
  const texts: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    if (node.name === "text") texts.push(node);
    node.children.forEach(walk);
  };
  walk(svg);
  return texts.at(-1)!.children.map((span) => span.text);
}

describe("measure_text", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
  });
  afterAll(() => mcp.close());

  interface Measured {
    lines: { text: string; width: number; marker?: string }[];
    room: number;
    widest: number;
    lineHeight: number;
    boxHeight: number;
  }

  it("refuses more text than a slide could hold", async () => {
    const client = await connectAgent(mcp.url);
    const result = await client.callTool({
      name: "measure_text",
      arguments: { text: "a-".repeat(MAX_TEXT), w: 1 },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("breaks lines where the renderer, the editor and lint do", async () => {
    const client = await connectAgent(mcp.url);
    const cases: Partial<SlideElement>[] = [
      { text: VP, w: 249, fontSize: 14 },
      {
        text: "Hire two engineers\n\tShip the pilot by March 31 in the Northeast region",
        w: 300,
        list: "bullet",
        font: "Calibri",
        bold: true,
      },
      {
        text: "A centered list whose items are long enough to wrap",
        w: 260,
        list: "number",
        align: "center",
        font: "Georgia",
        italic: true,
        lineSpacing: 1.5,
      },
    ];
    for (const fields of cases) {
      const measured = await callJson<Measured>(client, "measure_text", {
        ...fields,
      });
      const layout = layoutText(box(fields));
      expect(measured.lines.map((l) => l.text)).toEqual(
        layout.lines.map((l) => l.text),
      );
      measured.lines.forEach((line, i) =>
        expect(line.width).toBeCloseTo(layout.lines[i].width, 1),
      );
      expect(measured.room).toBe(fields.w! - 2 * TEXT_PADDING);
      expect(measured.boxHeight).toBeCloseTo(
        layout.height + 2 * TEXT_PADDING,
        1,
      );
      // The SVG draws the same lines; a centered list puts its numbers in
      // the line.
      const drawn = drawnLines(fields);
      expect(drawn.map((t) => t.replace(/^\d+\. /, ""))).toEqual(
        layout.lines.map((l) => l.text),
      );

      // Lint flags the text exactly when the box is shorter than boxHeight.
      const lintFor = (h: number) => {
        const doc = new Y.Doc();
        addElement(doc, addSlide(doc), { type: "text", ...fields, h });
        return lintDeck(readDeck(doc)).filter(
          (issue) => issue.message === "Text doesn't fit in its box.",
        );
      };
      expect(lintFor(measured.boxHeight)).toEqual([]);
      expect(lintFor(measured.boxHeight - 2)).toHaveLength(1);
    }
    await client.close();
  });

  it("says how text is laid out, from the renderer's numbers", async () => {
    const client = await connectAgent(mcp.url);
    const { tools } = await client.listTools();
    const described = (name: string) =>
      tools.find((t) => t.name === name)!.description!;
    // Said once, since every tool's description is sent before any work.
    const layout = described("measure_text");
    expect(layout).toContain(`${TEXT_PADDING} px in from every`);
    expect(layout).toContain("fontSize × 1.2 × lineSpacing");
    expect(layout).toContain("each level indents 1.5 × fontSize");
    expect(layout).toContain("baseline is 0.9 × fontSize");
    for (const name of [
      "read_deck",
      "render_slide",
      "propose_update_box",
      "propose_add_box",
    ])
      expect(described(name)).toContain("measure_text");
    await client.close();
  });
});

describe("export", () => {
  it("keeps a line that fits in Redline whole in PowerPoint", async () => {
    const doc = new Y.Doc();
    addElement(doc, addSlide(doc), {
      type: "text",
      text: VP,
      w: 249,
      fontSize: 14,
    });
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(doc)));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1])).toEqual([
      VP,
    ]);
    expect(xml).not.toContain("<a:br/>");
    // PowerPoint's own wrapping is off, so it can't break the line earlier.
    expect(xml).toMatch(/<a:bodyPr[^>]* wrap="none"/);
  });
});
