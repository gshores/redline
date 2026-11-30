import PptxGenJS from "pptxgenjs";
import type { Deck } from "../shared/deck";
import {
  FONT_FAMILY,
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

export async function exportPptx(deck: Deck): Promise<Buffer> {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_16x9";
  for (const slide of deck.slides) {
    const out = pptx.addSlide();
    for (const el of slide.elements) {
      const { lines, centered } = layoutText(el);
      const fill = el.fill === "none" ? undefined : hex(el.fill);
      // Break lines where the renderer does and turn PowerPoint's own wrapping
      // off, so the export matches the editor.
      const runs = lines.map((line, i) => ({
        text: line,
        options: { breakLine: i < lines.length - 1 },
      }));
      out.addText(runs, {
        shape: el.type === "ellipse" ? pptx.ShapeType.ellipse : undefined,
        x: inches(el.x),
        y: inches(el.y),
        w: inches(el.w),
        h: inches(el.h),
        fill: fill ? { color: fill } : undefined,
        color: hex(el.color) ?? "000000",
        fontFace: FONT_FAMILY.split(",")[0],
        fontSize: el.fontSize * PT_PER_PX,
        align: centered ? "center" : "left",
        valign: centered ? "middle" : "top",
        margin: TEXT_PADDING * PT_PER_PX,
        lineSpacingMultiple: LINE_HEIGHT,
        wrap: false,
        fit: "none",
      });
    }
  }
  return (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
}
