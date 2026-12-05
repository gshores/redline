import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
} from "./deck";

export const LINE_HEIGHT = 1.2;
export const TEXT_PADDING = 8;
// Rough average glyph width, as a share of the font size: Arial's, then
// those of other fonts decks often use. It only decides where lines wrap, so
// being a little off is fine.
const CHAR_WIDTH = 0.52;
const CHAR_WIDTHS: [RegExp, number][] = [
  [/condensed|narrow/i, 0.4],
  [/times|garamond|cambria/i, 0.46],
  [/calibri|candara|segoe|ubuntu|open sans|aptos/i, 0.45],
  [/georgia|rockwell/i, 0.53],
  [/verdana|tahoma/i, 0.56],
  [/courier|consolas|mono/i, 0.6],
];

export function charWidth(el: SlideElement): number {
  const width =
    CHAR_WIDTHS.find(([name]) => name.test(el.font))?.[1] ?? CHAR_WIDTH;
  return el.bold ? width * 1.04 : width;
}

export interface RenderOptions {
  // Outline these boxes in the given color (used for agent proposals).
  highlights?: Record<string, string>;
}

export function wrapText(
  text: string,
  width: number,
  fontSize: number,
  glyphWidth = CHAR_WIDTH,
) {
  const maxChars = Math.max(
    1,
    Math.floor((width - 2 * TEXT_PADDING) / (fontSize * glyphWidth)),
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

// The font a box asks for, then fallbacks for viewers that don't have it.
export function fontStack(font: string): string {
  const name = font.replace(/["'<>&;]/g, "").trim() || "Arial";
  return `'${name}', Arial, Helvetica, sans-serif`;
}

function renderShape(el: SlideElement): string {
  const fill = escapeXml(el.fill || "none");
  const stroke =
    el.stroke !== "none" && el.strokeWidth > 0
      ? ` stroke="${escapeXml(el.stroke)}" stroke-width="${el.strokeWidth}"`
      : "";
  if (el.type === "ellipse") {
    return `<ellipse cx="${el.x + el.w / 2}" cy="${el.y + el.h / 2}" rx="${el.w / 2}" ry="${el.h / 2}" fill="${fill}"${stroke}/>`;
  }
  const image =
    el.type === "image" && el.src
      ? `<image href="${escapeXml(el.src)}" x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" preserveAspectRatio="none"/>`
      : "";
  const radius = el.type === "rect" && el.radius > 0 ? cornerRadius(el) : 0;
  const rect =
    el.type === "rect" || fill !== "none" || stroke
      ? `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}"${radius ? ` rx="${radius}"` : ""} fill="${image ? "none" : fill}"${stroke}/>`
      : "";
  // The border goes over the picture.
  return image ? image + (stroke ? rect : "") : rect;
}

// A corner can't be rounder than half the shorter side.
export function cornerRadius(el: SlideElement): number {
  return Math.min(el.radius, el.w / 2, el.h / 2);
}

// Where the text in a box goes. The SVG and the .pptx export both use this, so
// lines break in the same places in both.
export function layoutText(el: SlideElement) {
  return {
    lines: el.text ? wrapText(el.text, el.w, el.fontSize, charWidth(el)) : [],
    align: el.align,
    valign: el.valign,
  };
}

const ANCHORS = { left: "start", center: "middle", right: "end" };

function renderText(el: SlideElement): string {
  const { lines, align, valign } = layoutText(el);
  if (lines.length === 0) return "";
  const lineHeight = el.fontSize * LINE_HEIGHT;
  const height = lines.length * lineHeight;
  const x =
    align === "center"
      ? el.x + el.w / 2
      : align === "right"
        ? el.x + el.w - TEXT_PADDING
        : el.x + TEXT_PADDING;
  const top =
    valign === "middle"
      ? el.y + (el.h - height) / 2
      : valign === "bottom"
        ? el.y + el.h - TEXT_PADDING - height
        : el.y + TEXT_PADDING;
  const tspans = lines
    .map(
      (line, i) =>
        `<tspan x="${x}" y="${top + i * lineHeight + el.fontSize * 0.9}">${escapeXml(line) || " "}</tspan>`,
    )
    .join("");
  const style =
    (el.bold ? ' font-weight="bold"' : "") +
    (el.italic ? ' font-style="italic"' : "") +
    (align === "left" ? "" : ` text-anchor="${ANCHORS[align]}"`);
  return `<text font-family="${escapeXml(fontStack(el.font))}" font-size="${el.fontSize}" fill="${escapeXml(el.color)}"${style}>${tspans}</text>`;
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
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}" width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}"><rect width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}" fill="${escapeXml(slide.background)}"/>${body}</svg>`;
}
