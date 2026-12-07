import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import { createImages, imageKind } from "../src/server/images";
import {
  addElement,
  addSlide,
  addSlides,
  defaultElement,
  duplicateSlide,
  elementVersion,
  getElement,
  moveElement,
  moveSlide,
  readDeck,
  setBackground,
  slidesArray,
  updateElement,
  withDefaults,
} from "../src/shared/deck";
import { lintDeck } from "../src/shared/lint";
import { acceptProposal, addProposal } from "../src/shared/proposals";
import { renderSlideSvg } from "../src/shared/render";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";
import {
  listVersions,
  restoreVersion,
  saveVersion,
  versionsMap,
} from "../src/shared/versions";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  return doc;
}

describe("box styles and slide backgrounds", () => {
  it("reads boxes and slides made before the new fields with defaults", () => {
    const doc = new Y.Doc();
    doc.transact(() => {
      const slide = new Y.Map<unknown>();
      slide.set("id", "s1");
      const box = new Y.Map<unknown>();
      // A rectangle as an older Redline stored it.
      for (const [key, value] of Object.entries({
        id: "b1",
        type: "rect",
        x: 1,
        y: 2,
        w: 30,
        h: 40,
        text: "Old",
        fill: "#ff0000",
        color: "#ffffff",
        fontSize: 20,
        links: [],
      }))
        box.set(key, value);
      const elements = new Y.Array<Y.Map<unknown>>();
      elements.push([box]);
      slide.set("elements", elements);
      slidesArray(doc).push([slide]);
    });
    const slide = readDeck(doc).slides[0];
    expect(slide.background).toBe("#ffffff");
    expect(slide.elements[0]).toEqual({
      ...defaultElement("rect"),
      id: "b1",
      x: 1,
      y: 2,
      w: 30,
      h: 40,
      text: "Old",
      fill: "#ff0000",
      color: "#ffffff",
      fontSize: 20,
    });
    expect(slide.elements[0].align).toBe("center");
  });

  it("fills in versions saved before the new fields, and restores them", () => {
    const doc = demo();
    const old = readDeck(doc);
    doc.transact(() =>
      versionsMap(doc).set("v1", {
        id: "v1",
        name: "Old",
        savedBy: "Jordan",
        createdAt: 1,
        auto: false,
        deck: {
          ...old,
          // As older versions were saved: no background, no style fields.
          slides: old.slides.map((s) => ({
            id: s.id,
            elements: s.elements.map((el) => ({
              id: el.id,
              type: el.type,
              x: el.x,
              y: el.y,
              w: el.w,
              h: el.h,
              text: el.text,
              fill: el.fill,
              color: el.color,
              fontSize: el.fontSize,
              links: el.links,
            })),
          })) as never,
        },
      }),
    );
    const [version] = listVersions(doc);
    expect(version.deck.slides).toEqual(old.slides);
    // The same object each time, so its strings stay cached.
    expect(listVersions(doc)[0]).toBe(version);

    setBackground(doc, old.slides[0].id, "#000000");
    expect(restoreVersion(doc, "v1", "Jordan")).toBe(true);
    expect(readDeck(doc).slides).toEqual(old.slides);
  });

  it("keeps a slide's background through moves, copies and versions", () => {
    const doc = demo();
    const [first] = readDeck(doc).slides;
    setBackground(doc, first.id, "#fef3c7");
    const copy = duplicateSlide(doc, first.id)!;
    moveSlide(doc, first.id, 2);
    const backgrounds = () =>
      Object.fromEntries(readDeck(doc).slides.map((s) => [s.id, s.background]));
    expect(backgrounds()[first.id]).toBe("#fef3c7");
    expect(backgrounds()[copy]).toBe("#fef3c7");

    const saved = saveVersion(doc, "Yellow", "Jordan");
    setBackground(doc, first.id, "#ffffff");
    restoreVersion(doc, saved, "Jordan");
    expect(backgrounds()[first.id]).toBe("#fef3c7");
  });

  it("moves a box in front of or behind others and keeps its id", () => {
    const doc = demo();
    const slide = readDeck(doc).slides[1];
    const ids = () => readDeck(doc).slides[1].elements.map((el) => el.id);
    const [a, b, c, d] = ids();
    const p = addProposal(doc, { name: "Claude", color: "#f97316" }, "Edit", {
      kind: "updateElement",
      elementId: a,
      baseVersion: elementVersion(slide.elements[0]),
      changes: { bold: true },
    });

    expect(moveElement(doc, a, 99)).toBe(true);
    expect(ids()).toEqual([b, c, d, a]);
    expect(moveElement(doc, d, 0)).toBe(true);
    expect(ids()).toEqual([d, b, c, a]);
    expect(moveElement(doc, d, -1)).toBe(false);
    expect(moveElement(doc, "missing", 0)).toBe(false);
    expect(getElement(doc, a)).toEqual(slide.elements[0]);
    expect(acceptProposal(doc, p.id, "Jordan").ok).toBe(true);
    expect(getElement(doc, a)?.bold).toBe(true);
  });

  it("adds imported slides as one change that one undo takes back", () => {
    const doc = demo();
    const undo = createUndoManager(doc);
    const before = readDeck(doc).slides.map((s) => s.id);
    const ids = addSlides(
      doc,
      [
        { background: "#000000", elements: [] },
        {
          background: "#ffffff",
          elements: [withDefaults({ id: "t", type: "text", text: "Hi" })],
        },
      ],
      1,
    );
    const after = readDeck(doc).slides;
    expect(after.map((s) => s.id)).toEqual([
      before[0],
      ...ids,
      ...before.slice(1),
    ]);
    expect(after[1].background).toBe("#000000");
    expect(after[2].elements[0].text).toBe("Hi");
    undo.undo();
    expect(readDeck(doc).slides.map((s) => s.id)).toEqual(before);
  });
});

