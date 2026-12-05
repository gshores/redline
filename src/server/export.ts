import PptxGenJS from "pptxgenjs";
import type { Deck } from "../shared/deck";
import {
  cornerRadius,
  layoutText,
  LINE_HEIGHT,
  TEXT_PADDING,
} from "../shared/render";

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

// The picture behind an image box, as a data URL, or null if it's gone.
export type ReadImage = (src: string) => string | null;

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
    for (const el of slide.elements) {
      const { lines, align, valign } = layoutText(el);
      const fill = el.fill === "none" ? undefined : hex(el.fill);
      const stroke = el.stroke === "none" ? undefined : hex(el.stroke);
      const line =
        stroke && el.strokeWidth > 0
          ? { color: stroke, width: el.strokeWidth * PT_PER_PX }
          : undefined;
      const position = {
        x: inches(el.x),
        y: inches(el.y),
        w: inches(el.w),
        h: inches(el.h),
      };
      if (el.type === "image") {
        const data = readImage(el.src);
        if (data) out.addImage({ data, ...position });
        // Text and a border go on a shape over the picture.
        if (!el.text && !line) continue;
      }
      const rounded = el.type === "rect" && el.radius > 0;
      // Break lines where the renderer does and turn PowerPoint's own wrapping
      // off, so the export matches the editor.
      const runs = lines.map((line, i) => ({
        text: line,
        options: { breakLine: i < lines.length - 1 },
      }));
      out.addText(runs, {
        shape:
          el.type === "ellipse"
            ? pptx.ShapeType.ellipse
            : rounded
              ? pptx.ShapeType.roundRect
              : undefined,
        rectRadius: rounded ? inches(cornerRadius(el)) : undefined,
        // So it reads back as a text box, not a shape, fill or no fill.
        isTextBox: el.type === "text",
        ...position,
        fill: fill && el.type !== "image" ? { color: fill } : undefined,
        line,
        color: hex(el.color) ?? "000000",
        fontFace: el.font,
        fontSize: el.fontSize * PT_PER_PX,
        bold: el.bold,
        italic: el.italic,
        align,
        valign,
        margin: TEXT_PADDING * PT_PER_PX,
        lineSpacingMultiple: LINE_HEIGHT,
        wrap: false,
        fit: "none",
      });
    }
  }
  return (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
}
