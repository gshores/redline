import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from "../shared/deck";
import type { Letters } from "../shared/transitions";

// The "letters" transition as pure geometry, in slide px with z toward the
// viewer: the old slide's tiles tumble into voxels of a word's 3D block
// letters, the word turns, then it bursts and the tiles land as the new
// slide. playLetters.ts draws it.

export type Vec = [number, number, number];

export interface Grid {
  cols: number;
  rows: number;
  // A tile's size; tiles cover the slide exactly, so they can be a little
  // off square.
  w: number;
  h: number;
}

// Which grid cells the word covers, and which letter each belongs to
// (-1 for none), row by row.
export interface Glyphs {
  letterOf: number[];
}

interface Voxel {
  at: Vec;
  letter: number;
  // 0 at the letters' face, 1 at their back.
  deep: number;
}

export interface Particle {
  tile: number;
  voxel: Voxel;
  axisIn: Vec;
  axisOut: Vec;
  spinsIn: number;
  spinsOut: number;
  delayIn: number;
  delayOut: number;
  bendIn: Vec;
  bendOut: Vec;
}

// Where a tile is and which way it faces, at one moment.
export interface Pose {
  tile: number;
  // The tile's center, and its half-width and half-height vectors.
  at: Vec;
  u: Vec;
  v: Vec;
  // Which slide shows on it.
  slide: "from" | "to";
  // How far it has turned into its letter's color, 0 to 1.
  paint: number;
  letter: number;
  deep: number;
}

const CENTER: Vec = [SLIDE_WIDTH / 2, SLIDE_HEIGHT / 2, 0];
// The share of a phase over which tiles set off one after another.
const STAGGER = 0.35;
const PALETTE = ["#fb7185", "#fbbf24", "#34d399", "#60a5fa", "#a78bfa"];

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const lerp = (a: Vec, b: Vec, t: number): Vec =>
  add(a, scale(add(b, scale(a, -1)), t));
const bezier = (a: Vec, c: Vec, b: Vec, t: number): Vec =>
  lerp(lerp(a, c, t), lerp(c, b, t), t);

// Turns `p` by `angle` radians about the unit `axis`.
function rotate(p: Vec, axis: Vec, angle: number): Vec {
  const [x, y, z] = axis;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = (x * p[0] + y * p[1] + z * p[2]) * (1 - c);
  return [
    p[0] * c + (y * p[2] - z * p[1]) * s + x * dot,
    p[1] * c + (z * p[0] - x * p[2]) * s + y * dot,
    p[2] * c + (x * p[1] - y * p[0]) * s + z * dot,
  ];
}

// A repeatable random number in [0, 1) from a seed.
function random(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
}

export function gridFor(tile: number): Grid {
  const cols = Math.max(1, Math.round(SLIDE_WIDTH / tile));
  const rows = Math.max(1, Math.round(SLIDE_HEIGHT / tile));
  return { cols, rows, w: SLIDE_WIDTH / cols, h: SLIDE_HEIGHT / rows };
}

export const tileCenter = (grid: Grid, tile: number): Vec => [
  ((tile % grid.cols) + 0.5) * grid.w,
  (Math.floor(tile / grid.cols) + 0.5) * grid.h,
  0,
];

// The word's cells stacked into depth layers. Inside a letter only the face
// and back show, so the layers between are kept only along its edges.
function voxelsOf(grid: Grid, glyphs: Glyphs, depth: number): Voxel[] {
  const layers =
    depth > 0 ? Math.max(2, Math.round(depth / (grid.w / 2)) + 1) : 1;
  const filled = (col: number, row: number) =>
    col >= 0 &&
    row >= 0 &&
    col < grid.cols &&
    row < grid.rows &&
    glyphs.letterOf[row * grid.cols + col] >= 0;
  const voxels: Voxel[] = [];
  glyphs.letterOf.forEach((letter, i) => {
    if (letter < 0) return;
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    const edge = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ].some(([dc, dr]) => !filled(col + dc, row + dr));
    for (let k = 0; k < layers; k++) {
      if (!edge && k > 0 && k < layers - 1) continue;
      const deep = layers > 1 ? k / (layers - 1) : 0;
      const [x, y] = tileCenter(grid, i);
      voxels.push({ at: [x, y, depth / 2 - deep * depth], letter, deep });
    }
  });
  return voxels;
}

const unit = (rand: () => number): Vec => {
  const z = rand() * 2 - 1;
  const a = rand() * 2 * Math.PI;
  const r = Math.sqrt(1 - z * z);
  return [r * Math.cos(a), r * Math.sin(a), z];
};

