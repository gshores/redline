import type { Slide, SlideElement } from "../shared/deck";
import {
  defaultTransition,
  morphPairs,
  type Transition,
  type TransitionType,
} from "../shared/transitions";

// How a transition plays, as layers stacked on a black stage: each draws
// the old slide, the new one or plain white, and has a transform, clip
// and opacity at each moment. The player samples these into Web Animations
// keyframes, so every frame of a layer must use the same CSS functions in
// the same order, with only the numbers changing, or the browser can't
// blend between them.
//
// These are Redline's own renditions of PowerPoint's transitions, close in
// spirit but not frame for frame. The exported file names the transition,
// and PowerPoint plays its own.

export interface Layer {
  show: "from" | "to" | "white";
  // transform-origin, fixed for the whole transition.
  origin: string;
  // Hidden when turned away, for 3D.
  flat: boolean;
}

export interface Frame {
  transform: string;
  opacity: number;
  clipPath: string;
  filter: string;
  zIndex: number;
}

export interface Plan {
  layers: Layer[];
  frame: (t: number) => Frame[];
}

type Spec = Partial<Layer> & {
  show: Layer["show"];
  at: (e: number, t: number) => Partial<Frame>;
};

// Keeps numbers short and never in exponent form, which CSS can't read.
const n = (x: number) => String(Math.round(x * 1000) / 1000);
const pct = (x: number) => `${n(x * 100)}%`;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const easeOutBack = (t: number) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
const hump = (t: number) => Math.sin(Math.PI * t);
const step = (t: number, at: number) => (t < at ? 0 : 1);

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

type Point = [number, number];
type Vector = [number, number];

// The way an option token says the new slide moves.
const MOVES: Record<string, Vector> = {
  l: [-1, 0],
  r: [1, 0],
  u: [0, -1],
  d: [0, 1],
  lu: [-1, -1],
  ru: [1, -1],
  ld: [-1, 1],
  rd: [1, 1],
};
const move = (option: string): Vector => MOVES[option] ?? [-1, 0];

const inset = (top: number, right: number, bottom: number, left: number) =>
  `inset(${pct(top)} ${pct(right)} ${pct(bottom)} ${pct(left)})`;
const polygon = (points: Point[]) =>
  `polygon(${points.map(([x, y]) => `${pct(x)} ${pct(y)}`).join(", ")})`;

// Several shapes as one polygon: each is reached from the corner and left
// back along the same line, so the joins cover nothing. A shape that hasn't
// appeared yet is all at its center, so every frame has as many points.
function shapes(list: Point[][]): string {
  const points: Point[] = [[0, 0]];
  for (const shape of list) points.push(...shape, shape[0], [0, 0]);
  return polygon(points);
}

// A shape grown by k (0 to 1) about its center.
function grown(shape: Point[], k: number): Point[] {
  const cx = shape.reduce((s, p) => s + p[0], 0) / shape.length;
  const cy = shape.reduce((s, p) => s + p[1], 0) / shape.length;
  return shape.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]);
}

const rect = (x: number, y: number, w: number, h: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

// A pie slice of the stage, from angle a to b in degrees clockwise from
// 12 o'clock, drawn far enough out to reach the corners.
function slice(a: number, b: number, points = 12): Point[] {
  const out: Point[] = [[0.5, 0.5]];
  for (let i = 0; i <= points; i++) {
    const angle = ((a + ((b - a) * i) / points - 90) * Math.PI) / 180;
    out.push([0.5 + Math.cos(angle), 0.5 + Math.sin(angle)]);
  }
  return out;
}

// A grid of cells that each grow in over a window of the transition,
// starting when `start` says.
function cells(
  cols: number,
  rows: number,
  start: (col: number, row: number) => number,
  shape: (x: number, y: number, w: number, h: number) => Point[] = rect,
  window = 0.25,
) {
  const w = 1 / cols;
  const h = 1 / rows;
  const grid: { shape: Point[]; start: number }[] = [];
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++)
      grid.push({
        shape: shape(col * w, row * h, w, h),
        start: start(col, row) * (1 - window),
      });
  return (e: number) =>
    shapes(grid.map((c) => grown(c.shape, clamp01((e - c.start) / window))));
}

const diamondCell = (x: number, y: number, w: number, h: number): Point[] => [
  [x + w / 2, y - h * 0.1],
  [x + w * 1.1, y + h / 2],
  [x + w / 2, y + h * 1.1],
  [x - w * 0.1, y + h / 2],
];
const hexagonCell = (x: number, y: number, w: number, h: number): Point[] =>
  [0, 60, 120, 180, 240, 300].map((a) => [
    x + w / 2 + Math.cos((a * Math.PI) / 180) * w * 0.62,
    y + h / 2 + Math.sin((a * Math.PI) / 180) * h * 0.62,
  ]);

const still = (show: Layer["show"]): Spec => ({ show, at: () => ({}) });

