import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import {
  type Deck,
  type ElementType,
  isLine,
  type Slide,
  type SlideElement,
} from "../shared/deck";
import { cornerRadius, layoutText, TEXT_PADDING } from "../shared/render";
import { type ShapeTarget, timingXml } from "../shared/animationXml";
import { transitionXml } from "../shared/transitionXml";
import { morphPairs } from "../shared/transitions";

// Slides are 960x540 px, and PowerPoint's 16:9 layout is 10x5.625 in.
const PX_PER_INCH = 96;
const PT_PER_PX = 0.75;

const inches = (px: number) => px / PX_PER_INCH;

// The most a box may hold, far past any slide. PowerPoint refuses a file
// with sizes past what its format holds, like Infinity, and the editor
// can't draw them either.
export const MAX_PX = 100_000;
export const MAX_FONT_SIZE = 1000;
export const MAX_STROKE_WIDTH = 1000;

function clamp(n: number, min: number, max: number) {
  return Number.isNaN(n) ? min : Math.min(max, Math.max(min, n));
}

// Agents can only propose numbers within the limits above, but people and
// imported files can write any.
function exportable(el: SlideElement): SlideElement {
  return {
    ...el,
    x: clamp(el.x, -MAX_PX, MAX_PX),
    y: clamp(el.y, -MAX_PX, MAX_PX),
    w: clamp(el.w, 0, MAX_PX),
    h: clamp(el.h, 0, MAX_PX),
    // PowerPoint's smallest font is 1 pt.
    fontSize: clamp(el.fontSize, 1 / PT_PER_PX, MAX_FONT_SIZE),
    strokeWidth: clamp(el.strokeWidth, 0, MAX_STROKE_WIDTH),
    radius: clamp(el.radius, 0, MAX_PX),
    rotation: Number.isFinite(el.rotation) ? el.rotation % 360 : 0,
  };
}

// pptxgenjs writes a font's name into the XML as it is.
function escapeXml(text: string) {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c]!,
  );
}

// pptxgenjs takes "RRGGBB" only.
function hex(color: string): string | undefined {
  const match = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(color.trim());
  if (!match) return undefined;
  const digits = match[1];
  return (
    digits.length === 3
      ? digits
          .split("")
          .map((d) => d + d)
          .join("")
      : digits
  ).toUpperCase();
}

// PowerPoint's names for Redline's shapes.
const SHAPE_NAMES: Partial<Record<ElementType, PptxGenJS.SHAPE_NAME>> = {
  ellipse: "ellipse",
  triangle: "triangle",
  diamond: "diamond",
  hexagon: "hexagon",
  blockArrow: "rightArrow",
  chevron: "chevron",
  star: "star5",
};

// The same bullets and numbers the renderer draws, level by level.
const BULLET_CODES = ["2022", "2013", "25AA"];
const NUMBER_STYLES = ["arabicPeriod", "alphaLcPeriod", "romanLcPeriod"];

// The picture behind an image box, as a data URL, or null if it's gone.
type ReadImage = (src: string) => string | null;

// pptxgenjs writes a paragraph's properties again for each soft line break
// in it, and PowerPoint only allows them once, so keep the first.
function oneParagraphStyleEach(xml: string): string {
  return xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (_, inner: string) => {
    let seen = false;
    const once = inner.replace(
      /<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g,
      (pPr) => (seen ? "" : ((seen = true), pPr)),
    );
    return `<a:p>${once}</a:p>`;
  });
}

