import {
  isLine,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
} from "./deck";

export const LINE_HEIGHT = 1.2;
export const TEXT_PADDING = 8;
// How far each list level indents, and the gap a bullet sits in, as a share
// of the font size.
export const LIST_INDENT = 1.5;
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

function wrapParagraph(paragraph: string, maxChars: number): string[] {
  const lines: string[] = [];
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
  return lines;
}

function maxChars(width: number, fontSize: number, glyphWidth: number) {
  return Math.max(1, Math.floor(width / (fontSize * glyphWidth)));
}

export function wrapText(
  text: string,
  width: number,
  fontSize: number,
  glyphWidth = CHAR_WIDTH,
) {
  const most = maxChars(width - 2 * TEXT_PADDING, fontSize, glyphWidth);
  return text.split("\n").flatMap((p) => wrapParagraph(p, most));
}

// A box's text as paragraphs. In a list, each leading tab is one level in.
export function paragraphsOf(el: SlideElement) {
  return el.text.split("\n").map((line) => {
    const tabs = /^\t*/.exec(line)![0].length;
    return {
      level: el.list === "none" ? 0 : Math.min(tabs, 8),
      text: line.slice(tabs),
    };
  });
}

const BULLETS = ["•", "–", "▪"];

function roman(n: number): string {
  const numerals: [number, string][] = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let out = "";
  for (const [value, letters] of numerals)
    for (; n >= value; n -= value) out += letters;
  return out;
}

// What goes before the paragraph: 1., a., i. for numbered levels in turn,
// the way PowerPoint numbers outlines.
function marker(el: SlideElement, level: number, count: number): string {
  if (el.list === "bullet") return BULLETS[level % BULLETS.length];
  if (level % 3 === 1)
    return `${String.fromCharCode(97 + ((count - 1) % 26))}.`;
  if (level % 3 === 2) return `${roman(count)}.`;
  return `${count}.`;
}

export interface TextLine {
  text: string;
  // Where the text starts, in px right of the box's padding.
  indent: number;
  // The bullet or number, on a paragraph's first line only.
  marker: string;
  // The first line of a paragraph.
  starts: boolean;
  level: number;
}

// Where the text in a box goes. The SVG and the .pptx export both use this, so
// lines break in the same places in both.
export function layoutText(el: SlideElement) {
  const lineHeight = el.fontSize * LINE_HEIGHT * el.lineSpacing;
  const step = el.list === "none" ? 0 : el.fontSize * LIST_INDENT;
  const glyph = charWidth(el);
  const lines: TextLine[] = [];
  // How many paragraphs each level has had so far, for numbers.
  const counts: number[] = [];
  if (el.text && !isLine(el.type)) {
    for (const { level, text } of paragraphsOf(el)) {
      let mark = "";
      // Empty paragraphs get no bullet or number, as in PowerPoint.
      if (el.list !== "none" && text.trim()) {
        counts.length = level + 1;
        counts[level] = (counts[level] ?? 0) + 1;
        mark = marker(el, level, counts[level]);
      }
      // Off the left edge, the bullet sits in the text's line instead of in a
      // hanging indent.
      const indent = el.align === "left" ? (level + 1) * step : 0;
      const inline = el.align === "left" || !mark ? 0 : mark.length + 1;
      const width = el.w - 2 * TEXT_PADDING - indent;
      wrapParagraph(
        text,
        Math.max(1, maxChars(width, el.fontSize, glyph) - inline),
      ).forEach((line, i) =>
        lines.push({
          text: line,
          indent,
          marker: i === 0 ? mark : "",
          starts: i === 0,
          level,
        }),
      );
    }
  }
  return { lines, lineHeight, step, align: el.align, valign: el.valign };
}