function build(specs: Spec[], ease = easeInOut): Plan {
  return {
    layers: specs.map((s) => ({
      show: s.show,
      origin: s.origin ?? "50% 50%",
      flat: s.flat ?? false,
    })),
    frame: (t) =>
      specs.map((s, i) => ({
        transform: "none",
        opacity: 1,
        clipPath: "none",
        filter: "none",
        zIndex: i,
        ...s.at(ease(t), t),
      })),
  };
}

// The new slide over the old, shown through a clip that grows.
const revealTo = (clip: (e: number) => string, ease = easeInOut) =>
  build(
    [still("from"), { show: "to", at: (e) => ({ clipPath: clip(e) }) }],
    ease,
  );

const SIMPLE: TransitionType[] = [
  "fade",
  "push",
  "wipe",
  "split",
  "cover",
  "pull",
  "zoom",
  "circle",
  "dissolve",
  "blinds",
  "checker",
  "randomBar",
];

// Turning about one axis: [the axis, the sign that moves the old slide
// along the transition's way].
function turn(option: string): ["X" | "Y", number] {
  const [x, y] = move(option);
  return x !== 0 ? ["Y", x] : ["X", -y];
}

// A crease: a line in the slide through `at` along `dir`, in px, and how
// far the paper on one side has turned about it at each moment.
interface Fold {
  at: Point;
  dir: Vector;
  angle: (t: number) => number;
}

// A piece of the slide cut along creases, with the folds that move it, the
// first one first.
interface Piece {
  points: Point[];
  folds: Fold[];
}

// The part of [a, b] that t is through, eased.
const phase = (t: number, a: number, b: number) =>
  easeInOut(clamp01((t - a) / (b - a)));

// The old slide folded like paper over the new one. Each piece shows the
// slide on its face and white on its back, shaded as it turns from the
// viewer. `carry` moves the folded result as a whole, about `center`.
function folding(
  width: number,
  pieces: Piece[],
  center: Point,
  carry: (t: number) => string,
): Plan {
  const height = (width * 9) / 16;
  const P = `translate(${n(width / 2)}px, ${n(height / 2)}px) perspective(${n(width * 2)}px) translate(${n(-width / 2)}px, ${n(-height / 2)}px)`;
  const about = ([x, y]: Point, turn: string) =>
    `translate(${n(x)}px, ${n(y)}px) ${turn} translate(${n(-x)}px, ${n(-y)}px)`;
  const specs: Spec[] = [still("to")];
  for (const piece of pieces) {
    // Each piece reaches a pixel past its edges, so the slide underneath
    // doesn't show through the seams between pieces lying flat.
    const cx =
      piece.points.reduce((sum, p) => sum + p[0], 0) / piece.points.length;
    const cy =
      piece.points.reduce((sum, p) => sum + p[1], 0) / piece.points.length;
    const clipPath = polygon(
      piece.points.map(([x, y]) => {
        const out = Math.hypot(x - cx, y - cy) || 1;
        return [(x + (x - cx) / out) / width, (y + (y - cy) / out) / height];
      }),
    );
    for (const back of [false, true])
      specs.push({
        show: back ? "white" : "from",
        origin: "0 0",
        flat: true,
        at: (_, t) => {
          // CSS applies the rightmost transform first, so the first fold
          // goes last.
          const folds = [...piece.folds]
            .reverse()
            .map(({ at, dir, angle }) =>
              about(
                at,
                `rotate3d(${n(dir[0])}, ${n(dir[1])}, 0, ${n(angle(t))}deg)`,
              ),
            );
          const tilt = Math.max(
            0,
            ...piece.folds.map((f) =>
              Math.abs(Math.sin((f.angle(t) * Math.PI) / 180)),
            ),
          );
          return {
            clipPath,
            transform: [
              P,
              about(center, carry(t)),
              ...folds,
              back ? "scale3d(1, 1, -1)" : "scale3d(1, 1, 1)",
            ].join(" "),
            filter: `brightness(${n((back ? 0.93 : 1) - 0.3 * tilt)})`,
          };
        },
      });
  }
  return build(specs, (t) => t);
}

