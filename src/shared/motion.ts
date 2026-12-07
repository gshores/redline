import {
  type AnimationStep,
  EFFECTS,
  ENTRANCE_OF,
  type Part,
  PULSE_COLOR,
  timeline,
} from "./animations";
import { SLIDE_HEIGHT as H, SLIDE_WIDTH as W, type Slide } from "./deck";
import { BASELINE, layoutText, TEXT_PADDING } from "./render";

// How each animated box looks at one moment, for renderSlideSvg to draw.
// These are Redline's renditions of PowerPoint's effects, from the
// behaviors PowerPoint writes for each (see animationXml.ts); the exported
// file names the effect, and PowerPoint plays its own.

export interface PartMotion {
  hidden: boolean;
  opacity: number;
  // An SVG transform, about the part's own center.
  transform: string;
  // An SVG path in slide px the part is clipped to, filled even-odd.
  clip?: string;
  // Fill and text blend this far toward this color.
  tint?: { color: string; amount: number };
}

export interface BoxMotion {
  box: PartMotion;
  // When a step goes by paragraph: the box's shape, which comes with the
  // first paragraph, and each paragraph of its text.
  shape?: PartMotion;
  paragraphs?: PartMotion[];
}

export type Motion = Record<string, BoxMotion>;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// What one part does to its box at one moment.
interface Look {
  opacity: number;
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
  rotate: number;
  clip?: string;
  tint?: { color: string; amount: number };
}

const STILL: Look = {
  opacity: 1,
  dx: 0,
  dy: 0,
  scaleX: 1,
  scaleY: 1,
  rotate: 0,
};

const n = (x: number) => String(Math.round(x * 100) / 100);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
// PowerPoint's motion paths speed up for the first half and slow down for
// the second (accel and decel of 50%).
const smooth = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);
const triangle = (t: number) => (t < 0.5 ? 2 * t : 2 - 2 * t);

// Piecewise linear through [t, value] points, like PowerPoint's tmFilter.
function through(points: [number, number][], t: number): number {
  for (let i = 1; i < points.length; i++) {
    const [t0, v0] = points[i - 1];
    const [t1, v1] = points[i];
    if (t <= t1) return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0 || 1);
  }
  return points[points.length - 1][1];
}

function rectPath(x0: number, y0: number, x1: number, y1: number): string {
  return `M${n(x0)} ${n(y0)}H${n(x1)}V${n(y1)}H${n(x0)}Z`;
}

function polygon(points: [number, number][]): string {
  return `M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join("L")}Z`;
}

// A repeatable shuffle of 0..count-1, so random bars look the same each play.
function shuffled(count: number, seed: string): number[] {
  let s = 7;
  for (const c of seed) s = (s * 31 + c.charCodeAt(0)) >>> 0;
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// The shape "in" and "out" options reveal, scaled about the center.
function shapePath(kind: string, r: Rect, s: number): string {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  if (kind === "circle") {
    const radius = (Math.hypot(r.w, r.h) / 2) * s;
    return `M${n(cx - radius)} ${n(cy)}a${n(radius)} ${n(radius)} 0 1 0 ${n(2 * radius)} 0a${n(radius)} ${n(radius)} 0 1 0 ${n(-2 * radius)} 0Z`;
  }
  if (kind === "diamond")
    return polygon([
      [cx, cy - r.h * s],
      [cx + r.w * s, cy],
      [cx, cy + r.h * s],
      [cx - r.w * s, cy],
    ]);
  const bw = (r.w * s) / 2;
  const bh = (r.h * s) / 2;
  if (kind === "box") return rectPath(cx - bw, cy - bh, cx + bw, cy + bh);
  const [x0, y0, x1, y1] = [r.x, r.y, r.x + r.w, r.y + r.h];
  return polygon([
    [cx - bw, y0],
    [cx + bw, y0],
    [cx + bw, cy - bh],
    [x1, cy - bh],
    [x1, cy + bh],
    [cx + bw, cy + bh],
    [cx + bw, y1],
    [cx - bw, y1],
    [cx - bw, cy + bh],
    [x0, cy + bh],
    [x0, cy - bh],
    [cx - bw, cy - bh],
  ]);
}

// A slide-fraction path from PowerPoint, as points along it.
function pathPoints(path: string): [number, number][] {
  const tokens = path.match(/[MLCZE]|-?[\d.]+/g) ?? [];
  const points: [number, number][] = [];
  let i = 0;
  let command = "M";
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[MLCZE]/.test(tokens[i])) command = tokens[i++];
    if (command === "Z" || command === "E") continue;
    if (command === "C") {
      const [x0, y0] = points[points.length - 1] ?? [0, 0];
      const [x1, y1, x2, y2, x3, y3] = [
        num(),
        num(),
        num(),
        num(),
        num(),
        num(),
      ];
      for (let k = 1; k <= 12; k++) {
        const t = k / 12;
        const a = (1 - t) ** 3;
        const b = 3 * (1 - t) ** 2 * t;
        const c = 3 * (1 - t) * t * t;
        const d = t ** 3;
        points.push([
          a * x0 + b * x1 + c * x2 + d * x3,
          a * y0 + b * y1 + c * y2 + d * y3,
        ]);
      }
    } else points.push([num(), num()]);
  }
  return points.map(([x, y]) => [x * W, y * H]);
}

