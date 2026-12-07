import { SLIDE_HEIGHT, SLIDE_WIDTH, type Slide } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";
import type { Letters } from "../shared/transitions";
import {
  type Glyphs,
  type Grid,
  gridFor,
  letterColors,
  particlesFor,
  poseAt,
  shade,
  type Vec,
} from "./letters";

// Draws the "letters" transition on one 2D canvas, as tiles projected and
// sorted by depth here. At 1280 x 720 in Chrome, a thousand tiles as CSS 3D
// layers in one 3D scene took about 58 ms a frame while Chrome sorted the
// planes; this keeps to the display's rate (see README's Transitions).

// How far the viewer is, in slide px: CSS's perspective(2 × width).
const FOCAL = 2 * SLIDE_WIDTH;
// Each tile is drawn a little bigger than it is, so no seams show between
// tiles lying side by side.
const BLEED = 0.03;
// The light grey of a tile's back, as if the slide were printed on card.
const CARD = "#d4d4d8";

// A picture link in an SVG drawn as an image never loads, so pictures go in
// as data URLs.
async function inlineImages(svg: string): Promise<string> {
  const links = [...new Set(svg.match(/\/api\/images\/[0-9a-f]+\.\w+/g))];
  let out = svg;
  for (const link of links) {
    try {
      const blob = await (await fetch(link)).blob();
      const url = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(blob);
      });
      out = out.split(`"${link}"`).join(`"${url}"`);
    } catch {
      // A picture that won't load leaves a gap, as in the editor.
    }
  }
  return out;
}

async function raster(
  slide: Slide | null,
  width: number,
  height: number,
): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  if (!slide) return canvas;
  const svg = await inlineImages(renderSlideSvg(slide));
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    ctx.drawImage(image, 0, 0, width, height);
  } finally {
    URL.revokeObjectURL(url);
  }
  return canvas;
}

// The grid cells the word covers, from drawing it big and bold on a canvas
// of a few pixels a cell: a cell is in a letter when the letter covers most
// of it.
function glyphsOf(word: string, grid: Grid): Glyphs {
  const per = 6;
  const canvas = document.createElement("canvas");
  canvas.width = grid.cols * per;
  canvas.height = grid.rows * per;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const font = (size: number) =>
    `900 ${size}px "Arial Black", "Helvetica Neue", Arial, sans-serif`;
  const chars = [...word];
  ctx.font = font(100);
  const box = ctx.measureText(word);
  const tall = box.actualBoundingBoxAscent + box.actualBoundingBoxDescent;
  const size =
    100 *
    Math.min(
      (0.88 * canvas.width) / (box.width || 1),
      (0.6 * canvas.height) / (tall || 1),
    );
  ctx.font = font(size);
  const fit = ctx.measureText(word);
  const left = (canvas.width - fit.width) / 2;
  const base =
    canvas.height / 2 +
    (fit.actualBoundingBoxAscent - fit.actualBoundingBoxDescent) / 2;
  ctx.fillStyle = "#000";
  ctx.fillText(word, left, base);
  // Where each letter starts and ends, to color the cells by letter.
  const edges = chars.map(
    (_, i) => left + ctx.measureText(chars.slice(0, i + 1).join("")).width,
  );
  const alpha = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const letterOf = Array.from({ length: grid.cols * grid.rows }, (_, i) => {
    const col = i % grid.cols;
    const row = Math.floor(i / grid.cols);
    let covered = 0;
    for (let y = 0; y < per; y++)
      for (let x = 0; x < per; x++)
        covered +=
          alpha[((row * per + y) * canvas.width + col * per + x) * 4 + 3];
    if (covered < 0.45 * 255 * per * per) return -1;
    const middle = (col + 0.5) * per;
    const letter = edges.findIndex((edge) => middle < edge);
    return letter < 0 ? chars.length - 1 : letter;
  });
  return { letterOf };
}

