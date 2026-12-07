import type { Motion, PartMotion } from "./motion";
import {
  isLine,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
} from "./deck";

import { DIGITS, RANGES, UNITS, WIDTHS } from "./fontWidths";

// Line pitch, as a share of the font size, before the box's line spacing.
export const LINE_HEIGHT = 1.2;
// Space between a box's edges and its text, in px, on every side.
export const TEXT_PADDING = 8;
// How far each list level indents, and the gap a bullet sits in, as a share
// of the font size.
export const LIST_INDENT = 1.5;
// How far a line's baseline is below the top of the line, as a share of the
// font size.
export const BASELINE = 0.9;

// The open font whose widths each font is measured with, how much wider the
// font is than that (regular, bold, italic, bold italic), and what browsers
// draw when they don't have it. The first fonts have exactly the same widths
// as their open font; the rest are stand-ins scaled to the font's average
// width, so their lines can be a few percent off. scripts/font-widths.ts
// says where the widths and scales come from.
interface Metrics {
  family: string;
  scale: number[];
  fallback: string;
}
const SANS = "Arial, 'Liberation Sans', sans-serif";
const SERIF = "'Times New Roman', 'Liberation Serif', serif";
const MONO = "'Courier New', 'Liberation Mono', monospace";
const same = (family: string, fallback: string): Metrics => ({
  family,
  scale: [1, 1, 1, 1],
  fallback,
});
const ARIAL = same("Liberation Sans", SANS);
const TIMES = same("Liberation Serif", SERIF);
const COURIER = same("Liberation Mono", MONO);
const CALIBRI = same("Carlito", "Carlito, sans-serif");
const CAMBRIA = same("Caladea", "Caladea, serif");
const METRICS: Record<string, Metrics> = {
  arial: ARIAL,
  helvetica: ARIAL,
  arimo: ARIAL,
  "liberation sans": ARIAL,
  "times new roman": TIMES,
  times: TIMES,
  tinos: TIMES,
  "liberation serif": TIMES,
  "courier new": COURIER,
  courier: COURIER,
  cousine: COURIER,
  "liberation mono": COURIER,
  calibri: CALIBRI,
  carlito: CALIBRI,
  cambria: CAMBRIA,
  caladea: CAMBRIA,
  "dejavu sans": same("DejaVu Sans", "sans-serif"),
  "arial narrow": {
    family: "Liberation Sans",
    scale: [0.82, 0.82, 0.82, 0.82],
    fallback: "'Liberation Sans Narrow', sans-serif",
  },
  verdana: {
    family: "DejaVu Sans",
    scale: [1.012, 0.996, 1.012, 0.996],
    fallback: "'DejaVu Sans', sans-serif",
  },
  tahoma: {
    family: "Liberation Sans",
    scale: [0.986, 1.053, 0.986, 1.053],
    fallback: SANS,
  },
  "segoe ui": {
    family: "Liberation Sans",
    scale: [0.975, 0.986, 0.954, 0.978],
    fallback: SANS,
  },
  "trebuchet ms": {
    family: "Liberation Sans",
    scale: [0.989, 0.982, 0.998, 0.996],
    fallback: SANS,
  },
  impact: {
    family: "Liberation Sans",
    scale: [0.868, 0.82, 0.868, 0.82],
    fallback: SANS,
  },
  georgia: {
    family: "Liberation Serif",
    scale: [1.078, 1.168, 1.102, 1.233],
    fallback: SERIF,
  },
  garamond: {
    family: "Liberation Serif",
    scale: [0.974, 0.983, 0.867, 0.843],
    fallback: SERIF,
  },
  consolas: {
    family: "Liberation Mono",
    scale: [0.916, 0.916, 0.916, 0.916],
    fallback: MONO,
  },
};

// Fonts Redline doesn't know are measured as Arial, which browsers fall back
// to for them.
const metricsOf = (font: string) =>
  METRICS[fontName(font).toLowerCase()] ?? ARIAL;

// The tables as em widths, by slot; SLOTS gives each character's slot. Each
// font's table is decoded on first use.
const SLOTS = new Map<number, number>();
RANGES.forEach(([from, to]) => {
  for (let code = from; code <= to; code++) SLOTS.set(code, SLOTS.size);
});
const ASCII_SLOTS = Int16Array.from({ length: 128 }, (_, c) =>
  SLOTS.has(c) ? SLOTS.get(c)! : -1,
);
const tables = new Map<string, Float64Array[]>();