// PowerPoint's own paths for its lines and arcs, as it writes them.
export const PRESET_PATHS: Record<string, Record<string, string>> = {
  lines: {
    down: "M 0 0 L 0 0.25 E",
    up: "M 0 0 L 0 -0.25 E",
    left: "M 0 0 L -0.25 0 E",
    right: "M 0 0 L 0.25 0 E",
  },
  arcs: {
    down: "M 0 0 L 0.067 0.04 C 0.081 0.049 0.102 0.054 0.124 0.054 C 0.149 0.054 0.169 0.049 0.183 0.04 L 0.25 0 E",
    up: "M 0 0 L 0.067 -0.04 C 0.081 -0.049 0.102 -0.054 0.124 -0.054 C 0.149 -0.054 0.169 -0.049 0.183 -0.04 L 0.25 0 E",
    left: "M 0 0 L -0.04 0.067 C -0.049 0.081 -0.054 0.102 -0.054 0.124 C -0.054 0.149 -0.049 0.169 -0.04 0.183 L 0 0.25 E",
    right:
      "M 0 0 L 0.04 0.067 C 0.049 0.081 0.054 0.102 0.054 0.124 C 0.054 0.149 0.049 0.169 0.04 0.183 L 0 0.25 E",
  },
};

// The points a path step moves its box through, in px from where it is.
function stepPath(step: AnimationStep): [number, number][] {
  if (step.effect === "customPath") return step.path ?? [[0, 0]];
  return pathPoints(PRESET_PATHS[step.effect]?.[step.option] ?? "M 0 0");
}

// The point `t` of the way along a polyline, by length.
function along(points: [number, number][], t: number): [number, number] {
  const lengths = points
    .slice(1)
    .map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  let left = t * lengths.reduce((a, b) => a + b, 0);
  for (let i = 0; i < lengths.length; i++) {
    if (left <= lengths[i] || i === lengths.length - 1) {
      const f = lengths[i] ? Math.min(1, left / lengths[i]) : 1;
      const [x0, y0] = points[i];
      const [x1, y1] = points[i + 1];
      return [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f];
    }
    left -= lengths[i];
  }
  return points[0] ?? [0, 0];
}

