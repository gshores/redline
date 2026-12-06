import JSZip from "jszip";
import PptxGenJS from "pptxgenjs";
import { type Deck, type ElementType, isLine } from "../shared/deck";
import { cornerRadius, layoutText, TEXT_PADDING } from "../shared/render";

// Slides are 960x540 px, and PowerPoint's 16:9 layout is 10x5.625 in.
const PX_PER_INCH = 96;
const PT_PER_PX = 0.75;

const inches = (px: number) => px / PX_PER_INCH;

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
export type ReadImage = (src: string) => string | null;

// pptxgenjs writes a paragraph's properties again for each soft line break
// in it, and PowerPoint only allows them once, so keep the first.
async function oneParagraphStyleEach(file: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(file);
  for (const path of Object.keys(zip.files)) {
    if (!/^ppt\/slides\/slide\d+\.xml$/.test(path)) continue;
    const xml = await zip.file(path)!.async("string");
    const fixed = xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (_, inner: string) => {
      let seen = false;
      const once = inner.replace(
        /<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/g,
        (pPr) => (seen ? "" : ((seen = true), pPr)),
      );
      return `<a:p>${once}</a:p>`;
    });
    zip.file(path, fixed);
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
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
  for (const slide of deck.slides) {
    const out = pptx.addSlide();
    const background = hex(slide.background);
    if (background && background !== "FFFFFF")
      out.background = { color: background };
    if (slide.notes) out.addNotes(xmlSafe(slide.notes));
    for (const el of slide.elements) {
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
      };
      if (isLine(el.type)) {
        if (stroke && el.strokeWidth > 0)
          out.addShape(pptx.ShapeType.line, {
            ...position,
            line: {
              color: stroke,
              width: el.strokeWidth * PT_PER_PX,
              endArrowType: el.type === "arrow" ? "triangle" : undefined,
            },
          });
        continue;
      }
      const line =
        stroke && el.strokeWidth > 0
          ? { color: stroke, width: el.strokeWidth * PT_PER_PX }
          : undefined;
      if (el.type === "image") {
        const data = readImage(el.src);
        if (data) out.addImage({ data, ...position, transparency });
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
        fill:
          fill && el.type !== "image"
            ? { color: fill, transparency }
            : undefined,
        line,
        color: hex(el.color) ?? "000000",
        fontFace: el.font,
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
    }
  }
  return oneParagraphStyleEach(
    (await pptx.write({ outputType: "nodebuffer" })) as Buffer,
  );
}