// A paper plane: the two corners at the nose fold in to the middle, the
// slide folds in half along its length, the wings fold out, and the plane
// flies off.
function airplane(width: number, side: number): Plan {
  const W = width;
  const h = (width * 9) / 32;
  // The wing crease, this far from the open edge.
  const c = 0.45 * h;
  // Drawn with the nose on the right; `side` -1 mirrors it.
  const pt = (x: number, y: number): Point => [side > 0 ? x : W - x, y];
  const d = (dx: number, dy: number): Vector => [side * dx, dy];
  const upper: Fold = {
    at: pt(W - h, 0),
    dir: d(1, 1),
    angle: (t) => -side * 180 * phase(t, 0, 0.2),
  };
  const lower: Fold = {
    at: pt(W - h, 2 * h),
    dir: d(1, -1),
    angle: (t) => side * 180 * phase(t, 0.1, 0.3),
  };
  const half: Fold = {
    at: [0, h],
    dir: [1, 0],
    angle: (t) => -180 * phase(t, 0.3, 0.5),
  };
  // The bottom wing is folded before the half fold turns it over, so it
  // turns the other way to end up opposite the top one.
  const wings = [1, -1].map((k): Fold => ({
    at: [0, k > 0 ? c : 2 * h - c],
    dir: [1, 0],
    angle: (t) => k * 90 * phase(t, 0.48, 0.66),
  }));
  // The corner flaps are cut where the wing crease crosses them once
  // they're folded in.
  const top: Piece[] = [
    { points: [pt(0, c), pt(W - h + c, c), pt(W, h), pt(0, h)], folds: [] },
    {
      points: [pt(W - h + c, 0), pt(W, 0), pt(W, h), pt(W - h + c, c)],
      folds: [upper],
    },
    {
      points: [pt(0, 0), pt(W - h, 0), pt(W - h + c, c), pt(0, c)],
      folds: [wings[0]],
    },
    {
      points: [pt(W - h, 0), pt(W - h + c, 0), pt(W - h + c, c)],
      folds: [upper, wings[0]],
    },
  ];
  // The bottom half mirrors the top about the spine.
  const mirror = (p: Point): Point => [p[0], 2 * h - p[1]];
  const bottom = top.map((piece, i) => ({
    points: piece.points.map(mirror),
    folds: [...(i % 2 ? [lower] : []), ...(i >= 2 ? [wings[1]] : []), half],
  }));
  return folding(width, [...bottom, ...top], [W / 2, h / 2], (t) => {
    const e = phase(t, 0.66, 1) ** 1.5;
    const turn = phase(t, 0.45, 0.7);
    return `translate3d(${n(side * 1.1 * W * e)}px, ${n(h * (0.5 * turn - 0.7 * e))}px, ${n(-1.6 * W * e)}px) rotateX(${n(-40 * turn)}deg) rotateY(${n(side * -25 * turn)}deg) rotateZ(${n(-side * 10 * e)}deg)`;
  });
}

// Origami: the four corners fold in, the slide folds in half, and the
// folded paper turns and floats away.
function origami(width: number, side: number): Plan {
  const W = width;
  const h = (width * 9) / 32;
  const H = 2 * h;
  const corner = (
    at: Point,
    dir: Vector,
    sign: number,
    start: number,
  ): Fold => ({
    at,
    dir,
    angle: (t) => sign * 180 * phase(t, start, start + 0.2),
  });
  const tl = corner([h, 0], [-1, 1], 1, 0);
  const tr = corner([W - h, 0], [1, 1], -1, 0.06);
  const br = corner([W - h, H], [1, -1], 1, 0.12);
  const bl = corner([0, h], [1, 1], 1, 0.18);
  // The half away from `side` folds over onto the other.
  const half: Fold = {
    at: [W / 2, 0],
    dir: [0, 1],
    angle: (t) => side * 175 * phase(t, 0.4, 0.62),
  };
  const near = (pieces: Piece[]) =>
    pieces.map((p) => ({ ...p, folds: [...p.folds, half] }));
  const [left, right] = [
    [
      {
        points: [
          [h, 0],
          [W / 2, 0],
          [W / 2, H],
          [h, H],
          [0, h],
        ] as Point[],
        folds: [],
      },
      {
        points: [
          [0, 0],
          [h, 0],
          [0, h],
        ] as Point[],
        folds: [tl],
      },
      {
        points: [
          [0, h],
          [0, H],
          [h, H],
        ] as Point[],
        folds: [bl],
      },
    ],
    [
      {
        points: [
          [W / 2, 0],
          [W - h, 0],
          [W, h],
          [W - h, H],
          [W / 2, H],
        ] as Point[],
        folds: [],
      },
      {
        points: [
          [W - h, 0],
          [W, 0],
          [W, h],
        ] as Point[],
        folds: [tr],
      },
      {
        points: [
          [W, h],
          [W, H],
          [W - h, H],
        ] as Point[],
        folds: [br],
      },
    ],
  ];
  // Pieces that fold over are drawn last, so they land on top.
  const pieces =
    side > 0 ? [...right, ...near(left)] : [...left, ...near(right)];
  return folding(width, pieces, [W / 2, h], (t) => {
    const e = phase(t, 0.6, 1);
    return `translate3d(0px, ${n(-1.1 * H * e * e)}px, ${n(-1.5 * W * e)}px) rotateY(${n(side * 300 * e)}deg) rotateZ(${n(side * 20 * e)}deg)`;
  });
}