// How an entrance looks `q` of the way in (1 is fully in). Exits play
// their entrance backward.
function entranceLook(
  effect: string,
  option: string,
  q: number,
  r: Rect,
  seed: string,
): Look {
  const look = { ...STILL };
  if (q >= 1) return look;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  switch (effect) {
    case "fade":
      look.opacity = q;
      break;
    case "flyIn":
      if (option.includes("bottom")) look.dy = (H - r.y) * (1 - q);
      if (option.includes("top")) look.dy = -(r.y + r.h) * (1 - q);
      if (option.includes("left")) look.dx = -(r.x + r.w) * (1 - q);
      if (option.includes("right")) look.dx = (W - r.x) * (1 - q);
      break;
    case "floatIn":
      look.opacity = q;
      look.dy = (option === "down" ? -0.1 : 0.1) * H * (1 - q);
      break;
    case "split": {
      const [across, way] = option.split("-");
      const vertical = across === "vertical";
      const size = vertical ? r.w : r.h;
      const spans: [number, number][] =
        way === "out"
          ? [[size * (1 - q) * 0.5, size * (1 + q) * 0.5]]
          : [
              [0, (size * q) / 2],
              [size - (size * q) / 2, size],
            ];
      look.clip = spans
        .map(([a, b]) =>
          vertical
            ? rectPath(r.x + a, r.y, r.x + b, r.y + r.h)
            : rectPath(r.x, r.y + a, r.x + r.w, r.y + b),
        )
        .join("");
      break;
    }
    case "wipe":
      look.clip =
        option === "bottom"
          ? rectPath(r.x, r.y + r.h * (1 - q), r.x + r.w, r.y + r.h)
          : option === "top"
            ? rectPath(r.x, r.y, r.x + r.w, r.y + r.h * q)
            : option === "left"
              ? rectPath(r.x, r.y, r.x + r.w * q, r.y + r.h)
              : rectPath(r.x + r.w * (1 - q), r.y, r.x + r.w, r.y + r.h);
      break;
    case "shape": {
      const [kind, way] = option.split("-");
      look.clip =
        way === "out"
          ? shapePath(kind, r, q)
          : rectPath(r.x - 1, r.y - 1, r.x + r.w + 1, r.y + r.h + 1) +
            shapePath(kind, r, 1 - q);
      break;
    }
    case "wheel": {
      const spokes = Number(option) || 1;
      const radius = Math.hypot(r.w, r.h);
      const wedge = (2 * Math.PI) / spokes;
      look.clip = Array.from({ length: spokes }, (_, k) => {
        const from = -Math.PI / 2 + k * wedge;
        const steps = Math.max(2, Math.ceil(24 * q));
        const points: [number, number][] = [[cx, cy]];
        for (let i = 0; i <= steps; i++) {
          const a = from + (wedge * q * i) / steps;
          points.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
        }
        return polygon(points);
      }).join("");
      break;
    }
    case "randomBars": {
      const count = 32;
      const order = shuffled(count, seed);
      const shown = Math.floor(q * count);
      const vertical = option === "vertical";
      look.clip =
        order
          .slice(0, shown)
          .map((i) =>
            vertical
              ? rectPath(
                  r.x + (r.w * i) / count,
                  r.y,
                  r.x + (r.w * (i + 1)) / count,
                  r.y + r.h,
                )
              : rectPath(
                  r.x,
                  r.y + (r.h * i) / count,
                  r.x + r.w,
                  r.y + (r.h * (i + 1)) / count,
                ),
          )
          .join("") || rectPath(r.x, r.y, r.x, r.y);
      break;
    }
    case "growTurn":
      look.scaleX = look.scaleY = q;
      look.rotate = 90 * (1 - q);
      look.opacity = q;
      break;
    case "zoom":
      look.scaleX = look.scaleY = q;
      look.opacity = q;
      break;
    case "swivel":
      look.scaleX = Math.sin(2.5 * Math.PI * q);
      look.opacity = q;
      break;
    case "bounce": {
      // PowerPoint drops it in from the left in four shrinking hops.
      look.dx =
        -0.25 *
        W *
        (1 -
          through(
            [
              [0, 0],
              [0.13, 0.36],
              [0.39, 0.73],
              [0.65, 0.91],
              [0.91, 1],
            ],
            q,
          ));
      const hops: [number, number, number][] = [
        [0, 0.332, 3],
        [0.332, 0.662, 9],
        [0.662, 0.828, 27],
        [0.828, 0.91, 81],
      ];
      for (const [from, to, size] of hops)
        if (q >= from && q < to) {
          // The first hop starts at its top.
          const f = (q - from) / (to - from);
          const s = from === 0 ? 0.5 + f / 2 : f;
          look.dy = (-Math.sin(Math.PI * s) * H) / size;
        }
      look.opacity = clamp01(q / 0.29);
      break;
    }
  }
  return look;
}