describe("rendering the new styles", () => {
  function render(
    fields: Parameters<typeof addElement>[2],
    background?: string,
  ) {
    const doc = new Y.Doc();
    const slideId = addSlide(doc, { background });
    addElement(doc, slideId, fields);
    return renderSlideSvg(readDeck(doc).slides[0]);
  }

  it("draws bold, italic, the font and the alignment", () => {
    const svg = render({
      type: "text",
      x: 100,
      y: 50,
      w: 300,
      h: 200,
      text: "Hi",
      bold: true,
      italic: true,
      font: "Georgia",
      align: "right",
      valign: "bottom",
      fontSize: 20,
    });
    expect(svg).toContain(
      `font-family="'Georgia', 'Times New Roman', 'Liberation Serif', serif"`,
    );
    expect(svg).toContain('font-weight="bold"');
    expect(svg).toContain('font-style="italic"');
    expect(svg).toContain('text-anchor="end"');
    // Right edge less padding; bottom edge less padding and one line.
    expect(svg).toContain(`<tspan x="392" y="${250 - 8 - 24 + 18}">Hi</tspan>`);
  });

  it("draws borders, rounded corners, backgrounds and pictures", () => {
    const rounded = render(
      { type: "rect", w: 100, h: 40, radius: 50, stroke: "#123456" },
      "#fef3c7",
    );
    expect(rounded).toContain('fill="#fef3c7"/>');
    // No rounder than half the shorter side.
    expect(rounded).toContain('rx="20"');
    expect(rounded).toContain('stroke="#123456" stroke-width="2"');

    const picture = render({
      type: "image",
      src: "/api/images/a.png",
      stroke: "#000000",
    });
    expect(picture).toContain('<image href="/api/images/a.png"');
    expect(picture).toMatch(/<image [^>]*\/><rect [^>]*fill="none" stroke=/);
  });

  it("keeps a font name from breaking out of its attribute", () => {
    const svg = render({ type: "text", font: `Evil"'><script>` });
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("'Evilscript', Arial");
  });

  it("wraps narrower fonts later than wider ones", () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    const text = "A line that is long enough to wrap in a narrow box";
    // Calibri fits it on one line of this box; Arial needs two.
    const wide = addElement(doc, slideId, { type: "text", w: 510, text })!;
    const narrow = addElement(doc, slideId, {
      type: "text",
      w: 510,
      text,
      font: "Calibri",
    })!;
    const lines = (id: string) =>
      renderSlideSvg({
        ...readDeck(doc).slides[0],
        elements: [getElement(doc, id)!],
      }).split("<tspan").length - 1;
    expect(lines(narrow)).toBeLessThan(lines(wide));
    // The linter wraps the same way, so it agrees with what's drawn.
    updateElement(doc, narrow, { h: 3 * 24 * 1.2 + 16 });
    expect(
      lintDeck(readDeck(doc)).filter((i) => i.elementId === narrow),
    ).toEqual([]);
  });
});

