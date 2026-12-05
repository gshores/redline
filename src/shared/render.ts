import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
} from "./deck";

export const FONT_FAMILY = "Arial, Helvetica, sans-serif";
export const LINE_HEIGHT = 1.2;
export const TEXT_PADDING = 8;
// Rough average glyph width for Arial, as a share of the font size. It only
// decides where lines wrap, so being a little off is fine.
const CHAR_WIDTH = 0.52;

export interface RenderOptions {
  // Outline these boxes in the given color (used for agent proposals).
  highlights?: Record<string, string>;
}

export function wrapText(text: string, width: number, fontSize: number) {
  const maxChars = Math.max(
    1,
    Math.floor((width - 2 * TEXT_PADDING) / (fontSize * CHAR_WIDTH)),
  );
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxChars && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
}

function escapeXml(text: string): string {
  // Most text has nothing to escape, so skip the four replaces for it.
  if (!/[&<>"]/.test(text)) return text;
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderShape(el: SlideElement): string {
  const fill = escapeXml(el.fill || "none");
  if (el.type === "ellipse") {
    return `<ellipse cx="${el.x + el.w / 2}" cy="${el.y + el.h / 2}" rx="${el.w / 2}" ry="${el.h / 2}" fill="${fill}"/>`;
  }
  if (el.type === "rect" || fill !== "none") {
    return `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" fill="${fill}"/>`;
  }
  return "";
}

// Where the text in a box goes. The SVG and the .pptx export both use this, so
// lines break in the same places in both. Text boxes read top-left; text
// inside a shape is centered, like PowerPoint.
export function layoutText(el: SlideElement) {
  return {
    lines: el.text ? wrapText(el.text, el.w, el.fontSize) : [],
    centered: el.type !== "text",
  };
}

function renderText(el: SlideElement): string {
  const { lines, centered } = layoutText(el);
  if (lines.length === 0) return "";
  const lineHeight = el.fontSize * LINE_HEIGHT;
  const x = centered ? el.x + el.w / 2 : el.x + TEXT_PADDING;
  const top = centered
    ? el.y + (el.h - lines.length * lineHeight) / 2
    : el.y + TEXT_PADDING;
  const tspans = lines
    .map(
      (line, i) =>
        `<tspan x="${x}" y="${top + i * lineHeight + el.fontSize * 0.9}">${escapeXml(line) || " "}</tspan>`,
    )
    .join("");
  return `<text font-family="${FONT_FAMILY}" font-size="${el.fontSize}" fill="${escapeXml(el.color)}"${centered ? ' text-anchor="middle"' : ""}>${tspans}</text>`;
}

export function renderSlideSvg(
  slide: Slide,
  options: RenderOptions = {},
): string {
  const body = slide.elements
    .map((el) => {
      const highlight = options.highlights?.[el.id];
      const outline = highlight
        ? `<rect x="${el.x - 3}" y="${el.y - 3}" width="${el.w + 6}" height="${el.h + 6}" fill="none" stroke="${escapeXml(highlight)}" stroke-width="3" stroke-dasharray="8 4"/>`
        : "";
      return `<g data-id="${escapeXml(el.id)}">${renderShape(el)}${renderText(el)}${outline}</g>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}" width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}"><rect width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}" fill="#ffffff"/>${body}</svg>`;
}