// How an emphasis looks `p` of the way through; those PowerPoint holds
// (spin, grow/shrink, transparency, color pulse) stay at p = 1 after.
function emphasisLook(step: AnimationStep, p: number): Look {
  const look = { ...STILL };
  switch (step.effect) {
    case "pulse":
      look.scaleX = look.scaleY = 1 + 0.05 * triangle(p);
      look.opacity =
        1 -
        through(
          [
            [0, 0],
            [0.2, 0.5],
            [0.8, 0.5],
            [1, 0],
          ],
          p,
        ) *
          0.5;
      break;
    case "colorPulse":
      look.tint = { color: step.color ?? PULSE_COLOR, amount: p };
      break;
    case "teeter":
      look.rotate = through(
        [
          [0, 0],
          [0.1, 2],
          [0.2, 2],
          [0.4, -2],
          [0.6, 2],
          [0.8, -2],
          [1, 0],
        ],
        p,
      );
      break;
    case "spin":
      look.rotate = Number(step.option) * p;
      break;
    case "growShrink":
      look.scaleX = look.scaleY = 1 + (Number(step.option) / 100 - 1) * p;
      break;
    case "transparency":
      look.opacity = p > 0 ? 1 - Number(step.option) / 100 : 1;
      break;
  }
  return look;
}

// A path step's look: moved along its path, and it stays where it ends.
function pathLook(step: AnimationStep, p: number): Look {
  const [dx, dy] = along(stepPath(step), smooth(p));
  return { ...STILL, dx, dy };
}

function combine(a: Look, b: Look): Look {
  return {
    opacity: a.opacity * b.opacity,
    dx: a.dx + b.dx,
    dy: a.dy + b.dy,
    scaleX: a.scaleX * b.scaleX,
    scaleY: a.scaleY * b.scaleY,
    rotate: a.rotate + b.rotate,
    clip: b.clip ?? a.clip,
    tint: b.tint ?? a.tint,
  };
}

// Where each part is: how far through it is (0 to 1), or null if it
// hasn't started.
export type Progress = { part: Part; p: number | null };

function lookOf(
  step: AnimationStep,
  p: number,
  r: Rect,
  seed: string,
): Look | "hidden" {
  const cls = EFFECTS[step.effect].class;
  if (cls === "entrance")
    return entranceLook(step.effect, step.option, p, r, seed);
  if (cls === "exit") {
    if (p >= 1) return "hidden";
    const option =
      step.option === "up"
        ? "down"
        : step.option === "down"
          ? "up"
          : step.option;
    const entrance = ENTRANCE_OF[step.effect]!;
    return entranceLook(
      entrance,
      step.effect === "floatOut" ? option : step.option,
      1 - p,
      r,
      seed,
    );
  }
  if (cls === "emphasis") return emphasisLook(step, p);
  return pathLook(step, p);
}

// A part's motion from everything played on it so far. It starts hidden
// if the first thing to bring it in or take it out brings it in.
export function partMotion(
  slide: Slide,
  played: Progress[],
  r: Rect,
  seed: string,
): PartMotion | null {
  if (played.length === 0) return null;
  const firstShows = played.find(({ part }) =>
    ["entrance", "exit"].includes(
      EFFECTS[slide.animations[part.step].effect].class,
    ),
  );
  let hidden =
    firstShows !== undefined &&
    EFFECTS[slide.animations[firstShows.part.step].effect].class === "entrance";
  let look = STILL;
  for (const { part, p } of played) {
    if (p === null) continue;
    const step = slide.animations[part.step];
    const cls = EFFECTS[step.effect].class;
    const one = lookOf(step, p, r, seed);
    if (one === "hidden") {
      hidden = true;
      continue;
    }
    if (cls === "entrance") hidden = false;
    // A finished entrance or exit leaves nothing behind but its visibility.
    if ((cls === "entrance" || cls === "exit") && p >= 1) continue;
    look = combine(look, one);
  }
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const transform =
    look.dx || look.dy || look.rotate || look.scaleX !== 1 || look.scaleY !== 1
      ? `translate(${n(look.dx)} ${n(look.dy)}) rotate(${n(look.rotate)} ${n(cx)} ${n(cy)}) translate(${n(cx)} ${n(cy)}) scale(${Math.round(look.scaleX * 1000) / 1000} ${Math.round(look.scaleY * 1000) / 1000}) translate(${n(-cx)} ${n(-cy)})`
      : "";
  return {
    hidden,
    opacity: clamp01(look.opacity),
    transform,
    ...(look.clip ? { clip: look.clip } : {}),
    ...(look.tint ? { tint: look.tint } : {}),
  };
}