describe("export of the new styles", () => {
  it("writes bold, italic, font, alignment, borders, corners and backgrounds", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc, { background: "#0f172a" });
    addElement(doc, slideId, {
      type: "rect",
      x: 96,
      y: 96,
      w: 192,
      h: 96,
      text: "Hi",
      bold: true,
      italic: true,
      font: "Georgia",
      align: "right",
      valign: "bottom",
      stroke: "#ff0000",
      strokeWidth: 4,
      radius: 24,
    });
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(doc)));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(xml).toContain('<a:srgbClr val="0F172A"/>');
    expect(xml).toContain('prst="roundRect"');
    // 24 px of a 96 px short side is an adjust value of 25000.
    expect(xml).toContain('fmla="val 25000"');
    expect(xml).toMatch(
      /<a:ln w="38100"[^>]*><a:solidFill><a:srgbClr val="FF0000"/,
    );
    expect(xml).toMatch(/<a:rPr[^>]* b="1"/);
    expect(xml).toMatch(/<a:rPr[^>]* i="1"/);
    expect(xml).toContain('typeface="Georgia"');
    expect(xml).toContain('algn="r"');
    expect(xml).toContain('anchor="b"');
  });

  it("puts pictures in the file, with their border on top", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, {
      type: "image",
      src: "/api/images/x.png",
      stroke: "#000000",
    });
    addElement(doc, slideId, { type: "image", src: "/api/images/gone.png" });
    const read = (src: string) =>
      src.endsWith("x.png")
        ? `image/png;base64,${Buffer.from(PNG).toString("base64")}`
        : null;
    const zip = await JSZip.loadAsync(await exportPptx(readDeck(doc), read));
    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(xml.match(/<p:pic>/g)).toHaveLength(1);
    expect(xml.indexOf("<p:pic>")).toBeLessThan(xml.indexOf("<p:sp>"));
    const media = Object.keys(zip.files).filter(
      (f) => f.startsWith("ppt/media/") && !zip.files[f].dir,
    );
    expect(media).toHaveLength(1);
  });
});

describe("image storage", () => {
  const dir = mkdtempSync(join(tmpdir(), "redline-images-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("knows pictures by their first bytes and turns everything else away", () => {
    expect(imageKind(PNG)).toBe("png");
    expect(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(imageKind(new TextEncoder().encode("GIF89a"))).toBe("gif");
    expect(imageKind(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe(
      "webp",
    );
    expect(imageKind(new TextEncoder().encode("<svg onload=x>"))).toBeNull();
    expect(imageKind(new Uint8Array())).toBeNull();
  });

  it("stores a picture once under its hash and serves it back", async () => {
    const images = createImages(dir);
    const { default: express } = await import("express");
    const app = express().use(images.router);
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const post = (body: Uint8Array) =>
        fetch(`http://localhost:${port}/api/images`, {
          method: "POST",
          body: new Blob([body as BlobPart]),
        });
      const first = (await (await post(PNG)).json()) as { src: string };
      const again = (await (await post(PNG)).json()) as { src: string };
      expect(first.src).toMatch(/^\/api\/images\/[0-9a-f]{64}\.png$/);
      expect(again.src).toBe(first.src);
      expect((await post(new TextEncoder().encode("<svg/>"))).status).toBe(415);

      const res = await fetch(`http://localhost:${port}${first.src}`);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
      expect(
        (await fetch(`http://localhost:${port}/api/images/..%2Ftokens.json`))
          .status,
      ).toBe(404);

      expect(images.read(first.src)).toBe(
        `image/png;base64,${Buffer.from(PNG).toString("base64")}`,
      );
      expect(images.read("/api/images/../../data/tokens.json")).toBeNull();
    } finally {
      server.close();
    }
  });
});
