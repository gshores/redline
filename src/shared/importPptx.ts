import JSZip from "jszip";
import {
  type Align,
  DEFAULT_BACKGROUND,
  type ElementType,
  type ListStyle,
  newId,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type SlideElement,
  type VAlign,
  withDefaults,
} from "./deck";
import type { AnimationStep } from "./animations";
import { slideAnimations } from "./animationXml";
import { slideTransition } from "./transitionXml";
import type { Transition } from "./transitions";
import { child, children, parseXml, type XmlNode } from "./xml";

const EMU_PER_PX = 9525;
const PT_PER_PX = 0.75;

interface ImportedSlide {
  background: string;
  notes: string;
  transition: Transition;
  animations: AnimationStep[];
  elements: SlideElement[];
}

interface ImportResult {
  slides: ImportedSlide[];
  // What Redline has no box for, by kind, with how many were left out.
  skipped: Record<string, number>;
}

// Stores a picture and gives back its src, or null if it can't be shown.
type SaveImage = (bytes: Uint8Array) => Promise<string | null>;

// One XML file in the .pptx, and where its relationship ids point.
interface Part {
  xml: XmlNode;
  rels: Map<string, string>;
}

interface Theme {
  colors: Record<string, string>;
  major: string;
  minor: string;
}

interface Context {
  zip: JSZip;
  theme: Theme;
  // Maps tx1, bg1 and the like to the theme's dk1, lt1 and so on.
  colorMap: Record<string, string>;
  textStyles: XmlNode | undefined;
  defaultTextStyle: XmlNode | undefined;
  layout: Part | undefined;
  master: Part | undefined;
  scale: number;
  offsetX: number;
  offsetY: number;
  saveImage: SaveImage;
  images: Map<string, Promise<string | null>>;
  skipped: Record<string, number>;
  // The box each of the slide's own shapes became, by the shape's id, so
  // its animations can find it.
  boxes: Map<string, string>;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Placement extends Box {
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

// Turns a box in a group's own coordinates into slide coordinates, in EMU.
type Transform = (box: Box) => Box;

function resolvePath(dir: string, target: string): string {
  const out: string[] = [];
  const path = target.startsWith("/") ? target.slice(1) : dir + target;
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part !== ".") out.push(part);
  }
  return out.join("/");
}

async function loadPart(zip: JSZip, path: string): Promise<Part | undefined> {
  const file = zip.file(path);
  if (!file) return undefined;
  const xml = parseXml(await file.async("string")).children[0];
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  const rels = new Map<string, string>();
  const relsFile = zip.file(`${dir}_rels/${path.slice(dir.length)}.rels`);
  if (relsFile) {
    const root = parseXml(await relsFile.async("string")).children[0];
    for (const rel of children(root, "Relationship"))
      if (rel.attrs.TargetMode !== "External")
        rels.set(rel.attrs.Id, resolvePath(dir, rel.attrs.Target));
  }
  return { xml, rels };
}

function relatedPath(part: Part | undefined, folder: string) {
  return [...(part?.rels.values() ?? [])].find((p) => p.includes(folder));
}

function readTheme(xml: XmlNode | undefined): Theme {
  const colors: Record<string, string> = {};
  for (const entry of child(xml, "a:themeElements", "a:clrScheme")?.children ??
    []) {
    const value = entry.children[0];
    const hex =
      value?.name === "a:sysClr" ? value.attrs.lastClr : value?.attrs.val;
    if (hex && /^[0-9a-fA-F]{6}$/.test(hex))
      colors[entry.name.replace("a:", "")] = hex;
  }
  const font = (kind: string) =>
    child(xml, "a:themeElements", "a:fontScheme", kind, "a:latin")?.attrs
      .typeface || "Arial";
  return { colors, major: font("a:majorFont"), minor: font("a:minorFont") };
}