export function escapeXml(text: string): string {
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

// A corner can't be rounder than half the shorter side.
export function cornerRadius(el: SlideElement): number {
  return Math.min(el.radius, el.w / 2, el.h / 2);
}

// Outline points of the preset shapes, as shares of the box's width and
// height. Arrow and chevron heads are as deep as half the box's short side.
function outline(el: SlideElement): [number, number][] {
  const head = Math.min(1, Math.min(el.w, el.h) / 2 / Math.max(1, el.w));
  switch (el.type) {
    case "triangle":
      return [
        [0.5, 0],
        [1, 1],
        [0, 1],
      ];
    case "diamond":
      return [
        [0.5, 0],
        [1, 0.5],
        [0.5, 1],
        [0, 0.5],
      ];
    case "hexagon":
      return [
        [head / 2, 0],
        [1 - head / 2, 0],
        [1, 0.5],
        [1 - head / 2, 1],
        [head / 2, 1],
        [0, 0.5],
      ];
    case "blockArrow":
      return [
        [0, 0.25],
        [1 - head, 0.25],
        [1 - head, 0],
        [1, 0.5],
        [1 - head, 1],
        [1 - head, 0.75],
        [0, 0.75],
      ];
    case "chevron":
      return [
        [0, 0],
        [1 - head, 0],
        [1, 0.5],
        [1 - head, 1],
        [0, 1],
        [head, 0.5],
      ];
    case "star":
      return Array.from({ length: 10 }, (_, i) => {
        const r = i % 2 === 0 ? 0.5 : 0.5 * 0.382;
        const angle = (Math.PI / 5) * i - Math.PI / 2;
        return [0.5 + r * Math.cos(angle), 0.5 + r * Math.sin(angle)];
      });
    default:
      return [];
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

// Where a line or arrow starts and ends.
export function lineEnds(el: SlideElement) {
  const left = el.flipH ? el.x + el.w : el.x;
  const top = el.flipV ? el.y + el.h : el.y;
  return {
    x1: left,
    y1: top,
    x2: el.flipH ? el.x : el.x + el.w,
    y2: el.flipV ? el.y : el.y + el.h,
  };
}

function renderLine(el: SlideElement, stroke: string): string {
  if (el.stroke === "none" || el.strokeWidth <= 0) return "";
  const { x1, y1, x2, y2 } = lineEnds(el);
  const width = el.strokeWidth;
  if (el.type === "line")
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round"/>`;
  // The head is a triangle at the end; the line stops where the head starts.
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / length, (y2 - y1) / length];
  const size = Math.min(length, Math.max(10, width * 4));
  const [bx, by] = [x2 - ux * size, y2 - uy * size];
  const half = size / 2;
  const head = [
    [x2, y2],
    [bx - uy * half, by + ux * half],
    [bx + uy * half, by - ux * half],
  ]
    .map(([x, y]) => `${round(x)},${round(y)}`)
    .join(" ");
  return `<line x1="${x1}" y1="${y1}" x2="${round(bx)}" y2="${round(by)}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round"/><polygon points="${head}" fill="${stroke}"/>`;
}

function renderShape(el: SlideElement): string {
  const fill = escapeXml(el.fill || "none");
  if (isLine(el.type)) return renderLine(el, escapeXml(el.stroke));
  const stroke =
    el.stroke !== "none" && el.strokeWidth > 0
      ? ` stroke="${escapeXml(el.stroke)}" stroke-width="${el.strokeWidth}"`
      : "";
  const opacity =
    el.opacity < 1 ? ` fill-opacity="${Math.max(0, el.opacity)}"` : "";
  const paint = ` fill="${fill}"${opacity}${stroke}`;
  if (el.type === "ellipse") {
    return `<ellipse cx="${el.x + el.w / 2}" cy="${el.y + el.h / 2}" rx="${el.w / 2}" ry="${el.h / 2}"${paint}/>`;
  }
  const points = outline(el);
  if (points.length > 0) {
    const at = points
      .map(([px, py]) => [el.flipH ? 1 - px : px, el.flipV ? 1 - py : py])
      .map(
        ([px, py]) => `${round(el.x + px * el.w)},${round(el.y + py * el.h)}`,
      )
      .join(" ");
    return `<polygon points="${at}"${paint} stroke-linejoin="round"/>`;
  }
  const image =
    el.type === "image" && el.src
      ? `<image href="${escapeXml(el.src)}" x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}" preserveAspectRatio="none"${el.opacity < 1 ? ` opacity="${Math.max(0, el.opacity)}"` : ""}${flipTransform(el)}/>`
      : "";
  const radius = el.type === "rect" && el.radius > 0 ? cornerRadius(el) : 0;
  const rect =
    el.type === "rect" || fill !== "none" || stroke
      ? `<rect x="${el.x}" y="${el.y}" width="${el.w}" height="${el.h}"${radius ? ` rx="${radius}"` : ""}${image ? ` fill="none"${stroke}` : paint}/>`
      : "";
  // The border goes over the picture.
  return image ? image + (stroke ? rect : "") : rect;
}

// A flipped picture is mirrored about its center.
function flipTransform(el: SlideElement): string {
  if (!el.flipH && !el.flipV) return "";
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  return ` transform="translate(${cx} ${cy}) scale(${el.flipH ? -1 : 1} ${el.flipV ? -1 : 1}) translate(${-cx} ${-cy})"`;
}

const ANCHORS = { left: "start", center: "middle", right: "end" };

function renderText(el: SlideElement): string {
  const { lines, lineHeight, step, align, valign } = layoutText(el);
  if (lines.length === 0) return "";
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
  const baseline = (i: number) =>
    round(top + i * lineHeight + el.fontSize * 0.9);
  const tspans = lines
    .map((line, i) => {
      const inline = align !== "left" && line.marker ? `${line.marker} ` : "";
      return `<tspan x="${round(x + line.indent)}" y="${baseline(i)}">${escapeXml(inline + line.text) || " "}</tspan>`;
    })
    .join("");
  const look =
    `font-family="${escapeXml(fontStack(el.font))}" font-size="${el.fontSize}" fill="${escapeXml(el.color)}"` +
    (el.bold ? ' font-weight="bold"' : "") +
    (el.italic ? ' font-style="italic"' : "");
  const decoration = [
    el.underline ? "underline" : "",
    el.strike ? "line-through" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const anchor = align === "left" ? "" : ` text-anchor="${ANCHORS[align]}"`;
  // Bullets hang to the left of the text, and aren't underlined.
  const markers =
    align === "left"
      ? lines
          .map((line, i) =>
            line.marker
              ? `<tspan x="${round(x + line.indent - step)}" y="${baseline(i)}">${escapeXml(line.marker)}</tspan>`
              : "",
          )
          .join("")
      : "";
  return (
    (markers ? `<text ${look}>${markers}</text>` : "") +
    `<text ${look}${decoration ? ` text-decoration="${decoration}"` : ""}${anchor}>${tspans}</text>`
  );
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
      const rotate = el.rotation
        ? ` transform="rotate(${el.rotation} ${el.x + el.w / 2} ${el.y + el.h / 2})"`
        : "";
      return `<g data-id="${escapeXml(el.id)}"${rotate}>${renderShape(el)}${renderText(el)}${outline}</g>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}" width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}"><rect width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}" fill="${escapeXml(slide.background)}"/>${body}</svg>`;
}