const NOTHING: PartMotion = { hidden: false, opacity: 1, transform: "" };

// The box's room each paragraph of its text takes, as renderSlideSvg lays
// it out.
export function paragraphRects(slide: Slide, id: string): Rect[] {
  const el = slide.elements.find((e) => e.id === id)!;
  const { lines, lineHeight, height, valign } = layoutText(el);
  const top =
    valign === "middle"
      ? el.y + (el.h - height) / 2
      : valign === "bottom"
        ? el.y + el.h - TEXT_PADDING - height
        : el.y + TEXT_PADDING;
  const rects: Rect[] = [];
  lines.forEach((line, i) => {
    const y = top + i * lineHeight;
    if (line.starts) rects.push({ x: el.x, y, w: el.w, h: lineHeight });
    else rects[rects.length - 1].h += lineHeight;
  });
  // Descenders sit below the line's box.
  return rects.map((r) => ({ ...r, h: r.h + el.fontSize * (1 - BASELINE) }));
}

// Items with the same key, in the order they came.
function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

// How every animated box looks `t` ms into click `click` (counting from
// 0, the steps before the first click if any). Clicks before it have
// played and later ones haven't; t < 0 is just before the click starts.
export function slideMotion(slide: Slide, click: number, t: number): Motion {
  const clicks = timeline(slide);
  // Played in the order they start, so a later step builds on earlier ones.
  const progress: Progress[] = clicks.flatMap((c, i) =>
    [...c.parts]
      .sort((a, b) => a.start - b.start)
      .map((part) => ({
        part,
        p:
          i < click
            ? 1
            : // A part that takes time hasn't started at its first instant.
              i > click ||
                t < part.start ||
                (t === part.start && part.end > part.start)
              ? null
              : part.end > part.start
                ? clamp01((t - part.start) / (part.end - part.start))
                : 1,
      })),
  );
  // Grouped once, as a box can have thousands of parts when its steps go
  // by paragraph.
  const byElement = groupBy(progress, (x) => x.part.elementId);
  const motion: Motion = {};
  for (const el of slide.elements) {
    const mine = byElement.get(el.id) ?? [];
    if (mine.length === 0) continue;
    const rect = { x: el.x, y: el.y, w: el.w, h: el.h };
    const box =
      partMotion(
        slide,
        mine.filter((x) => x.part.paragraph === null),
        rect,
        el.id,
      ) ?? NOTHING;
    const byParagraph = mine.filter((x) => x.part.paragraph !== null);
    if (byParagraph.length === 0) {
      motion[el.id] = { box };
      continue;
    }
    const rects = paragraphRects(slide, el.id);
    const paragraphs = groupBy(byParagraph, (x) => x.part.paragraph);
    const of = (k: number) => paragraphs.get(k) ?? [];
    motion[el.id] = {
      box,
      shape: partMotion(slide, of(0), rect, el.id) ?? NOTHING,
      paragraphs: rects.map(
        (r, k) => partMotion(slide, of(k), r, `${el.id}${k}`) ?? NOTHING,
      ),
    };
  }
  return motion;
}

// The slide as it shows before any step plays, with boxes that come in
// later left out: what a transition brings in.
export function slideAtStart(slide: Slide): Slide {
  if (slide.animations.length === 0) return slide;
  const motion = slideMotion(slide, 0, -1);
  return {
    ...slide,
    elements: slide.elements.filter((el) => {
      const m = motion[el.id];
      return (
        !m ||
        !(
          m.box.hidden ||
          (m.shape?.hidden && m.paragraphs?.every((p) => p.hidden))
        )
      );
    }),
  };
}

// Where a moment `fraction` (0 to 1) of the way through the whole
// sequence falls, with each click played as soon as the last one ends.
export function momentAt(
  slide: Slide,
  fraction: number,
): { click: number; t: number; ms: number } {
  const clicks = timeline(slide);
  const total = clicks.reduce((sum, c) => sum + c.duration, 0);
  let left = clamp01(fraction) * total;
  const ms = left;
  for (let i = 0; i < clicks.length; i++) {
    if (left < clicks[i].duration || i === clicks.length - 1)
      return { click: i, t: Math.min(left, clicks[i].duration), ms };
    left -= clicks[i].duration;
  }
  return { click: 0, t: 0, ms: 0 };
}