// Every tile and voxel gets a particle, the more numerous reused, paired
// left to right so tiles from the left of the slide build the first letter.
export function particlesFor(
  grid: Grid,
  glyphs: Glyphs,
  depth: number,
  seed: number,
): Particle[] {
  const rand = random(seed);
  const voxels = voxelsOf(grid, glyphs, depth).sort(
    (a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1],
  );
  const tiles = Array.from({ length: grid.cols * grid.rows }, (_, i) => i).sort(
    (a, b) => (a % grid.cols) - (b % grid.cols) || a - b,
  );
  if (!voxels.length) voxels.push({ at: CENTER, letter: 0, deep: 0 });
  const count = Math.max(tiles.length, voxels.length);
  return Array.from({ length: count }, (_, i) => {
    const tile = tiles[Math.floor((i * tiles.length) / count)];
    const voxel = voxels[Math.floor((i * voxels.length) / count)];
    const home = tileCenter(grid, tile);
    const out = add(voxel.at, scale(CENTER, -1));
    const reach = Math.hypot(out[0], out[1]) || 1;
    const burst = 250 + rand() * 250;
    return {
      tile,
      voxel,
      axisIn: unit(rand),
      axisOut: unit(rand),
      spinsIn: (rand() < 0.5 ? -1 : 1) * (1 + Math.floor(rand() * 2)),
      spinsOut: (rand() < 0.5 ? -1 : 1) * (1 + Math.floor(rand() * 2)),
      delayIn: rand() * STAGGER,
      delayOut: rand() * STAGGER,
      // Each path bows toward the viewer, so tiles fly over one another.
      bendIn: add(lerp(home, voxel.at, 0.5), [
        (rand() - 0.5) * 500,
        (rand() - 0.5) * 300,
        200 + rand() * 400,
      ]),
      bendOut: add(voxel.at, [
        (out[0] / reach) * burst,
        (out[1] / reach) * burst - 80,
        200 + rand() * 400,
      ]),
    };
  });
}

// The letters' turn while they hold: a swing one way and back.
export function groupTurn(letters: Letters, ms: number): [number, number] {
  const e = easeInOut(clamp01((ms - letters.crumple) / (letters.hold || 1)));
  if (ms < letters.crumple || ms > letters.crumple + letters.hold)
    return [0, 0];
  return [
    ((12 * Math.PI) / 180) * Math.sin(Math.PI * e),
    ((-38 * Math.PI) / 180) * Math.sin(2 * Math.PI * e),
  ];
}

export function poseAt(
  p: Particle,
  grid: Grid,
  letters: Letters,
  ms: number,
): Pose {
  const { crumple, hold, expand } = letters;
  const local = (x: number, delay: number) =>
    clamp01((x - delay) / (1 - STAGGER));
  const home = tileCenter(grid, p.tile);
  let at: Vec;
  let turn = 0;
  let axis: Vec = p.axisIn;
  let slide: Pose["slide"] = "from";
  let paint = 1;
  if (ms < crumple) {
    const t = local(ms / crumple, p.delayIn);
    const e = easeInOut(t);
    at = bezier(home, p.bendIn, p.voxel.at, e);
    turn = p.spinsIn * 2 * Math.PI * e;
    paint = smooth(0.35, 0.85, t);
  } else if (ms < crumple + hold || expand <= 0) {
    at = p.voxel.at;
  } else {
    const t = local(Math.min(1, (ms - crumple - hold) / expand), p.delayOut);
    const e = easeInOut(t);
    at = bezier(p.voxel.at, p.bendOut, home, e);
    turn = p.spinsOut * 2 * Math.PI * e;
    axis = p.axisOut;
    slide = "to";
    paint = 1 - smooth(0.15, 0.65, t);
  }
  let u = rotate([grid.w / 2, 0, 0], axis, turn);
  let v = rotate([0, grid.h / 2, 0], axis, turn);
  const [tiltX, turnY] = groupTurn(letters, ms);
  if (tiltX || turnY) {
    const spin = (q: Vec) =>
      rotate(rotate(q, [1, 0, 0], tiltX), [0, 1, 0], turnY);
    at = add(spin(add(at, scale(CENTER, -1))), CENTER);
    u = spin(u);
    v = spin(v);
  }
  return {
    tile: p.tile,
    at,
    u,
    v,
    slide,
    paint,
    letter: p.voxel.letter,
    deep: p.voxel.deep,
  };
}

function rgb(color: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

// The letters' colors: the ones asked for, or else the boldest colors on
// the two slides, or else a bright set of Redline's own.
export function letterColors(
  letters: Letters,
  from: Slide | null,
  to: Slide,
): string[] {
  if (letters.colors.length) return letters.colors;
  const seen = new Map<string, number>();
  for (const slide of [from, to]) {
    if (!slide) continue;
    for (const color of [
      slide.background,
      ...slide.elements.flatMap((el) => [el.fill, el.color, el.stroke]),
    ]) {
      const c = rgb(color);
      if (!c) continue;
      const max = Math.max(...c) / 255;
      const min = Math.min(...c) / 255;
      const lightness = (max + min) / 2;
      // Grays and near-black or near-white colors make dull letters.
      if (max - min > 0.3 && lightness > 0.25 && lightness < 0.85)
        seen.set(color.toLowerCase(), max - min);
    }
  }
  const bold = [...seen].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  return bold.length ? bold.slice(0, 5) : PALETTE;
}

// A color darkened by k (0 to 1), for the letters' sides.
export function shade(color: string, k: number): string {
  const c = rgb(color) ?? [255, 255, 255];
  return `rgb(${c.map((v) => Math.round(v * (1 - k))).join(",")})`;
}