// Plays the transition in `stage`, then calls onDone. Returns what stops it.
export function playLetters(
  stage: HTMLElement,
  from: Slide | null,
  to: Slide,
  letters: Letters,
  word: string,
  seed: number,
  onDone: () => void,
): () => void {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round((stage.clientWidth || SLIDE_WIDTH) * ratio);
  const height = Math.round((stage.clientHeight || SLIDE_HEIGHT) * ratio);
  const canvas = document.createElement("canvas");
  canvas.className = "transition-layer";
  canvas.width = width;
  canvas.height = height;
  // The old slide stays up while the slides are drawn as pictures.
  const still = document.createElement("div");
  still.className = "transition-layer";
  still.innerHTML = from ? renderSlideSvg(from) : "";
  stage.append(still, canvas);

  const grid = gridFor(letters.tile);
  const particles = particlesFor(
    grid,
    glyphsOf(letters.text || word, grid),
    letters.depth,
    seed,
  );
  const colors = letterColors(letters, from, to);
  // Each letter's color in 16 shades, so a tile's depth and lighting cost
  // one fill, and each color string is made once.
  const SHADES = 16;
  const shades: string[] = [];
  const colorOf = (letter: number, dark: number) => {
    const key =
      (letter % colors.length) * (SHADES + 1) + Math.round(dark * SHADES);
    shades[key] ??= shade(
      colors[letter % colors.length],
      Math.round(dark * SHADES) / SHADES,
    );
    return shades[key];
  };
  const total = letters.crumple + letters.hold + letters.expand;
  const ctx = canvas.getContext("2d")!;
  const k = width / SLIDE_WIDTH;
  const project = (q: Vec): [number, number] => {
    const near = FOCAL / Math.max(FOCAL - q[2], FOCAL * 0.1);
    return [
      (SLIDE_WIDTH / 2 + (q[0] - SLIDE_WIDTH / 2) * near) * k,
      (SLIDE_HEIGHT / 2 + (q[1] - SLIDE_HEIGHT / 2) * near) * k,
    ];
  };
  const tw = width / grid.cols;
  const th = height / grid.rows;

  let stopped = false;
  let frame = 0;
  Promise.all([raster(from, width, height), raster(to, width, height)]).then(
    ([fromImage, toImage]) => {
      if (stopped) return;
      still.remove();
      const start = performance.now();
      const draw = (now: number) => {
        if (stopped) return;
        const ms = Math.min(total, now - start);
        const poses = particles
          .map((p) => poseAt(p, grid, letters, ms))
          .sort((a, b) => a.at[2] - b.at[2]);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
        for (const pose of poses) {
          const { at, u, v } = pose;
          const [ax, ay] = project([
            at[0] - u[0] - v[0],
            at[1] - u[1] - v[1],
            at[2] - u[2] - v[2],
          ]);
          const [bx, by] = project([
            at[0] + u[0] - v[0],
            at[1] + u[1] - v[1],
            at[2] + u[2] - v[2],
          ]);
          const [dx, dy] = project([
            at[0] - u[0] + v[0],
            at[1] - u[1] + v[1],
            at[2] - u[2] + v[2],
          ]);
          ctx.setTransform(bx - ax, by - ay, dx - ax, dy - ay, ax, ay);
          const facing = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax) > 0;
          // Light from the front: a tile turned edge-on goes dark.
          const nx = u[1] * v[2] - u[2] * v[1];
          const ny = u[2] * v[0] - u[0] * v[2];
          const nz = u[0] * v[1] - u[1] * v[0];
          const dark =
            0.55 * (1 - Math.abs(nz) / (Math.hypot(nx, ny, nz) || 1));
          if (pose.paint < 1) {
            ctx.globalAlpha = 1;
            if (facing) {
              const col = pose.tile % grid.cols;
              const row = Math.floor(pose.tile / grid.cols);
              ctx.drawImage(
                pose.slide === "from" ? fromImage : toImage,
                col * tw,
                row * th,
                tw,
                th,
                -BLEED,
                -BLEED,
                1 + 2 * BLEED,
                1 + 2 * BLEED,
              );
            } else {
              ctx.fillStyle = CARD;
              ctx.fillRect(-BLEED, -BLEED, 1 + 2 * BLEED, 1 + 2 * BLEED);
            }
            // Too faint a shadow isn't worth a fill.
            if (dark * (1 - pose.paint) > 0.06) {
              ctx.globalAlpha = dark * (1 - pose.paint);
              ctx.fillStyle = "#000";
              ctx.fillRect(-BLEED, -BLEED, 1 + 2 * BLEED, 1 + 2 * BLEED);
            }
          }
          if (pose.paint > 0) {
            ctx.globalAlpha = pose.paint;
            // The letters' sides darken with depth as well as light.
            ctx.fillStyle = colorOf(
              pose.letter,
              1 - (1 - pose.deep * 0.55) * (1 - dark),
            );
            ctx.fillRect(-BLEED, -BLEED, 1 + 2 * BLEED, 1 + 2 * BLEED);
          }
        }
        ctx.globalAlpha = 1;
        if (ms < total) frame = requestAnimationFrame(draw);
        else onDone();
      };
      frame = requestAnimationFrame(draw);
    },
    () => !stopped && onDone(),
  );
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
  };
}