function tableOf(family: string, style: number): Float64Array {
  if (!tables.has(family)) tables.set(family, []);
  const styles = tables.get(family)!;
  let table = styles[style];
  if (!table) {
    const data = WIDTHS[family][style];
    table = Float64Array.from(
      { length: data.length / 2 },
      (_, i) =>
        (DIGITS.indexOf(data[2 * i]) * 64 + DIGITS.indexOf(data[2 * i + 1])) /
        UNITS,
    );
    styles[style] = table;
  }
  return table;
}

// How wide text is in a font, in px. Each character is as wide as the font
// says (its advance width); kerning and ligatures are left out, and the
// editor draws text without them too. A character the tables don't have is
// as wide as an "n", or 1 em for Chinese, Japanese and Korean.
export function textWidth(
  text: string,
  font: string,
  fontSize: number,
  bold = false,
  italic = false,
): number {
  return measurer(font, fontSize, bold, italic)(text);
}

// Measures text, or the part of it from `from` up to `to`.
type Measure = (text: string, from?: number, to?: number) => number;

// textWidth for one font, size and style, looked up once: a box measures
// many pieces of text.
function measurer(
  font: string,
  fontSize: number,
  bold: boolean,
  italic: boolean,
): Measure {
  const metrics = metricsOf(font);
  const style = (bold ? 1 : 0) + (italic ? 2 : 0);
  const table = tableOf(metrics.family, style);
  const other = table[ASCII_SLOTS[110]];
  const px = fontSize * metrics.scale[style];
  return (text, from = 0, to = text.length) => {
    let em = 0;
    for (let i = from; i < to; i++) {
      const code = text.charCodeAt(i);
      const slot = code < 128 ? ASCII_SLOTS[code] : (SLOTS.get(code) ?? -1);
      if (slot >= 0 && table[slot] > 0) em += table[slot];
      // The second half of a surrogate pair was counted with the first.
      else if (code >= 0xdc00 && code <= 0xdfff) continue;
      else if (code === 9) em += table[0];
      else
        em += code >= 0x2e80 || (code >= 0xd800 && code < 0xdc00) ? 1 : other;
    }
    return em * px;
  };
}

export interface RenderOptions {
  // Outline these boxes in the given color (for agent proposals and changes
  // between versions).
  highlights?: Record<string, string>;
  // How animated boxes look at one moment of the slide's animations.
  motion?: Motion;
}

// Where a line may break: after spaces (which stay at the end of the line
// and take no room there), after a hyphen or dash between two other
// characters, as in "well-known" or "2020-21", and on either side of a
// Chinese, Japanese or Korean character, which are written without spaces.
// That is where Chrome breaks them in the box people type in.
function breakAfter(text: string, i: number): boolean {
  const code = text.charCodeAt(i);
  if (code === 32) return text.charCodeAt(i + 1) !== 32;
  if (i === text.length - 1) return false;
  const next = text.charCodeAt(i + 1);
  if (isIdeograph(code) || isIdeograph(next))
    return !isSpace(next) && !isWidePunctuation(next);
  if (!isDash(code) || i === 0) return false;
  return !isSpace(text.charCodeAt(i - 1)) && !isSpace(next) && !isDash(next);
}

const isDash = (code: number) =>
  code === 45 || code === 0x2013 || code === 0x2014;
const isSpace = (code: number) => code === 32 || code === 9;
// Kana, Chinese characters and Hangul syllables.
const isIdeograph = (code: number) =>
  (code >= 0x3040 && code <= 0x30ff) ||
  (code >= 0x3400 && code <= 0x9fff) ||
  (code >= 0xac00 && code <= 0xd7af) ||
  (code >= 0xf900 && code <= 0xfaff);
// "。", "、", "」" and the like, which never start a line.
const isWidePunctuation = (code: number) =>
  (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef);