function toRgb(hex: string) {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function toHex(rgb: number[]) {
  return rgb
    .map((v) =>
      Math.round(Math.max(0, Math.min(1, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
}

// Lightness changes, which themes use for their lighter and darker shades.
function changeLightness(rgb: number[], times: number, plus: number) {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  l = Math.max(0, Math.min(1, l * times + plus));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const sector = Math.floor((h + 6) % 6);
  const [r1, g1, b1] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][sector];
  return [r1 + m, g1 + m, b1 + m];
}

const PRESET_COLORS: Record<string, string> = {
  black: "000000",
  white: "ffffff",
  red: "ff0000",
  green: "008000",
  blue: "0000ff",
  yellow: "ffff00",
  gray: "808080",
};

// The color inside a fill or style element, as "#rrggbb", or null.
function colorIn(node: XmlNode | undefined, ctx: Context): string | null {
  const value = node?.children.find((c) =>
    ["a:srgbClr", "a:schemeClr", "a:sysClr", "a:prstClr"].includes(c.name),
  );
  if (!value) return null;
  let hex: string | undefined;
  if (value.name === "a:srgbClr") hex = value.attrs.val;
  else if (value.name === "a:sysClr") hex = value.attrs.lastClr;
  else if (value.name === "a:prstClr") hex = PRESET_COLORS[value.attrs.val];
  else {
    const name = value.attrs.val;
    hex = ctx.theme.colors[ctx.colorMap[name] ?? name];
  }
  if (!hex || !/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  let rgb = toRgb(hex);
  for (const mod of value.children) {
    const v = Number(mod.attrs.val) / 100000;
    if (!Number.isFinite(v)) continue;
    if (mod.name === "a:lumMod") rgb = changeLightness(rgb, v, 0);
    else if (mod.name === "a:lumOff") rgb = changeLightness(rgb, 1, v);
    else if (mod.name === "a:shade") rgb = rgb.map((c) => c * v);
    else if (mod.name === "a:tint") rgb = rgb.map((c) => c + (1 - c) * (1 - v));
  }
  return `#${toHex(rgb)}`;
}

// How solid a solid fill is, from 0 to 1.
function opacityIn(props: XmlNode | undefined): number {
  const color = child(props, "a:solidFill")?.children[0];
  const alpha = child(color, "a:alpha")?.attrs.val;
  return alpha === undefined
    ? 1
    : Math.max(0, Math.min(1, Number(alpha) / 100000));
}

// "none", a color, or undefined when these properties don't say.
function fillIn(props: XmlNode | undefined, ctx: Context): string | undefined {
  if (!props) return undefined;
  if (child(props, "a:noFill")) return "none";
  const solid = child(props, "a:solidFill");
  if (solid) return colorIn(solid, ctx) ?? undefined;
  const gradient = child(props, "a:gradFill", "a:gsLst", "a:gs");
  if (gradient) return colorIn(gradient, ctx) ?? undefined;
  // A tinted picture fill reads as its tint.
  const duotone = child(props, "a:blipFill", "a:blip", "a:duotone");
  if (duotone) return colorIn(duotone, ctx) ?? undefined;
  return undefined;
}

function placeholderOf(shape: XmlNode | undefined): XmlNode | undefined {
  const nv = shape?.children.find((c) => c.name.startsWith("p:nv"));
  return child(nv, "p:nvPr", "p:ph");
}

// Placeholder types that inherit from one another.
function placeholderKind(ph: XmlNode): string {
  const type = ph.attrs.type ?? "obj";
  if (type === "ctrTitle") return "title";
  if (type === "subTitle" || type === "obj") return "body";
  return type;
}

function findPlaceholder(part: Part | undefined, ph: XmlNode) {
  const shapes = (
    child(part?.xml, "p:cSld", "p:spTree")?.children ?? []
  ).filter((s) => placeholderOf(s));
  if (ph.attrs.idx !== undefined) {
    const byIndex = shapes.find(
      (s) => placeholderOf(s)!.attrs.idx === ph.attrs.idx,
    );
    if (byIndex) return byIndex;
  }
  const kind = placeholderKind(ph);
  return shapes.find((s) => placeholderKind(placeholderOf(s)!) === kind);
}

// The shape, then the layout and master placeholders it inherits from.
function inheritanceChain(
  shape: XmlNode,
  ctx: Context,
  from: "slide" | "layout" | "master",
) {
  const chain = [shape];
  const ph = placeholderOf(shape);
  if (!ph) return chain;
  if (from === "slide") {
    const onLayout = findPlaceholder(ctx.layout, ph);
    if (onLayout) chain.push(onLayout);
  }
  if (from !== "master") {
    const onMaster = findPlaceholder(
      ctx.master,
      placeholderOf(chain[chain.length - 1])!,
    );
    if (onMaster) chain.push(onMaster);
  }
  return chain;
}

function shapeProps(shape: XmlNode) {
  return shape.children.find((c) => c.name === "p:spPr");
}

function boxOf(chain: XmlNode[]): Placement | undefined {
  for (const shape of chain) {
    const xfrm = child(shapeProps(shape), "a:xfrm");
    const off = child(xfrm, "a:off");
    const ext = child(xfrm, "a:ext");
    // A missing or broken number would make the box NaN, so it counts as 0.
    const n = (node: XmlNode, key: string) => Number(node.attrs[key]) || 0;
    if (off && xfrm && ext)
      return {
        x: n(off, "x"),
        y: n(off, "y"),
        w: n(ext, "cx"),
        h: n(ext, "cy"),
        // In 60,000ths of a degree, and may be negative; Redline keeps 0-359.
        rotation: ((Math.round(n(xfrm, "rot") / 60000) % 360) + 360) % 360,
        flipH: xfrm.attrs.flipH === "1",
        flipV: xfrm.attrs.flipV === "1",
      };
  }
  return undefined;
}

// A box in slide px. Lines can be flat, so they may have no width or height.
function toPx(box: Box, ctx: Context, least = 1) {
  const px = (emu: number) => (emu / EMU_PER_PX) * ctx.scale;
  return {
    x: Math.round(px(box.x) + ctx.offsetX),
    y: Math.round(px(box.y) + ctx.offsetY),
    w: Math.max(least, Math.round(px(box.w))),
    h: Math.max(least, Math.round(px(box.h))),
  };
}

function place(
  placement: Placement,
  transform: Transform,
  ctx: Context,
  least = 1,
) {
  return {
    ...toPx(transform(placement), ctx, least),
    rotation: placement.rotation,
    flipH: placement.flipH,
    flipV: placement.flipV,
  };
}

function strokeOf(shape: XmlNode, ctx: Context) {
  const line = child(shapeProps(shape), "a:ln");
  const width = line?.attrs.w
    ? Math.max(1, Math.round((Number(line.attrs.w) / EMU_PER_PX) * ctx.scale))
    : 1;
  const none = { stroke: "none", strokeWidth: 2 };
  if (line && child(line, "a:noFill")) return none;
  const color =
    colorIn(child(line, "a:solidFill"), ctx) ??
    (Number(child(shape, "p:style", "a:lnRef")?.attrs.idx) > 0
      ? colorIn(child(shape, "p:style", "a:lnRef"), ctx)
      : null);
  return color ? { stroke: color, strokeWidth: width } : none;
}

function typeface(name: string | undefined, ctx: Context): string | undefined {
  if (!name) return undefined;
  if (name.startsWith("+mj")) return ctx.theme.major;
  if (name.startsWith("+mn")) return ctx.theme.minor;
  return name;
}

const ALIGN: Record<string, Align> = { l: "left", ctr: "center", r: "right" };
const VALIGN: Record<string, VAlign> = { t: "top", ctr: "middle", b: "bottom" };

// An equation as plain text, from the characters in it.
function mathText(node: XmlNode): string {
  if (node.name === "m:t") return node.text;
  return node.children.map(mathText).join("");
}

// The text in a shape. A box has one look, so it takes the one that most of
// its text has: a list under a small bold heading reads as the list.
function textOf(chain: XmlNode[], ctx: Context) {
  const shape = chain[0];
  const body = child(shape, "p:txBody");
  const ph = placeholderOf(shape) ?? placeholderOf(chain[chain.length - 1]);
  // Dates, footers and slide numbers use the "other" style, like plain shapes.
  const kind = ph ? placeholderKind(ph) : "other";
  const styleName =
    kind === "title"
      ? "p:titleStyle"
      : kind === "body"
        ? "p:bodyStyle"
        : "p:otherStyle";
  const lines: string[] = [];
  // Each look, as JSON, with how many characters have it.
  const looks = new Map<string, number>();
  const lists = { none: 0, bullet: 0, number: 0 };
  for (const paragraph of children(body, "a:p")) {
    const pPr = child(paragraph, "a:pPr");
    const depth = Math.min(8, Number(pPr?.attrs.lvl ?? 0) || 0);
    const level = `a:lvl${depth + 1}pPr`;
    const styles = [
      ...chain.map((s) => child(s, "p:txBody", "a:lstStyle", level)),
      child(ctx.textStyles, styleName, level),
      child(ctx.defaultTextStyle, level),
    ].filter((s): s is XmlNode => s !== undefined);
    const run = paragraph.children.find((c) => c.name === "a:r");
    const runProps = child(run, "a:rPr");
    const prop = (name: string) =>
      runProps?.attrs[name] ??
      styles.map((s) => child(s, "a:defRPr")?.attrs[name]).find((v) => v);
    const raw = paragraph.children
      .map((c) =>
        c.name === "a:r" || c.name === "a:fld"
          ? (child(c, "a:t")?.text ?? "")
          : c.name === "a:br"
            ? "\n"
            : c.name === "a14:m"
              ? mathText(c)
              : "",
      )
      .join("");
    let list: ListStyle = "none";
    for (const style of [pPr, ...styles]) {
      if (child(style, "a:buNone")) break;
      if (child(style, "a:buChar")) list = "bullet";
      if (child(style, "a:buAutoNum")) list = "number";
      if (list !== "none") break;
    }
    // A line break inside a list item would start a new item here, with its
    // own bullet and at the top level. Redline's export breaks every wrapped
    // line, so the item is joined back up and wraps again where it did.
    const joined =
      list === "none" ? raw : raw.replace(/[ \t]*\n[ \t]*/g, " ").trim();
    const text = prop("cap") === "all" ? joined.toUpperCase() : joined;
    lines.push(list === "none" ? text : "\t".repeat(depth) + text);
    if (!text.trim()) continue;
    lists[list] += text.length;

    const fontScale =
      Number(child(body, "a:bodyPr", "a:normAutofit")?.attrs.fontScale ?? 1e5) /
      1e5;
    const points = (Number(prop("sz") ?? 1800) / 100) * fontScale;
    const color =
      colorIn(child(runProps, "a:solidFill"), ctx) ??
      colorIn(child(shape, "p:style", "a:fontRef"), ctx) ??
      styles
        .map((s) => colorIn(child(s, "a:defRPr", "a:solidFill"), ctx))
        .find((c) => c) ??
      `#${(ctx.theme.colors[ctx.colorMap.tx1 ?? "dk1"] ?? "000000").toLowerCase()}`;
    const font =
      typeface(child(runProps, "a:latin")?.attrs.typeface, ctx) ??
      styles
        .map((s) =>
          typeface(child(s, "a:defRPr", "a:latin")?.attrs.typeface, ctx),
        )
        .find((f) => f) ??
      ctx.theme.minor;
    const align =
      [pPr, ...styles].map((s) => s?.attrs.algn).find((a) => a) ?? "l";
    const spacing = [pPr, ...styles]
      .map((s) => child(s, "a:lnSpc", "a:spcPct")?.attrs.val)
      .find((v) => v);
    const look = JSON.stringify({
      fontSize: Math.max(1, Math.round((points / PT_PER_PX) * ctx.scale)),
      color,
      font,
      bold: prop("b") === "1" || prop("b") === "true",
      italic: prop("i") === "1" || prop("i") === "true",
      underline: !!prop("u") && prop("u") !== "none",
      strike: !!prop("strike") && prop("strike") !== "noStrike",
      align: ALIGN[align] ?? "left",
      lineSpacing: spacing ? Math.round(Number(spacing) / 1000) / 100 : 1,
    });
    looks.set(look, (looks.get(look) ?? 0) + text.length);
  }
  const [look] = [...looks].reduce(
    (best, entry) => (entry[1] > best[1] ? entry : best),
    ["{}", 0],
  );
  const anchor = chain
    .map((s) => child(s, "p:txBody", "a:bodyPr")?.attrs.anchor)
    .find((a) => a);
  // A box is a list when most of its text has bullets or numbers.
  const list = (Object.keys(lists) as ListStyle[]).reduce((best, kind) =>
    lists[kind] > lists[best] ? kind : best,
  );
  return {
    text: (list === "none" ? lines.map((l) => l.replace(/^\t+/, "")) : lines)
      .join("\n")
      .replace(/\n+$/, ""),
    look: {
      ...(JSON.parse(look) as Partial<SlideElement>),
      list,
      valign: VALIGN[anchor ?? "t"] ?? "top",
    },
  };
}

// PowerPoint's preset shapes that Redline has, by its names for them.
const PRESETS: Record<string, ElementType> = {
  ellipse: "ellipse",
  triangle: "triangle",
  diamond: "diamond",
  hexagon: "hexagon",
  rightArrow: "blockArrow",
  chevron: "chevron",
  star5: "star",
};

// Lines and connectors, which Redline draws as straight lines.
function isLinePreset(prst: string | undefined): boolean {
  return (
    prst !== undefined &&
    /^(line|straightConnector|bentConnector|curvedConnector)/.test(prst)
  );
}

function lineElement(
  shape: XmlNode,
  transform: Transform,
  ctx: Context,
): SlideElement | null {
  const placement = boxOf([shape]);
  if (!placement) return null;
  const { stroke, strokeWidth } = strokeOf(shape, ctx);
  if (stroke === "none") return null;
  const ln = child(shapeProps(shape), "a:ln");
  const head = (name: string) => {
    const type = child(ln, name)?.attrs.type;
    return type !== undefined && type !== "none";
  };
  // Redline's arrow points to the end, so an arrow at the start is the line
  // turned around.
  const backwards = head("a:headEnd") && !head("a:tailEnd");
  const at = place(placement, transform, ctx, 0);
  return withDefaults({
    id: newId(),
    type: head("a:headEnd") || head("a:tailEnd") ? "arrow" : "line",
    ...at,
    flipH: backwards ? !at.flipH : at.flipH,
    flipV: backwards ? !at.flipV : at.flipV,
    stroke,
    strokeWidth,
  });
}

function shapeElement(
  shape: XmlNode,
  transform: Transform,
  ctx: Context,
  from: "slide" | "layout" | "master",
): SlideElement | null {
  const chain = inheritanceChain(shape, ctx, from);
  const box = boxOf(chain);
  if (!box) return null;
  const preset = chain
    .map((s) => child(shapeProps(s), "a:prstGeom")?.attrs.prst)
    .find((p) => p);
  if (isLinePreset(preset)) return lineElement(shape, transform, ctx);
  const isTextBox =
    child(shape, "p:nvSpPr", "p:cNvSpPr")?.attrs.txBox === "1" ||
    placeholderOf(shape) !== undefined;
  const geometry = chain
    .map((s) => child(shapeProps(s), "a:prstGeom"))
    .find((g) => g);
  const fillRef = child(shape, "p:style", "a:fillRef");
  const fill =
    chain.map((s) => fillIn(shapeProps(s), ctx)).find((f) => f) ??
    (Number(fillRef?.attrs.idx) > 0 ? colorIn(fillRef, ctx) : null) ??
    "none";
  const { stroke, strokeWidth } = strokeOf(shape, ctx);
  const { text, look } = textOf(chain, ctx);
  const type: ElementType =
    isTextBox || (fill === "none" && stroke === "none")
      ? preset === "ellipse"
        ? "ellipse"
        : "text"
      : (PRESETS[preset ?? ""] ?? "rect");
  if (type === "text" && !text.trim() && fill === "none" && stroke === "none")
    return null;
  const size = place(box, transform, ctx);
  const adjust = child(geometry, "a:avLst", "a:gd")?.attrs.fmla;
  const radius =
    geometry?.attrs.prst === "roundRect"
      ? Math.round(
          (Math.min(size.w, size.h) *
            Number(adjust?.replace("val ", "") ?? 16667)) /
            100000,
        )
      : 0;
  return withDefaults({
    id: newId(),
    type,
    ...size,
    text,
    fill,
    stroke,
    strokeWidth,
    radius,
    opacity: chain.map((s) => opacityIn(shapeProps(s))).find((o) => o < 1),
    ...look,
  });
}

async function pictureElement(
  picture: XmlNode,
  part: Part,
  transform: Transform,
  ctx: Context,
  from: "slide" | "layout" | "master",
): Promise<SlideElement | null> {
  const chain = inheritanceChain(picture, ctx, from);
  const box = boxOf(chain);
  const embed = child(picture, "p:blipFill", "a:blip")?.attrs["r:embed"];
  const path = embed ? part.rels.get(embed) : undefined;
  const file = path ? ctx.zip.file(path) : null;
  if (!box || !path || !file) return null;
  if (!ctx.images.has(path))
    ctx.images.set(
      path,
      file.async("uint8array").then((bytes) => ctx.saveImage(bytes)),
    );
  const src = await ctx.images.get(path)!;
  if (!src) {
    ctx.skipped.picture = (ctx.skipped.picture ?? 0) + 1;
    return null;
  }
  const alpha = child(picture, "p:blipFill", "a:blip", "a:alphaModFix")?.attrs
    .amt;
  return withDefaults({
    id: newId(),
    type: "image",
    ...place(box, transform, ctx),
    src,
    opacity: alpha === undefined ? 1 : Number(alpha) / 100000,
    ...strokeOf(picture, ctx),
  });
}

// Newer content, like equations, comes wrapped with a plainer fallback for
// older readers. Take the newer one, which keeps the text.
function unwrap(nodes: XmlNode[]): XmlNode[] {
  return nodes.flatMap((node) =>
    node.name === "mc:AlternateContent"
      ? unwrap(
          (child(node, "mc:Choice") ?? child(node, "mc:Fallback"))?.children ??
            [],
        )
      : [node],
  );
}

// PowerPoint's Morph pairs boxes named "!!something" on neighboring slides,
// so those names are kept.
function morphName(node: XmlNode): string {
  const props = node.children.find((c) => c.name.startsWith("p:nv"));
  const name = child(props, "p:cNvPr")?.attrs.name ?? "";
  return name.startsWith("!!") ? name.slice(2) : "";
}

async function shapesIn(
  tree: XmlNode | undefined,
  part: Part,
  transform: Transform,
  ctx: Context,
  from: "slide" | "layout" | "master",
): Promise<SlideElement[]> {
  const out: SlideElement[] = [];
  for (const node of unwrap(tree?.children ?? [])) {
    // Layout and master placeholders only show through slides that use them.
    if (from !== "slide" && placeholderOf(node)) continue;
    const add = (el: SlideElement | null) => {
      if (!el) return;
      if (from !== "slide") return out.push(el);
      out.push({ ...el, name: morphName(node) });
      const props = node.children.find((c) => c.name.startsWith("p:nv"));
      const id = child(props, "p:cNvPr")?.attrs.id;
      if (id) ctx.boxes.set(id, el.id);
    };
    if (node.name === "p:sp") {
      add(shapeElement(node, transform, ctx, from));
    } else if (node.name === "p:pic") {
      add(await pictureElement(node, part, transform, ctx, from));
    } else if (node.name === "p:grpSp") {
      const xfrm = child(node, "p:grpSpPr", "a:xfrm");
      const n = (name: string, key: string) =>
        Number(child(xfrm, name)?.attrs[key] ?? 0);
      const sx = n("a:chExt", "cx") ? n("a:ext", "cx") / n("a:chExt", "cx") : 1;
      const sy = n("a:chExt", "cy") ? n("a:ext", "cy") / n("a:chExt", "cy") : 1;
      const inner: Transform = (b) =>
        transform({
          x: n("a:off", "x") + (b.x - n("a:chOff", "x")) * sx,
          y: n("a:off", "y") + (b.y - n("a:chOff", "y")) * sy,
          w: b.w * sx,
          h: b.h * sy,
        });
      out.push(...(await shapesIn(node, part, inner, ctx, from)));
    } else if (node.name === "p:cxnSp") {
      add(lineElement(node, transform, ctx));
    } else if (node.name === "p:graphicFrame") {
      ctx.skipped["table or chart"] = (ctx.skipped["table or chart"] ?? 0) + 1;
    }
  }
  return out;
}

function backgroundOf(part: Part | undefined, ctx: Context) {
  const bg = child(part?.xml, "p:cSld", "p:bg");
  const fill = child(bg, "p:bgPr")
    ? fillIn(child(bg, "p:bgPr"), ctx)
    : colorIn(child(bg, "p:bgRef"), ctx);
  return fill && fill !== "none" ? fill : undefined;
}

async function notesOf(slide: Part, zip: JSZip): Promise<string> {
  const path = relatedPath(slide, "notesSlides/");
  const notes = path ? await loadPart(zip, path) : undefined;
  const body = children(child(notes?.xml, "p:cSld", "p:spTree"), "p:sp").find(
    (s) => placeholderOf(s)?.attrs.type === "body",
  );
  return children(child(body, "p:txBody"), "a:p")
    .map((p) =>
      p.children
        .map((c) =>
          c.name === "a:r"
            ? (child(c, "a:t")?.text ?? "")
            : c.name === "a:br"
              ? "\n"
              : "",
        )
        .join(""),
    )
    .join("\n")
    .replace(/\r\n?/g, "\n")
    .trim();
}

// Reads the slides of a .pptx file into Redline slides. Text, shapes, lines,
// pictures, colors, fonts, notes, transitions and animations come across;
// tables and charts don't.
export async function readPptx(
  data: ArrayBuffer | Uint8Array,
  saveImage: SaveImage,
): Promise<ImportResult> {
  const zip = await JSZip.loadAsync(data);
  const presentation = await loadPart(zip, "ppt/presentation.xml");
  if (!presentation) throw new Error("This isn't a PowerPoint file.");
  const size = child(presentation.xml, "p:sldSz");
  const width = Number(size?.attrs.cx ?? 12192000) / EMU_PER_PX;
  const height = Number(size?.attrs.cy ?? 6858000) / EMU_PER_PX;
  const scale = Math.min(SLIDE_WIDTH / width, SLIDE_HEIGHT / height);
  const skipped: Record<string, number> = {};
  const images = new Map<string, Promise<string | null>>();
  const slides: ImportedSlide[] = [];

  for (const id of children(child(presentation.xml, "p:sldIdLst"), "p:sldId")) {
    const path = presentation.rels.get(id.attrs["r:id"]);
    const slide = path ? await loadPart(zip, path) : undefined;
    if (!slide) continue;
    const layoutPath = relatedPath(slide, "slideLayouts/");
    const layout = layoutPath ? await loadPart(zip, layoutPath) : undefined;
    const masterPath = relatedPath(layout, "slideMasters/");
    const master = masterPath ? await loadPart(zip, masterPath) : undefined;
    const themePath = relatedPath(master, "theme/");
    const theme = themePath ? await loadPart(zip, themePath) : undefined;
    const ctx: Context = {
      zip,
      theme: readTheme(theme?.xml),
      colorMap: child(master?.xml, "p:clrMap")?.attrs ?? {},
      textStyles: child(master?.xml, "p:txStyles"),
      defaultTextStyle: child(presentation.xml, "p:defaultTextStyle"),
      layout,
      master,
      scale,
      offsetX: (SLIDE_WIDTH - width * scale) / 2,
      offsetY: (SLIDE_HEIGHT - height * scale) / 2,
      saveImage,
      images,
      skipped,
      boxes: new Map(),
    };
    const same: Transform = (box) => box;
    const tree = (part: Part | undefined) =>
      child(part?.xml, "p:cSld", "p:spTree");
    const elements: SlideElement[] = [];
    const showLayout = slide.xml.attrs.showMasterSp !== "0";
    const showMaster = showLayout && layout?.xml.attrs.showMasterSp !== "0";
    if (master && showMaster)
      elements.push(
        ...(await shapesIn(tree(master), master, same, ctx, "master")),
      );
    if (layout && showLayout)
      elements.push(
        ...(await shapesIn(tree(layout), layout, same, ctx, "layout")),
      );
    elements.push(...(await shapesIn(tree(slide), slide, same, ctx, "slide")));
    const timing = slideAnimations(slide.xml, ctx.boxes);
    if (timing.skipped)
      skipped.animation = (skipped.animation ?? 0) + timing.skipped;
    slides.push({
      background:
        backgroundOf(slide, ctx) ??
        backgroundOf(layout, ctx) ??
        backgroundOf(master, ctx) ??
        DEFAULT_BACKGROUND,
      notes: await notesOf(slide, zip),
      transition: slideTransition(slide.xml),
      animations: timing.animations,
      elements,
    });
  }
  return { slides, skipped };
}
