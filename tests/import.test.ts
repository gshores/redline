import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { exportPptx } from "../src/server/export";
import {
  addElement,
  addSlide,
  readDeck,
  type SlideElement,
} from "../src/shared/deck";
import { readPptx } from "../src/shared/importPptx";
import { layoutText } from "../src/shared/render";
import { seedDemoDeck } from "../src/shared/seed";
import { parseXml } from "../src/shared/xml";
import { rng } from "./random";

// What a box looks like apart from its text.
const outline = (el: Omit<SlideElement, "id" | "text" | "radius">) => ({
  type: el.type,
  box: [el.x, el.y, el.w, el.h],
  fill: el.fill,
  stroke: el.stroke,
  strokeWidth: el.strokeWidth,
  rotation: el.rotation,
  flipH: el.flipH,
  flipV: el.flipV,
  opacity: el.opacity,
});

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

// Pretends to store pictures: PNGs get a src, anything else is refused.
async function fakeSave(bytes: Uint8Array) {
  return PNG.every((b, i) => bytes[i] === b) ? "/api/images/test.png" : null;
}

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const rels = (...targets: [string, string][]) =>
  `<?xml version="1.0"?><Relationships>${targets
    .map(([id, target]) => `<Relationship Id="${id}" Target="${target}"/>`)
    .join("")}</Relationships>`;

const xfrm = (x: number, y: number, w: number, h: number) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;

// A small 4:3 deck the way PowerPoint writes one: text in placeholders that
// take their place and look from the layout and master, theme colors and
// fonts, a group, pictures, and things Redline has no box for.
async function handMadeDeck() {
  const zip = new JSZip();
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:defaultTextStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    rels(
      ["rId1", "slideMasters/slideMaster1.xml"],
      ["rId2", "slides/slide1.xml"],
    ),
  );
  zip.file(
    "ppt/theme/theme1.xml",
    `<a:theme ${NS}><a:themeElements><a:clrScheme name="T"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
  );
  zip.file(
    "ppt/slideMasters/slideMaster1.xml",
    `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg2"/></a:solidFill></p:bgPr></p:bg><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(0, 0, 100, 100)}</p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Logo"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 952500, 381000)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>ACME</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"/><p:txStyles><p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4400" b="1" cap="all"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:buChar char="•"/><a:defRPr sz="2800"/></a:lvl1pPr><a:lvl2pPr><a:buNone/><a:defRPr sz="2400"/></a:lvl2pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`,
  );
  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    rels(["rId1", "../theme/theme1.xml"]),
  );
  zip.file(
    "ppt/slideLayouts/slideLayout1.xml",
    `<p:sldLayout ${NS}><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(381000, 381000, 7620000, 1143000)}</p:spPr><p:txBody><a:bodyPr anchor="b"/><a:lstStyle/><a:p/></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(381000, 1905000, 7620000, 3810000)}</p:spPr></p:sp>
    </p:spTree></p:cSld></p:sldLayout>`,
  );
  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    rels(["rId1", "../slideMasters/slideMaster1.xml"]),
  );
  zip.file(
    "ppt/slides/slide1.xml",
    `<p:sld ${NS} xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Quarterly &amp; more</a:t></a:r></a:p></p:txBody></p:sp>
      <mc:AlternateContent><mc:Choice Requires="a14"><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>First point</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Length </a:t></a:r><a14:m><m:oMath xmlns:m="m"><m:r><m:t>x+1</m:t></m:r></m:oMath></a14:m></a:p></p:txBody></p:sp></mc:Choice><mc:Fallback><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp></mc:Fallback></mc:AlternateContent>
      <p:sp><p:nvSpPr><p:cNvPr id="4" name="Empty"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="2"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(0, 0, 9525, 9525)}</p:spPr><p:txBody><a:bodyPr/><a:p/></p:txBody></p:sp>
      <p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="762000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="381000" cy="381000"/></a:xfrm></p:grpSpPr>
        <p:sp><p:nvSpPr><p:cNvPr id="6" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(38100, 38100, 190500, 95250)}<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 50000"/></a:avLst></a:prstGeom><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:ln></p:spPr><p:txBody><a:bodyPr anchor="ctr"/><a:p><a:pPr algn="r"/><a:r><a:rPr sz="1200" i="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Georgia"/></a:rPr><a:t>In a group</a:t></a:r></a:p></p:txBody></p:sp>
      </p:grpSp>
      <p:pic><p:nvPicPr><p:cNvPr id="7" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/></p:blipFill><p:spPr>${xfrm(0, 3810000, 1905000, 1905000)}</p:spPr></p:pic>
      <p:pic><p:nvPicPr><p:cNvPr id="8" name="Metafile"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId4"/></p:blipFill><p:spPr>${xfrm(0, 0, 95250, 95250)}</p:spPr></p:pic>
      <p:cxnSp><p:nvCxnSpPr><p:cNvPr id="9" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipV="1"><a:off x="952500" y="952500"/><a:ext cx="1905000" cy="0"/></a:xfrm><a:prstGeom prst="straightConnector1"/><a:ln w="28575"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></p:spPr></p:cxnSp>
      <p:sp><p:nvSpPr><p:cNvPr id="11" name="Triangle"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="5400000" flipH="1"><a:off x="1905000" y="1905000"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="triangle"/><a:solidFill><a:srgbClr val="00FF00"><a:alpha val="50000"/></a:srgbClr></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:p><a:pPr><a:lnSpc><a:spcPct val="150000"/></a:lnSpc></a:pPr><a:r><a:rPr u="sng" strike="sngStrike"/><a:t>Tri</a:t></a:r></a:p></p:txBody></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="12" name="Steps"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 5715000, 3810000, 952500)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>One</a:t></a:r></a:p><a:p><a:pPr lvl="1"><a:buAutoNum type="alphaLcPeriod"/></a:pPr><a:r><a:t>Sub</a:t></a:r></a:p></p:txBody></p:sp>
      <p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="10" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr></p:graphicFrame>
    </p:spTree></p:cSld></p:sld>`,
  );
  zip.file(
    "ppt/slides/_rels/slide1.xml.rels",
    rels(
      ["rId1", "../slideLayouts/slideLayout1.xml"],
      ["rId3", "../media/image1.png"],
      ["rId4", "../media/image2.emf"],
      ["rId5", "../notesSlides/notesSlide1.xml"],
    ),
  );
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    `<p:notes ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Say hello</a:t></a:r></a:p><a:p><a:r><a:t>Then go</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
  );
  zip.file("ppt/media/image1.png", new Uint8Array([...PNG, 1, 2, 3]));
  zip.file("ppt/media/image2.emf", new Uint8Array([1, 0, 0, 0]));
  return zip.generateAsync({ type: "uint8array" });
}