// pptxgenjs has no transitions, so each goes in after the slide's color
// mapping, where PowerPoint puts it.
async function fixSlides(
  file: Buffer,
  slides: Slide[],
  shapes: Map<string, ShapeTarget[]>[],
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(file);
  for (const [i, slide] of slides.entries()) {
    const path = `ppt/slides/slide${i + 1}.xml`;
    const xml = oneParagraphStyleEach(await zip.file(path)!.async("string"));
    // pptxgenjs numbers shapes as it likes (notes take a number), so each
    // shape's id is read from where it is among the slide's shapes.
    const ids = [...xml.matchAll(/<p:cNvPr id="(\d+)"/g)]
      .map((m) => Number(m[1]))
      .filter((id) => id !== 1);
    const placed = new Map(
      [...shapes[i]].map(([box, list]) => [
        box,
        list.map((shape) => ({ ...shape, spid: ids[shape.spid] })),
      ]),
    );
    // Animations go after the transition, as PowerPoint orders them.
    const after = transitionXml(slide.transition) + timingXml(slide, placed);
    zip.file(
      path,
      after ? xml.replace("</p:clrMapOvr>", `</p:clrMapOvr>${after}`) : xml,
    );
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// PowerPoint's Morph pairs two boxes on neighboring slides whose names
// start with "!!" and are otherwise the same. Named boxes keep their name,
// and boxes Redline pairs without one share the first one's id, so
// PowerPoint pairs the boxes Redline's own Morph does.
function morphNames(slides: Slide[]): Map<string, string> {
  const names = new Map<string, string>();
  slides.forEach((slide, i) => {
    for (const el of slide.elements) if (el.name) names.set(el.id, el.name);
    if (i === 0 || slide.transition.type !== "morph") return;
    for (const [a, b] of morphPairs(slides[i - 1], slide)) {
      const name = names.get(a.id) ?? a.id;
      names.set(a.id, name).set(b.id, name);
    }
  });
  return names;
}

// A "!!" name for each box, unless two on its slide would share it.
// pptxgenjs escapes names twice, so characters XML escapes are replaced.
function objectNames(slide: Slide, names: Map<string, string>) {
  const wanted = slide.elements.map((el) =>
    names.get(el.id)?.replace(/[&<>"']/g, "_"),
  );
  return wanted.map((name) =>
    name && wanted.indexOf(name) === wanted.lastIndexOf(name)
      ? `!!${name}`
      : undefined,
  );
}

// XML 1.0 forbids these even escaped, and PowerPoint refuses a file that has
// them. Pasted text can bring them in.
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;

function xmlSafe(text: string) {
  return text.replace(NOT_XML, "");
}

export async function exportPptx(
  deck: Deck,
  readImage: ReadImage = () => null,
): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  const names = morphNames(deck.slides);
  // The shapes each box becomes, by id, for its animations.
  const shapes: Map<string, ShapeTarget[]>[] = [];
  for (const slide of deck.slides) {
    const objectName = objectNames(slide, names);
    const out = pptx.addSlide();
    const made = new Map<string, ShapeTarget[]>();
    shapes.push(made);
    // Until the slide is written, a shape's place among the slide's shapes
    // stands in for its id.
    let next = 0;
    const added = (id: string, text: boolean) =>
      made.set(id, [...(made.get(id) ?? []), { spid: next++, text }]);
    const background = hex(slide.background);
    if (background && background !== "FFFFFF")
      out.background = { color: background };
    if (slide.notes) out.addNotes(xmlSafe(slide.notes));
    for (const [i, box] of slide.elements.entries()) {
      const el = exportable(box);
      const fill = el.fill === "none" ? undefined : hex(el.fill);
      const stroke = el.stroke === "none" ? undefined : hex(el.stroke);
      const transparency =
        el.opacity < 1
          ? Math.round((1 - Math.max(0, el.opacity)) * 100)
          : undefined;
      const position = {
        x: inches(el.x),
        y: inches(el.y),
        w: inches(el.w),
        h: inches(el.h),
        rotate: el.rotation || undefined,
        flipH: el.flipH || undefined,
        flipV: el.flipV || undefined,
        objectName: objectName[i],
      };
      if (isLine(el.type)) {
        if (stroke && el.strokeWidth > 0) {
          out.addShape(pptx.ShapeType.line, {
            ...position,
            line: {
              color: stroke,
              width: el.strokeWidth * PT_PER_PX,
              endArrowType: el.type === "arrow" ? "triangle" : undefined,
            },
          });
          added(el.id, false);
        }
        continue;
      }
      const line =
        stroke && el.strokeWidth > 0
          ? { color: stroke, width: el.strokeWidth * PT_PER_PX }
          : undefined;
      if (el.type === "image") {
        const data = readImage(el.src);
        if (data) {
          out.addImage({ data, ...position, transparency });
          added(el.id, false);
        }
        // Text and a border go on a shape over the picture.
        if (!el.text && !line) continue;
      }
      const rounded = el.type === "rect" && el.radius > 0;
      // Break lines where the renderer does and turn PowerPoint's own wrapping
      // off, so the export matches the editor. A wrapped line is a soft
      // break, so it stays in its paragraph and under its bullet.
      const { lines, step, align, valign } = layoutText(el);
      const runs = lines.map((line, i) => {
        const bullet =
          line.marker && el.list === "number"
            ? {
                type: "number" as const,
                style: NUMBER_STYLES[line.level % 3],
                indent: step * PT_PER_PX,
              }
            : line.marker
              ? {
                  characterCode: BULLET_CODES[line.level % 3],
                  indent: step * PT_PER_PX,
                }
              : false;
        return {
          text: xmlSafe(line.text),
          options: line.starts
            ? {
                bullet,
                indentLevel: line.level,
                breakLine: lines[i + 1]?.starts ?? false,
              }
            : {
                softBreakBefore: true,
                breakLine: lines[i + 1]?.starts ?? false,
              },
        };
      });
      out.addText(runs, {
        shape:
          SHAPE_NAMES[el.type] ??
          (rounded ? pptx.ShapeType.roundRect : undefined),
        rectRadius: rounded ? inches(cornerRadius(el)) : undefined,
        // So it reads back as a text box, not a shape, fill or no fill.
        isTextBox: el.type === "text",
        ...position,
        // The picture under it has the name.
        objectName: el.type === "image" ? undefined : objectName[i],
        fill:
          fill && el.type !== "image"
            ? { color: fill, transparency }
            : undefined,
        line,
        color: hex(el.color) ?? "000000",
        fontFace: escapeXml(xmlSafe(el.font)),
        fontSize: el.fontSize * PT_PER_PX,
        bold: el.bold,
        italic: el.italic,
        underline: el.underline ? { style: "sng" } : undefined,
        strike: el.strike ? "sngStrike" : undefined,
        align,
        valign,
        margin: TEXT_PADDING * PT_PER_PX,
        lineSpacingMultiple: el.lineSpacing,
        wrap: false,
        fit: "none",
      });
      added(el.id, true);
    }
  }
  return fixSlides(
    (await pptx.write({ outputType: "nodebuffer" })) as Buffer,
    deck.slides,
    shapes,
  );
}