export function transitionPlan(
  transition: Transition,
  width: number,
  seed: number,
): Plan {
  const { type, option } = transition;
  const rand = random(seed);
  const P = `perspective(${n(width * 2)}px)`;
  const [vx, vy] = move(option);
  const side = option === "r" ? 1 : -1;
  const fromTo = (from: Spec["at"], to: Spec["at"], z = false): Plan =>
    build([
      { show: z ? "to" : "from", at: z ? to : from, flat: true },
      { show: z ? "from" : "to", at: z ? from : to, flat: true },
    ]);

  switch (type) {
    case "none":
    case "morph":
    case "code":
      return build([still("to")]);
    case "cut":
      return option === "black"
        ? build(
            [
              { show: "from", at: (_, t) => ({ opacity: 1 - step(t, 1 / 3) }) },
              { show: "to", at: (_, t) => ({ opacity: step(t, 2 / 3) }) },
            ],
            (t) => t,
          )
        : build([still("to")]);
    case "fade":
      return option === "black"
        ? build(
            [
              { show: "from", at: (_, t) => ({ opacity: clamp01(1 - 2 * t) }) },
              { show: "to", at: (_, t) => ({ opacity: clamp01(2 * t - 1) }) },
            ],
            (t) => t,
          )
        : build([still("from"), { show: "to", at: (e) => ({ opacity: e }) }]);
    case "push":
    case "pan":
      return build([
        {
          show: "from",
          at: (e) => ({
            transform: `translate(${pct(vx * e)}, ${pct(vy * e)}) scale(${n(type === "pan" ? 1 - 0.15 * hump(e) : 1)})`,
          }),
        },
        {
          show: "to",
          at: (e) => ({
            transform: `translate(${pct(vx * (e - 1))}, ${pct(vy * (e - 1))}) scale(${n(type === "pan" ? 1 - 0.15 * hump(e) : 1)})`,
          }),
        },
      ]);
    case "cover":
      return build([
        still("from"),
        {
          show: "to",
          at: (e) => ({
            transform: `translate(${pct(vx * (e - 1))}, ${pct(vy * (e - 1))})`,
          }),
        },
      ]);
    case "pull":
      return build([
        still("to"),
        {
          show: "from",
          at: (e) => ({
            transform: `translate(${pct(vx * e)}, ${pct(vy * e)})`,
          }),
        },
      ]);
    case "wipe":
      return revealTo((e) =>
        inset(
          vy < 0 ? 1 - e : 0,
          vx > 0 ? 1 - e : 0,
          vy > 0 ? 1 - e : 0,
          vx < 0 ? 1 - e : 0,
        ),
      );
    case "split": {
      const [orient, dir] = option.split("-");
      const half = (k: number) =>
        orient === "vert"
          ? inset(0, k / 2, 0, k / 2)
          : inset(k / 2, 0, k / 2, 0);
      return dir === "in"
        ? build([
            still("to"),
            { show: "from", at: (e) => ({ clipPath: half(e) }) },
          ])
        : revealTo((e) => half(1 - e));
    }
    case "zoom":
      return option === "in"
        ? build([
            still("to"),
            {
              show: "from",
              at: (e) => ({ clipPath: inset(e / 2, e / 2, e / 2, e / 2) }),
            },
          ])
        : revealTo((e) => {
            const k = (1 - e) / 2;
            return inset(k, k, k, k);
          });
    case "circle":
      return revealTo((e) => `circle(${pct(e * 0.72)} at 50% 50%)`);
    case "diamond":
      return revealTo((e) =>
        polygon([
          [0.5, 0.5 - e],
          [0.5 + e, 0.5],
          [0.5, 0.5 + e],
          [0.5 - e, 0.5],
        ]),
      );
    case "plus":
      return revealTo((e) => {
        const [a, l] = [e / 2, e];
        return polygon([
          [0.5 - a, 0.5 - l],
          [0.5 + a, 0.5 - l],
          [0.5 + a, 0.5 - a],
          [0.5 + l, 0.5 - a],
          [0.5 + l, 0.5 + a],
          [0.5 + a, 0.5 + a],
          [0.5 + a, 0.5 + l],
          [0.5 - a, 0.5 + l],
          [0.5 - a, 0.5 + a],
          [0.5 - l, 0.5 + a],
          [0.5 - l, 0.5 - a],
          [0.5 - a, 0.5 - a],
        ]);
      });
    case "strips": {
      // From the corner opposite the way it moves.
      const [cx, cy] = [vx < 0 ? 1 : 0, vy < 0 ? 1 : 0];
      return revealTo((e) =>
        polygon([
          [cx, cy],
          [cx + vx * 2 * e, cy],
          [cx, cy + vy * 2 * e],
        ]),
      );
    }
    case "wedge":
      return revealTo((e) => polygon(slice(-180 * e, 180 * e, 36)));
    case "wheel":
    case "wheelReverse": {
      const spokes = type === "wheel" ? Number(option) || 4 : 1;
      const way = type === "wheel" ? 1 : -1;
      return revealTo(
        (e) =>
          shapes(
            Array.from({ length: spokes }, (_, i) => {
              const a = (360 / spokes) * i;
              return slice(a, a + way * (360 / spokes) * e, 8);
            }),
          ),
        (t) => t,
      );
    }
    case "randomBar":
    case "dissolve": {
      const order = Array.from({ length: 200 }, rand);
      const grid =
        type === "dissolve"
          ? cells(16, 9, (c, r) => order[r * 16 + c], rect, 0.04)
          : option === "vert"
            ? cells(40, 1, (c) => order[c], rect, 0.04)
            : cells(1, 24, (_, r) => order[r], rect, 0.04);
      return revealTo(grid, (t) => t);
    }
    case "blinds": {
      const bands = 6;
      return revealTo((e) =>
        shapes(
          Array.from({ length: bands }, (_, i) =>
            option === "vert"
              ? rect(i / bands, 0, e / bands, 1)
              : rect(0, i / bands, 1, e / bands),
          ),
        ),
      );
    }
    case "checker": {
      const [cols, rows] = [8, 5];
      return revealTo((e) => {
        const list: Point[][] = [];
        for (let r = 0; r < rows; r++)
          for (let c = 0; c < cols; c++) {
            const k = clamp01(e * 2 - ((option === "vert" ? c : r) % 2) * 0.5);
            list.push(
              option === "vert"
                ? rect(c / cols, r / rows, 1 / cols, k / rows)
                : rect(c / cols, r / rows, k / cols, 1 / rows),
            );
          }
        return shapes(list);
      });
    }
    case "comb": {
      const teeth = 8;
      return build([
        still("from"),
        ...Array.from({ length: teeth }, (_, i): Spec => ({
          show: "to",
          at: (e) => {
            const way = (i % 2 ? 1 : -1) * (1 - e);
            return option === "vert"
              ? {
                  clipPath: inset(0, 1 - (i + 1) / teeth, 0, i / teeth),
                  transform: `translate(0%, ${pct(way)})`,
                }
              : {
                  clipPath: inset(i / teeth, 0, 1 - (i + 1) / teeth, 0),
                  transform: `translate(${pct(way)}, 0%)`,
                };
          },
        })),
      ]);
    }
    case "newsflash":
      return build([
        still("from"),
        {
          show: "to",
          at: (e) => ({
            transform: `rotate(${n(720 * (1 - e))}deg) scale(${n(e)})`,
          }),
        },
      ]);
    case "random":
      return transitionPlan(
        defaultTransition(SIMPLE[Math.floor(rand() * SIMPLE.length)]),
        width,
        seed,
      );
    case "flash":
      return build(
        [
          { show: "from", at: (_, t) => ({ opacity: 1 - step(t, 0.5) }) },
          { show: "to", at: (_, t) => ({ opacity: step(t, 0.5) }) },
          { show: "white", at: (_, t) => ({ opacity: hump(t) }) },
        ],
        (t) => t,
      );
    case "reveal": {
      const [look, dir] = option.split("-");
      const way = dir === "r" ? 1 : -1;
      const black = look === "black";
      return build(
        [
          {
            show: "from",
            at: (_, t) => {
              const e = easeInOut(clamp01(black ? t * 2 : t));
              return {
                transform: `translate(${pct(way * 0.25 * e)}, 0%)`,
                opacity: 1 - e,
              };
            },
          },
          {
            show: "to",
            at: (_, t) => {
              const e = easeInOut(clamp01(black ? t * 2 - 1 : t));
              return {
                transform: `translate(${pct(-way * 0.1 * (1 - e))}, 0%)`,
                opacity: e,
              };
            },
          },
        ],
        (t) => t,
      );
    }
    case "cube":
    case "rotate":
    case "box":
    case "orbit": {
      const [axis, s] = turn(option);
      const inverted = type === "box" || type === "orbit";
      const radius = (type === "cube" || type === "box" ? 0.5 : 0.3) * width;
      const r = inverted ? -radius : radius;
      const sign = inverted ? -s : s;
      const spin = (angle: number, e: number) =>
        `${P} translateZ(${n(-0.25 * width * hump(e))}px) translateZ(${n(-r)}px) rotate${axis}(${n(angle)}deg) translateZ(${n(r)}px)`;
      return fromTo(
        (e) => ({ transform: spin(sign * 90 * e, e) }),
        (e) => ({ transform: spin(-sign * 90 * (1 - e), e) }),
      );
    }
    case "flip": {
      const s = side;
      const flip = (angle: number, e: number) =>
        `${P} translateZ(${n(-0.4 * width * hump(e))}px) rotateY(${n(angle)}deg)`;
      return fromTo(
        (e) => ({ transform: flip(s * 180 * e, e) }),
        (e) => ({ transform: flip(-s * 180 * (1 - e), e) }),
      );
    }
    case "switch": {
      const s = side;
      const swing = (x: number, z: number, angle: number) =>
        `${P} translateX(${pct(x)}) translateZ(${n(z)}px) rotateY(${n(angle)}deg)`;
      return build([
        {
          show: "from",
          at: (e, t) => ({
            transform: swing(
              -s * 0.55 * hump(e),
              -0.6 * width * e,
              s * 35 * hump(e),
            ),
            zIndex: t < 0.5 ? 2 : 0,
          }),
        },
        {
          show: "to",
          at: (e, t) => ({
            transform: swing(
              s * 0.55 * hump(e),
              -0.6 * width * (1 - e),
              -s * 35 * hump(e),
            ),
            zIndex: 1,
            opacity: t < 0.5 ? 0.85 : 1,
          }),
        },
      ]);
    }
    case "gallery":
    case "conveyor": {
      const s = side;
      const angle = type === "gallery" ? 25 : 50;
      const along = (x: number, e: number, tilt: number) =>
        `${P} translateZ(${n(-0.5 * width * hump(e))}px) translateX(${pct(x)}) rotateY(${n(tilt)}deg)`;
      return fromTo(
        (e) => ({ transform: along(s * 1.1 * e, e, -s * angle * hump(e)) }),
        (e) => ({
          transform: along(-s * 1.1 * (1 - e), e, -s * angle * hump(e)),
        }),
      );
    }
    case "ferris":
      return build([
        {
          show: "from",
          origin: "50% 300%",
          at: (e) => ({ transform: `rotate(${n(side * 30 * e)}deg)` }),
        },
        {
          show: "to",
          origin: "50% 300%",
          at: (e) => ({ transform: `rotate(${n(-side * 30 * (1 - e))}deg)` }),
        },
      ]);
    case "doors":
    case "window": {
      const vertical = option === "vert";
      const far = type === "window" ? 1 : 0.5;
      const door = (half: 0 | 1): Spec => ({
        show: "from",
        flat: true,
        origin: vertical
          ? half
            ? "100% 50%"
            : "0% 50%"
          : half
            ? "50% 100%"
            : "50% 0%",
        at: (e) => ({
          clipPath: vertical
            ? inset(0, half ? 0 : 0.5, 0, half ? 0.5 : 0)
            : inset(half ? 0.5 : 0, 0, half ? 0 : 0.5, 0),
          transform: vertical
            ? `${P} rotateY(${n((half ? 1 : -1) * 90 * e)}deg)`
            : `${P} rotateX(${n((half ? -1 : 1) * 90 * e)}deg)`,
        }),
      });
      return build([
        {
          show: "to",
          at: (e) => ({
            transform: `${P} translateZ(${n(-far * width * (1 - e))}px)`,
          }),
        },
        door(0),
        door(1),
      ]);
    }
    case "vortex":
      return build([
        { show: "to", at: (e) => ({ opacity: e }) },
        {
          show: "from",
          at: (e) => ({
            transform: `translate(${pct(vx * 0.6 * e)}, ${pct(vy * 0.6 * e)}) rotate(${n((vx || vy) * 540 * e)}deg) scale(${n(1 - 0.9 * e)})`,
            filter: `blur(${n(6 * e)}px)`,
            opacity: 1 - e * e,
          }),
        },
      ]);
    case "ripple": {
      const [cx, cy] =
        option === "center" ? [0.5, 0.5] : [vx < 0 ? 1 : 0, vy < 0 ? 1 : 0];
      return build(
        [
          still("from"),
          {
            show: "to",
            at: (e) => ({
              clipPath: `circle(${pct(e * (option === "center" ? 0.75 : 1.45))} at ${pct(cx)} ${pct(cy)})`,
              transform: `scale(${n(1 + 0.04 * Math.sin(e * Math.PI * 4) * (1 - e))})`,
            }),
          },
        ],
        (t) => 1 - (1 - t) ** 2,
      );
    }
    case "honeycomb": {
      const order = Array.from({ length: 200 }, rand);
      const grid = cells(12, 7, (c, r) => order[r * 12 + c], hexagonCell, 0.3);
      return build(
        [
          {
            show: "from",
            at: (e) => ({
              transform: `scale(${n(1 + 0.5 * e)}) rotate(${n(10 * e)}deg)`,
              opacity: 1 - e,
            }),
          },
          { show: "to", at: (e) => ({ clipPath: grid(e) }) },
        ],
        (t) => t,
      );
    }
    case "glitter": {
      const [pattern, dir] = option.split("-");
      const [gx, gy] = move(dir);
      const jitter = Array.from({ length: 300 }, rand);
      const [cols, rows] = [16, 9];
      const along = (c: number, r: number) =>
        gx > 0
          ? c / cols
          : gx < 0
            ? 1 - c / cols
            : gy > 0
              ? r / rows
              : 1 - r / rows;
      const grid = cells(
        cols,
        rows,
        (c, r) => 0.7 * along(c, r) + 0.3 * jitter[r * cols + c],
        pattern === "hexagon" ? hexagonCell : diamondCell,
        0.3,
      );
      return revealTo(grid, (t) => t);
    }
    case "shred": {
      const [pattern, dir] = option.split("-");
      const out = dir === "out";
      const pieces: Spec[] =
        pattern === "strip"
          ? Array.from({ length: 10 }, (_, i) => ({
              show: out ? "from" : "to",
              at: (e) => ({
                clipPath: inset(0, 1 - (i + 1) / 10, 0, i / 10),
                transform: `translate(0%, ${pct((i % 2 ? 1.1 : -1.1) * (out ? e : 1 - e))})`,
              }),
            }))
          : Array.from({ length: 24 }, (_, i) => {
              const [c, r] = [i % 6, Math.floor(i / 6)];
              const [dx, dy, spin] = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
              return {
                show: out ? "from" : "to",
                origin: `${pct((c + 0.5) / 6)} ${pct((r + 0.5) / 4)}`,
                at: (e) => {
                  const k = out ? e : 1 - e;
                  return {
                    clipPath: inset(
                      r / 4,
                      1 - (c + 1) / 6,
                      1 - (r + 1) / 4,
                      c / 6,
                    ),
                    transform: `translate(${pct(dx * 2 * k)}, ${pct(dy * 2 * k)}) rotate(${n(spin * 360 * k)}deg) scale(${n(1 - 0.6 * k)})`,
                    opacity: 1 - k,
                  };
                },
              };
            });
      return build(out ? [still("to"), ...pieces] : [still("from"), ...pieces]);
    }
    case "warp":
    case "flythrough": {
      const into = option.startsWith("in");
      const ease = option.endsWith("bounce") ? easeOutBack : easeInOut;
      const big = type === "warp" ? 3 : 2.5;
      return build(
        [
          {
            show: "from",
            at: (_, t) => {
              const e = easeInOut(t);
              return {
                transform: `scale(${n(into ? 1 + (big - 1) * e : 1 - 0.7 * e)})`,
                opacity: 1 - e,
              };
            },
          },
          {
            show: "to",
            at: (_, t) => {
              const e = ease(t);
              return {
                transform: `scale(${n(into ? 0.3 + 0.7 * e : big - (big - 1) * e)})`,
                opacity: clamp01(easeInOut(t) * 1.5),
              };
            },
          },
        ],
        (t) => t,
      );
    }
    case "fallOver":
      return build(
        [
          still("to"),
          {
            show: "from",
            origin: option === "r" ? "100% 100%" : "0% 100%",
            at: (_, t) => ({
              transform: `${P} rotateX(${n(88 * t * t)}deg) rotateZ(${n((option === "r" ? -1 : 1) * 12 * t)}deg)`,
              opacity: 1 - step(t, 0.97),
            }),
          },
        ],
        (t) => t,
      );
    case "drape":
      return build([
        still("to"),
        {
          show: "from",
          origin: option === "r" ? "100% 0%" : "0% 0%",
          at: (e) => ({
            transform: `${P} rotateY(${n((option === "r" ? -1 : 1) * 95 * e)}deg) skewY(${n((option === "r" ? -1 : 1) * 12 * hump(e))}deg)`,
            opacity: 1 - e * e,
          }),
        },
      ]);
    case "curtains":
      return build([
        still("to"),
        ...[0, 1].map((half): Spec => ({
          show: "from",
          origin: half ? "100% 50%" : "0% 50%",
          at: (e) => ({
            clipPath: inset(0, half ? 0 : 0.5, 0, half ? 0.5 : 0),
            transform: `translate(0%, ${pct(-0.04 * hump(e))}) scale(${n(1 - 0.92 * e)}, 1) skewY(${n((half ? -1 : 1) * 6 * hump(e))}deg)`,
            opacity: 1 - step(e, 0.98),
          }),
        })),
      ]);
    case "wind":
      return build([
        {
          show: "to",
          at: (e) => ({
            transform: `translate(${pct(-side * 0.2 * (1 - e))}, 0%)`,
            opacity: clamp01(e * 1.5),
          }),
        },
        {
          show: "from",
          at: (e) => ({
            transform: `${P} translateX(${pct(side * 1.2 * e)}) rotateY(${n(-side * 40 * e)}deg) skewX(${n(-side * 20 * e)}deg)`,
            filter: `blur(${n(6 * e)}px)`,
            opacity: 1 - e,
          }),
        },
      ]);
    case "prestige":
      return build([
        {
          show: "to",
          at: (e) => ({
            transform: `${P} translateY(${pct(0.15 * (1 - e))}) rotateX(${n(-20 * (1 - e))}deg)`,
            opacity: e,
          }),
        },
        {
          show: "from",
          origin: "50% 100%",
          at: (e) => ({
            transform: `${P} translateY(${pct(0.2 * e)}) rotateX(${n(70 * e)}deg)`,
            opacity: 1 - e,
          }),
        },
      ]);
    case "fracture": {
      // Shards from points around the middle out to the edges.
      const ring: Point[] = [
        [0, 0],
        [0.35, 0],
        [0.7, 0],
        [1, 0],
        [1, 0.45],
        [1, 1],
        [0.65, 1],
        [0.3, 1],
        [0, 1],
        [0, 0.55],
      ];
      const middle: Point = [0.47, 0.52];
      return build(
        [
          still("to"),
          ...ring.map((p, i): Spec => {
            const q = ring[(i + 1) % ring.length];
            const [cx, cy] = [
              (p[0] + q[0] + middle[0]) / 3,
              (p[1] + q[1] + middle[1]) / 3,
            ];
            const spin = rand() - 0.5;
            return {
              show: "from",
              origin: `${pct(cx)} ${pct(cy)}`,
              at: (_, t) => {
                const e = t * t;
                return {
                  clipPath: polygon([middle, p, q]),
                  transform: `${P} translate(${pct((cx - 0.5) * 1.2 * e)}, ${pct((cy - 0.5) * 1.2 * e + 0.5 * e * e)}) rotateZ(${n(spin * 200 * e)}deg) rotateX(${n(spin * 160 * e)}deg)`,
                  opacity: 1 - e * e,
                };
              },
            };
          }),
        ],
        (t) => t,
      );
    }
    case "crush":
      return build([
        still("to"),
        {
          show: "from",
          at: (e) => ({
            transform: `translate(0%, ${pct(0.3 * e * e)}) rotate(${n(40 * e)}deg) skew(${n(18 * hump(e))}deg, ${n(-12 * hump(e))}deg) scale(${n(1 - 0.92 * e)})`,
            filter: `blur(${n(2 * e)}px)`,
            opacity: 1 - e ** 4,
          }),
        },
      ]);
    case "peelOff":
      return build([
        still("to"),
        {
          show: "from",
          flat: true,
          origin: option === "r" ? "100% 0%" : "0% 0%",
          at: (e) => ({
            transform: `${P} rotateY(${n((option === "r" ? -1 : 1) * 110 * e)}deg) rotateZ(${n((option === "r" ? 1 : -1) * 15 * e)}deg)`,
          }),
        },
      ]);
    case "pageCurlSingle":
      return build([
        still("to"),
        {
          show: "from",
          flat: true,
          origin: option === "r" ? "100% 50%" : "0% 50%",
          at: (e) => ({
            transform: `${P} rotateY(${n((option === "r" ? 1 : -1) * 180 * e)}deg)`,
          }),
        },
      ]);
    case "pageCurlDouble": {
      // A book's page turning: the turning half of the old slide, then the
      // other half of the new one on its back.
      const left = option !== "r";
      const turning = left ? inset(0, 0, 0, 0.5) : inset(0, 0.5, 0, 0);
      const resting = left ? inset(0, 0.5, 0, 0) : inset(0, 0, 0, 0.5);
      const s = left ? -1 : 1;
      return build([
        still("to"),
        { show: "from", at: () => ({ clipPath: resting }) },
        {
          show: "from",
          flat: true,
          at: (e) => ({
            clipPath: turning,
            transform: `${P} rotateY(${n(s * 180 * e)}deg)`,
          }),
        },
        {
          show: "to",
          flat: true,
          at: (e) => ({
            clipPath: resting,
            transform: `${P} rotateY(${n(-s * 180 * (1 - e))}deg)`,
          }),
        },
      ]);
    }
    case "airplane":
      return airplane(width, side);
    case "origami":
      return origami(width, side);
    case "custom3d": {
      const c = transition.custom;
      if (!c) return build([still("to")]);
      const pose = (k: number, sign: number) =>
        `${P} translateZ(${n(c.depth * k)}px) rotateX(${n(sign * c.rotateX * k)}deg) rotateY(${n(sign * c.rotateY * k)}deg) rotateZ(${n(sign * c.rotateZ * k)}deg)`;
      return fromTo(
        (e) => ({ transform: pose(e, -1), opacity: clamp01(1.5 - 1.5 * e) }),
        (e) => ({ transform: pose(1 - e, 1), opacity: clamp01(1.5 * e) }),
      );
    }
  }
}