// A paragraph's lines, each as wide as `width` at most: as many words on a
// line as fit, and a word too wide for a line of its own broken between
// letters. Without kerning, a line is as wide as its pieces added up, so it
// keeps a running width rather than measuring lines again.
function wrapParagraph(paragraph: string, width: number, measure: Measure) {
  const lines: { text: string; width: number }[] = [];
  let lineStart = 0;
  let lineWidth = 0;
  // How wide the line is without the spaces at its end.
  let drawnWidth = 0;
  const breakAt = (i: number) => {
    // Only spaces hang at a line's end; a tab or no-break space is drawn.
    // Counted back by hand: / +$/ takes time squared in a long run of
    // spaces mid-line, long enough to stall the server.
    let end = i;
    while (end > lineStart && paragraph.charCodeAt(end - 1) === 32) end--;
    lines.push({ text: paragraph.slice(lineStart, end), width: drawnWidth });
    lineStart = i;
    lineWidth = drawnWidth = 0;
  };
  // Each piece runs from start to i: a word, then the spaces after it.
  let start = 0;
  for (let i = 0; i < paragraph.length; i++) {
    if (i < paragraph.length - 1 && !breakAfter(paragraph, i)) continue;
    let wordEnd = i + 1;
    while (wordEnd > start && paragraph.charCodeAt(wordEnd - 1) === 32)
      wordEnd--;
    const wordWidth = measure(paragraph, start, wordEnd);
    // Spaces a paragraph starts with count as the line's start, so a word
    // after them moves down whole rather than breaking between letters.
    if (start > lineStart && lineWidth + wordWidth > width) breakAt(start);
    if (start === lineStart && lineWidth + wordWidth > width) {
      for (let k = start; k < wordEnd;) {
        // Keep the two halves of a surrogate pair together.
        const code = paragraph.charCodeAt(k);
        const next = code >= 0xd800 && code < 0xdc00 ? k + 2 : k + 1;
        const charWidth = measure(paragraph, k, next);
        if (k > lineStart && lineWidth + charWidth > width) breakAt(k);
        lineWidth = drawnWidth = lineWidth + charWidth;
        k = next;
      }
    } else if (wordEnd > start) {
      lineWidth = drawnWidth = lineWidth + wordWidth;
    }
    lineWidth += measure(paragraph, wordEnd, i + 1);
    start = i + 1;
  }
  breakAt(paragraph.length);
  return lines;
}

// A box's text as paragraphs. In a list, each leading tab is one level in.
function paragraphsOf(el: SlideElement) {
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
  // How wide the line is drawn, in px, with its bullet or number when that
  // sits in the line.
  width: number;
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
  const measure = measurer(el.font, el.fontSize, el.bold, el.italic);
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
      const inline = el.align === "left" || !mark ? "" : `${mark} `;
      const width = el.w - 2 * TEXT_PADDING - indent;
      // A bullet in the line takes room from every line of its paragraph,
      // not just the first: simpler, and never too little.
      const inlineWidth = measure(inline);
      wrapParagraph(text, width - inlineWidth, measure).forEach((line, i) =>
        lines.push({
          text: line.text,
          width: line.width + (i === 0 ? inlineWidth : 0),
          indent,
          marker: i === 0 ? mark : "",
          starts: i === 0,
          level,
        }),
      );
    }
  }
  return {
    lines,
    lineHeight,
    // How tall the lines are together, without the padding.
    height: lines.length * lineHeight,
    step,
    align: el.align,
    valign: el.valign,
  };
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