const RED = '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>';

// A 16:9 deck at Redline's own size, with one slide of these shapes.
async function oneSlideDeck(shapes: string) {
  const zip = new JSZip();
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    rels(["rId1", "slides/slide1.xml"]),
  );
  zip.file(
    "ppt/slides/slide1.xml",
    `<p:sld ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("reading XML", () => {
  it("reads elements, attributes, text and entities in order", () => {
    const root = parseXml(
      `<?xml version="1.0"?><!-- note --><a x="1" y='two &amp; three'><b/>Tom &lt;&#38;&#x41;&gt;<c><![CDATA[<raw>]]></c></a>`,
    );
    const a = root.children[0];
    expect(a.name).toBe("a");
    expect(a.attrs).toEqual({ x: "1", y: "two & three" });
    expect(a.children.map((c) => c.name)).toEqual(["b", "c"]);
    expect(a.text).toBe("Tom <&A>");
    expect(a.children[1].text).toBe("<raw>");
  });

  it("turns a character reference past Unicode into U+FFFD", () => {
    const root = parseXml(`<a b="&#1114112;">x&#x110000;y</a>`);
    expect(root.children[0].text).toBe("x\ufffdy");
    expect(root.children[0].attrs.b).toBe("\ufffd");
  });
});

describe(".pptx import", () => {
  it("reads a PowerPoint deck: placeholders, theme, groups and pictures", async () => {
    const { slides, skipped } = await readPptx(await handMadeDeck(), fakeSave);
    expect(skipped).toEqual({ picture: 1, "table or chart": 1 });
    expect(slides).toHaveLength(1);
    const [slide] = slides;
    // The master's bg2 maps to the theme's lt2.
    expect(slide.background).toBe("#eeece1");
    expect(slide.notes).toBe("Say hello\nThen go");

    // 4:3 fits the 16:9 slide at 0.75 scale, centered: 120 px in from the left.
    const [logo, title, body, box, picture, arrow, triangle, steps, ...rest] =
      slide.elements;
    expect(rest).toEqual([]);

    // A master shape that isn't a placeholder shows on every slide.
    expect(logo).toMatchObject({
      type: "text",
      text: "ACME",
      x: 120,
      y: 0,
      w: 75,
      h: 30,
      fontSize: 18,
      font: "Calibri",
      color: "#000000",
    });
    // Place from the layout; look from the master's title style.
    expect(title).toMatchObject({
      type: "text",
      text: "QUARTERLY & MORE",
      x: 150,
      y: 30,
      w: 600,
      h: 90,
      fontSize: 44,
      bold: true,
      font: "Calibri Light",
      color: "#1f497d",
      align: "center",
      valign: "bottom",
    });
    // Bullets from the body style; the equation as its text.
    expect(body).toMatchObject({
      type: "text",
      text: "First point\nLength x+1",
      list: "bullet",
      x: 150,
      y: 150,
      fontSize: 28,
    });
    // In a group drawn at twice its own size.
    expect(box).toMatchObject({
      type: "rect",
      x: 126,
      y: 6,
      w: 30,
      h: 15,
      radius: 8,
      fill: "#376092",
      stroke: "#ff0000",
      strokeWidth: 2,
      text: "In a group",
      color: "#ffffff",
      font: "Georgia",
      italic: true,
      align: "right",
      valign: "middle",
      fontSize: 12,
    });
    expect(picture).toMatchObject({
      type: "image",
      src: "/api/images/test.png",
      x: 120,
      y: 300,
      w: 150,
      h: 150,
    });
    // A connector, flat, flipped so it points the other way up.
    expect(arrow).toMatchObject({
      type: "arrow",
      x: 195,
      y: 75,
      w: 150,
      h: 0,
      flipV: true,
      stroke: "#00ff00",
      strokeWidth: 2,
    });
    expect(triangle).toMatchObject({
      type: "triangle",
      x: 270,
      y: 150,
      w: 75,
      h: 75,
      rotation: 90,
      flipH: true,
      fill: "#00ff00",
      opacity: 0.5,
      underline: true,
      strike: true,
      lineSpacing: 1.5,
    });
    // Numbered, with the second level a tab in.
    expect(steps).toMatchObject({ list: "number", text: "One\n\tSub" });
  });

  it("gets back what Redline exported", async () => {
    for (let seed = 1; seed <= 15; seed++) {
      const r = rng(seed);
      const doc = new Y.Doc();
      for (let s = 0; s < 1 + r.int(3); s++) {
        const hex = () => `#${r.int(0xffffff).toString(16).padStart(6, "0")}`;
        const slideId = addSlide(doc, {
          background: hex(),
          notes: r.pick(["", "Speak slowly\nthen stop"]),
        });
        for (let e = 0; e < r.int(6); e++) {
          const type = r.pick([
            "text",
            "rect",
            "ellipse",
            "triangle",
            "diamond",
            "hexagon",
            "blockArrow",
            "chevron",
            "star",
          ] as const);
          addElement(doc, slideId, {
            type,
            x: r.int(700),
            y: r.int(400),
            w: 60 + r.int(300),
            h: 40 + r.int(150),
            // An empty text box would be an empty shape in PowerPoint.
            text: r.pick([
              ...(type === "text" ? [] : [""]),
              'Revenue <up> & "steady"',
              "Two\nlines",
              "Point\n\tSub point\n\t\tDeeper\nBack out",
            ]),
            list: r.pick(["none", "bullet", "number"] as const),
            underline: r.chance(0.3),
            strike: r.chance(0.2),
            lineSpacing: r.pick([1, 1.5, 2]),
            rotation: r.pick([0, 0, 45, 270]),
            flipH: r.chance(0.2),
            flipV: r.chance(0.2),
            opacity: r.pick([1, 1, 0.5]),
            // A shape with no fill, border or text is invisible, and dropped.
            fill: type === "text" && r.chance(0.5) ? "none" : hex(),
            ...(r.chance(0.5)
              ? { stroke: "none" }
              : { stroke: hex(), strokeWidth: 1 + r.int(6) }),
            radius: type === "rect" ? r.int(30) : 0,
            color: hex(),
            fontSize: 10 + r.int(40),
            font: r.pick(["Arial", "Georgia", "Courier New"]),
            bold: r.chance(0.5),
            italic: r.chance(0.5),
            align: r.pick(["left", "center", "right"] as const),
            valign: r.pick(["top", "middle", "bottom"] as const),
          });
        }
        for (let e = 0; e < r.int(3); e++)
          addElement(doc, slideId, {
            type: r.pick(["line", "arrow"] as const),
            x: r.int(700),
            y: r.int(400),
            w: r.int(200),
            h: r.int(3) === 0 ? 0 : r.int(150),
            stroke: hex(),
            strokeWidth: 1 + r.int(6),
            flipH: r.chance(0.5),
            flipV: r.chance(0.5),
          });
      }
      const deck = readDeck(doc);
      const back = await readPptx(await exportPptx(deck), fakeSave);
      expect(back.slides).toHaveLength(deck.slides.length);
      deck.slides.forEach((slide, i) => {
        expect(back.slides[i].background).toBe(slide.background);
        expect(back.slides[i].notes).toBe(slide.notes);
        expect(back.slides[i].elements).toHaveLength(slide.elements.length);
        slide.elements.forEach((el, j) => {
          const got = back.slides[i].elements[j];
          const rest = { ...el, id: undefined, text: undefined, radius: 0 };
          const gotRest = { ...got, id: undefined, text: undefined, radius: 0 };
          // Text styles only come back for boxes with text to style.
          if (el.text) expect(gotRest).toEqual(rest);
          else expect(outline(gotRest)).toEqual(outline(rest));
          expect(Math.abs(got.radius - el.radius)).toBeLessThanOrEqual(1);
          // The export breaks lines where Redline does, so the lines match.
          const text = (box: SlideElement) =>
            layoutText(box).lines.map((line) => line.text);
          expect(text(got)).toEqual(text(el));
        });
      });
    }
  });

  it("refuses a file that isn't a PowerPoint deck", async () => {
    const zip = new JSZip();
    zip.file("word/document.xml", "<w:document/>");
    await expect(
      readPptx(await zip.generateAsync({ type: "uint8array" }), fakeSave),
    ).rejects.toThrow("isn't a PowerPoint file");
    await expect(
      readPptx(new TextEncoder().encode("not a zip"), fakeSave),
    ).rejects.toThrow();
  });

  it("keeps the text of linked numbers but not the links", async () => {
    // PowerPoint has no source tables, so the export writes the numbers as
    // plain text and the import has nothing to link them to.
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    expect(
      deck.slides.some((s) => s.elements.some((el) => el.links.length)),
    ).toBe(true);
    const back = await readPptx(await exportPptx(deck), fakeSave);
    // The export breaks lines where Redline wraps them.
    const words = (text: string) => text.split(/\s+/).join(" ");
    expect(
      back.slides.map((s) => s.elements.map((el) => words(el.text))),
    ).toEqual(deck.slides.map((s) => s.elements.map((el) => words(el.text))));
    for (const slide of back.slides)
      for (const el of slide.elements) expect(el.links).toEqual([]);
  });

  it("keeps turns between 0 and 359 degrees", async () => {
    const turned = (rot: number) =>
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm rot="${rot}"><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/>${RED}</p:spPr></p:sp>`;
    const { slides } = await readPptx(
      await oneSlideDeck(
        [-5400000, 27000000, -21600000, 5400000].map(turned).join(""),
      ),
      fakeSave,
    );
    expect(slides[0].elements.map((el) => el.rotation)).toEqual([
      270, 90, 0, 90,
    ]);
  });

  it("puts a box with no offset at the corner", async () => {
    const { slides } = await readPptx(
      await oneSlideDeck(
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Box"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off/><a:ext cx="952500" cy="476250"/></a:xfrm>${RED}</p:spPr></p:sp>`,
      ),
      fakeSave,
    );
    expect(slides[0].elements[0]).toMatchObject({ x: 0, y: 0, w: 100, h: 50 });
  });

  it("reads past a character that doesn't exist", async () => {
    const { slides } = await readPptx(
      await oneSlideDeck(
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 952500, 476250)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Odd &#x110000; one</a:t></a:r></a:p></p:txBody></p:sp>`,
      ),
      fakeSave,
    );
    expect(slides[0].elements[0].text).toBe("Odd \ufffd one");
  });

  // Found by tests/properties.test.ts: each wrapped line of a list item came
  // back as an item of its own, with its own bullet, at the top level.
  it("keeps a wrapped list item one item under one bullet", async () => {
    const doc = new Y.Doc();
    const slideId = addSlide(doc);
    addElement(doc, slideId, {
      type: "text",
      w: 200,
      text: "Intro\n\tRevenue grew strongly this year",
      list: "bullet",
    });
    const deck = readDeck(doc);
    const back = await readPptx(await exportPptx(deck), fakeSave);
    const got = back.slides[0].elements[0];
    expect(got.text).toBe(deck.slides[0].elements[0].text);
    const lines = (box: SlideElement) =>
      layoutText(box).lines.map((l) => [l.text, l.marker, l.level]);
    expect(lines(got)).toEqual(lines(deck.slides[0].elements[0]));
    expect(lines(got).filter(([, marker]) => marker)).toHaveLength(2);
  });

  it("joins a line break inside a PowerPoint list item with a space", async () => {
    const { slides } = await readPptx(
      await oneSlideDeck(
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 9525000, 476250)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:pPr><a:buChar char="\u2022"/></a:pPr><a:r><a:t>First </a:t></a:r><a:br/><a:r><a:t>second</a:t></a:r></a:p><a:p><a:r><a:t>Plain</a:t></a:r><a:br/><a:r><a:t>break</a:t></a:r></a:p></p:txBody></p:sp>`,
      ),
      fakeSave,
    );
    expect(slides[0].elements[0].text).toBe("First second\nPlain\nbreak");
  });
});
