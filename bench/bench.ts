// Times the core parts of Redline on a large deck. Run with `npm run bench`.
// Prints a table and writes the numbers to bench/results/<label>.json, so a
// run before a change can be compared with one after it.
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addTable,
  elementVersion,
  getElement,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import { linkNumber, refreshNumber } from "../src/shared/links";
import { lintDeck } from "../src/shared/lint";
import {
  acceptProposal,
  addProposal,
  listProposals,
  staleReason,
} from "../src/shared/proposals";
import { renderSlideSvg } from "../src/shared/render";
import {
  listVersions,
  restoreVersion,
  saveVersion,
  versionDifferences,
} from "../src/shared/versions";
import { exportPptx } from "../src/server/export";
import { runSeed } from "../tests/fuzz";
import { rng } from "../tests/random";

const SLIDES = 60;
const BOXES_PER_SLIDE = 15;
const VERSIONS = 20;
const PENDING = 30;
const claude = { name: "Claude", color: "#f97316" };

// A deck the size of a long board deck, the same every run.
export function bigDeck() {
  const r = rng(42);
  const doc = new Y.Doc();
  const tables = [0, 1, 2].map((t) =>
    addTable(
      doc,
      `Table ${t}`,
      Array.from({ length: 20 }, (_, row) =>
        Array.from({ length: 6 }, (_, col) =>
          row === 0 ? `Col ${col}` : String(1000 + r.int(9_000_000)),
        ),
      ),
    ),
  );
  for (let s = 0; s < SLIDES; s++) {
    const slideId = addSlide(doc);
    for (let b = 0; b < BOXES_PER_SLIDE; b++) {
      const type = r.pick(["text", "text", "rect", "ellipse"] as const);
      const id = addElement(doc, slideId, {
        type,
        x: r.int(700),
        y: r.int(400),
        w: 100 + r.int(250),
        h: 40 + r.int(120),
        text:
          type === "text"
            ? `Line ${b} of slide ${s} with some words to wrap around`
            : "",
      })!;
      if (type === "text" && r.chance(0.5))
        linkNumber(doc, id, {
          tableId: r.pick(tables),
          row: 1 + r.int(19),
          col: 1 + r.int(5),
          format: r.pick(["number", "currency", "millions"] as const),
        });
    }
  }
  for (let v = 0; v < VERSIONS; v++) {
    saveVersion(doc, `v${v}`, "Jordan", { auto: v % 2 === 0 });
    // Each version differs a little from the next.
    const deck = readDeck(doc);
    const box = r.pick(r.pick(deck.slides).elements);
    updateElement(doc, box.id, { x: r.int(700) });
    setCell(
      doc,
      r.pick(tables),
      1 + r.int(19),
      1 + r.int(5),
      String(r.int(1e6)),
    );
  }
  const deck = readDeck(doc);
  for (let p = 0; p < PENDING; p++) {
    const box = r.pick(r.pick(deck.slides).elements);
    addProposal(doc, claude, `Edit ${p}`, {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: `Proposed ${p}` },
    });
  }
  return { doc, tables };
}

// What the editor recomputes on every change to the document: the work done
// in App.tsx, ReviewPanel.tsx and VersionsPanel.tsx before React draws.
export function editorUpdate(doc: Y.Doc) {
  const deck = readDeck(doc);
  const proposals = listProposals(doc);
  const pending = proposals.filter((p) => p.status === "pending");
  const issues = lintDeck(deck);
  const highlights: Record<string, string> = {};
  for (const issue of issues) highlights[issue.elementId] = "#dc2626";
  const thumbs = deck.slides.map((s) => renderSlideSvg(s));
  const canvas = renderSlideSvg(deck.slides[0], { highlights });
  // ReviewPanel looks each suggestion's box up in the deck it already read.
  // (Before the optimizations in PERFORMANCE.md it called getElement here.)
  const boxes = new Map<string, unknown>();
  for (const slide of deck.slides)
    for (const el of slide.elements)
      if (!boxes.has(el.id)) boxes.set(el.id, el);
  const review = pending.map((p) => [
    staleReason(doc, p.op),
    p.op.kind === "updateElement" ? boxes.get(p.op.elementId) : null,
  ]);
  const versions = listVersions(doc).map((v) =>
    versionDifferences(v.deck, deck),
  );
  return [thumbs.length, canvas.length, review.length, versions.length];
}

interface Result {
  name: string;
  ms: number;
  runs: number;
}