function fontName(font: string): string {
  return font.replace(/["'<>&;]/g, "").trim() || "Arial";
}

// The font a box asks for, then, for viewers that don't have it, fonts as
// wide as the ones its text is measured with, so lines still fit.
export function fontStack(font: string): string {
  return `'${fontName(font)}', ${metricsOf(font).fallback}`;
}

// Browsers kern and join some letter pairs by default; the widths text is
// measured with don't, so the editor turns both off.
const TEXT_STYLE = "font-kerning:none;font-variant-ligatures:none";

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

// Draws the box's text, or only paragraph `only` of it.
function renderText(el: SlideElement, only?: number): string {
  const layout = layoutText(el);
  const { lineHeight, height, step, align, valign } = layout;
  let paragraph = -1;
  const lines = layout.lines
    .map((line, i) => ({ ...line, i, paragraph: (paragraph += +line.starts) }))
    .filter((line) => only === undefined || line.paragraph === only);
  if (lines.length === 0) return "";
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
    round(top + i * lineHeight + el.fontSize * BASELINE);
  const tspans = lines
    .map((line) => {
      const inline = align !== "left" && line.marker ? `${line.marker} ` : "";
      return `<tspan x="${round(x + line.indent)}" y="${baseline(line.i)}">${escapeXml(inline + line.text) || " "}</tspan>`;
    })
    .join("");
  const look =
    // Spaces are drawn as typed, as they are measured.
    `xml:space="preserve" style="${TEXT_STYLE}" font-family="${escapeXml(fontStack(el.font))}" font-size="${el.fontSize}" fill="${escapeXml(el.color)}"` +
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
          .map((line) =>
            line.marker
              ? `<tspan x="${round(x + line.indent - step)}" y="${baseline(line.i)}">${escapeXml(line.marker)}</tspan>`
              : "",
          )
          .join("")
      : "";
  return (
    (markers ? `<text ${look}>${markers}</text>` : "") +
    `<text ${look}${decoration ? ` text-decoration="${decoration}"` : ""}${anchor}>${tspans}</text>`
  );
}

// "#rrggbb" `amount` of the way to `to`; anything else stays as it is.
function blend(color: string, to: string, amount: number): string {
  const rgb = (c: string) =>
    /^#[0-9a-f]{6}$/i.test(c)
      ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
      : null;
  const [a, b] = [rgb(color), rgb(to)];
  if (!a || !b) return color;
  const mix = a.map((v, i) => Math.round(v + (b[i] - v) * amount));
  return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

// A box with its fill, border and text tinted, as a color pulse does.
function tinted(el: SlideElement, tint: PartMotion["tint"]): SlideElement {
  if (!tint || tint.amount <= 0) return el;
  const to = (c: string) => blend(c, tint.color, tint.amount);
  return {
    ...el,
    fill: to(el.fill),
    color: to(el.color),
    stroke: to(el.stroke),
  };
}

export function renderSlideSvg(
  slide: Slide,
  options: RenderOptions = {},
): string {
  let clips = 0;
  // A part of an animated box as it is at this moment.
  const moved = (m: PartMotion | undefined, content: string) => {
    if (!m) return content;
    if (m.hidden || !content) return "";
    let out = content;
    if (m.clip) {
      const id = `rl-clip-${clips++}`;
      out = `<clipPath id="${id}"><path d="${m.clip}" clip-rule="evenodd"/></clipPath><g clip-path="url(#${id})">${out}</g>`;
    }
    const opacity =
      m.opacity < 1 ? ` opacity="${Math.round(m.opacity * 1000) / 1000}"` : "";
    const transform = m.transform ? ` transform="${m.transform}"` : "";
    return opacity || transform || m.clip
      ? `<g${opacity}${transform}>${out}</g>`
      : out;
  };
  const body = slide.elements
    .map((el) => {
      const m = options.motion?.[el.id];
      const highlight = options.highlights?.[el.id];
      const outline = highlight
        ? `<rect x="${el.x - 3}" y="${el.y - 3}" width="${el.w + 6}" height="${el.h + 6}" fill="none" stroke="${escapeXml(highlight)}" stroke-width="3" stroke-dasharray="8 4"/>`
        : "";
      const rotate = el.rotation
        ? ` transform="rotate(${el.rotation} ${el.x + el.w / 2} ${el.y + el.h / 2})"`
        : "";
      const look = (part?: PartMotion) => tinted(el, m?.box.tint ?? part?.tint);
      const inner = m?.paragraphs
        ? moved(m.shape, renderShape(look(m.shape))) +
          m.paragraphs.map((p, k) => moved(p, renderText(look(p), k))).join("")
        : renderShape(look()) + renderText(look());
      return moved(
        m?.box,
        `<g data-id="${escapeXml(el.id)}"${rotate}>${inner}${outline}</g>`,
      );
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SLIDE_WIDTH} ${SLIDE_HEIGHT}" width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}"><rect width="${SLIDE_WIDTH}" height="${SLIDE_HEIGHT}" fill="${escapeXml(slide.background)}"/>${body}</svg>`;
}