// A repeatable seed from a slide's id, so transitions with a random pattern
// play the same way each time for the same slide.
export function seedOf(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++)
    hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

function hexOf(color: string): number[] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (!m) return null;
  const v = parseInt(m[1], 16);
  return [v >> 16, (v >> 8) & 255, v & 255];
}

function mixColor(a: string, b: string, e: number): string {
  const [x, y] = [hexOf(a), hexOf(b)];
  if (!x || !y) return e < 0.5 ? a : b;
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i] - v) * e)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const MIXED_NUMBERS = [
  "x",
  "y",
  "w",
  "h",
  "rotation",
  "fontSize",
  "opacity",
  "strokeWidth",
  "radius",
  "lineSpacing",
] as const;
const MIXED_COLORS = ["fill", "color", "stroke"] as const;

// A box partway from how it was to how it is.
function between(a: SlideElement, b: SlideElement, e: number): SlideElement {
  const out: SlideElement = { ...(e < 0.5 ? a : b) };
  for (const key of MIXED_NUMBERS) out[key] = a[key] + (b[key] - a[key]) * e;
  for (const key of MIXED_COLORS) out[key] = mixColor(a[key], b[key], e);
  return out;
}

// Morph at one moment, as three slides drawn on top of each other: the
// paired boxes partway between, the old slide's other boxes fading out, and
// the new slide's other boxes fading in. Each is drawn by the one renderer.
export function morphFrame(from: Slide | null, to: Slide, t: number) {
  const e = easeInOut(t);
  const before = from ?? { ...to, elements: [] };
  const pairs = morphPairs(before, to);
  const paired = new Set(pairs.flatMap(([a, b]) => [a.id, b.id]));
  const moving: Slide = {
    ...to,
    background: mixColor(before.background, to.background, e),
    elements: to.elements.flatMap((el) => {
      const pair = pairs.find(([, b]) => b.id === el.id);
      return pair ? [between(pair[0], el, e)] : [];
    }),
  };
  const clear = (slide: Slide, keep: (el: SlideElement) => boolean): Slide => ({
    ...slide,
    background: "none",
    elements: slide.elements.filter(keep),
  });
  return {
    moving,
    leaving: clear(before, (el) => !paired.has(el.id)),
    arriving: clear(to, (el) => !paired.has(el.id)),
    leavingOpacity: 1 - e,
    arrivingOpacity: e,
  };
}