// Median time per run over several batches, after a warm-up.
function time(name: string, fn: () => unknown, minMs = 300): Result {
  for (let i = 0; i < 3; i++) fn();
  let per = 1;
  for (;;) {
    const start = performance.now();
    for (let i = 0; i < per; i++) fn();
    if (performance.now() - start > 20 || per > 1e6) break;
    per *= 2;
  }
  const samples: number[] = [];
  const begin = performance.now();
  while (samples.length < 5 || performance.now() - begin < minMs) {
    const start = performance.now();
    for (let i = 0; i < per; i++) fn();
    samples.push((performance.now() - start) / per);
  }
  samples.sort((a, b) => a - b);
  return { name, ms: samples[samples.length >> 1], runs: samples.length * per };
}

async function main() {
  const label = process.argv[2] ?? "latest";
  const { doc, tables } = bigDeck();
  const deck = readDeck(doc);
  const lastBox = deck.slides.at(-1)!.elements.at(-1)!;
  const linked = deck.slides
    .flatMap((s) => s.elements)
    .find((el) => el.links.length > 0)!;
  const results: Result[] = [];
  const run = (name: string, fn: () => unknown, minMs?: number) => {
    const result = time(name, fn, minMs);
    results.push(result);
    console.log(`${name.padEnd(44)} ${result.ms.toFixed(4).padStart(12)} ms`);
  };

  console.log(
    `${SLIDES} slides x ${BOXES_PER_SLIDE} boxes, ${VERSIONS} versions, ${PENDING} pending suggestions\n`,
  );
  run("readDeck", () => readDeck(doc));
  run("lintDeck", () => lintDeck(deck));
  run("renderSlideSvg (every slide)", () =>
    deck.slides.forEach((s) => renderSlideSvg(s)),
  );
  run("getElement (last box)", () => getElement(doc, lastBox.id));
  run("elementVersion (every box)", () =>
    deck.slides.forEach((s) => s.elements.forEach(elementVersion)),
  );
  run("updateElement (last box)", () =>
    updateElement(doc, lastBox.id, { x: 10 }),
  );
  run("setCell", () => setCell(doc, tables[0], 1, 1, "4600000"));
  run("refreshNumber", () => refreshNumber(doc, linked.id, 0));
  run("listProposals", () => listProposals(doc));
  run("listVersions", () => listVersions(doc));
  run("versionDifferences (every version)", () => {
    const now = readDeck(doc);
    listVersions(doc).forEach((v) => versionDifferences(v.deck, now));
  });
  run("editor update (all of the above it needs)", () => editorUpdate(doc));
  run("MCP read_deck payload", () =>
    JSON.stringify(
      readDeck(doc).slides.map((s) =>
        s.elements.map((el) => ({ ...el, version: elementVersion(el) })),
      ),
    ),
  );
  run("saveVersion (auto, at the cap)", () =>
    saveVersion(doc, "bench", "Jordan", { auto: true }),
  );
  run("addProposal + acceptProposal", () => {
    const el = getElement(doc, lastBox.id)!;
    const p = addProposal(doc, claude, "bench", {
      kind: "updateElement",
      elementId: el.id,
      baseVersion: elementVersion(el),
      changes: { y: (el.y + 1) % 300 },
    });
    acceptProposal(doc, p.id, "Jordan");
  });
  const target = listVersions(doc).at(-1)!.id;
  run("restoreVersion", () => restoreVersion(doc, target, "Jordan"));

  const exportStart = performance.now();
  await exportPptx(readDeck(doc));
  results.push({
    name: "exportPptx",
    ms: performance.now() - exportStart,
    runs: 1,
  });
  console.log(
    `${"exportPptx".padEnd(44)} ${results.at(-1)!.ms.toFixed(4).padStart(12)} ms`,
  );

  const fuzzStart = performance.now();
  for (let seed = 1; seed <= 6; seed++) runSeed(seed, 2000);
  results.push({
    name: "fuzz: 6 seeds x 2,000 ops",
    ms: performance.now() - fuzzStart,
    runs: 1,
  });
  console.log(
    `${"fuzz: 6 seeds x 2,000 ops".padEnd(44)} ${results.at(-1)!.ms.toFixed(4).padStart(12)} ms`,
  );

  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(
    new URL(`./results/${label}.json`, import.meta.url),
    JSON.stringify(
      {
        label,
        date: new Date().toISOString(),
        node: process.version,
        cpu: cpus()[0].model,
        results,
      },
      null,
      2,
    ) + "\n",
  );
}

if (process.argv[1]?.endsWith("bench.ts")) await main();
