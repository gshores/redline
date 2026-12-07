// Times the code at two git refs (or a ref and the working copy) on the same
// scenarios and says what got faster or slower. Usage:
//   npm run bench:diff -- <base-ref> [<head-ref>] [--filter s] [--quick]
//
// Each run is its own node process, so the two never share JIT state, and
// runs alternate base, head, base, head... so the machine warming up or
// slowing down lands on both alike.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { parseDiffArgs } from "./args";
import type { Result } from "./bench";
import { extractRef, refLabel } from "./refs";
import {
  changePercent,
  formatChange,
  formatNumber,
  summarize,
  table,
  verdict,
} from "./stats";

const args = parseDiffArgs(process.argv.slice(2));
const rounds = args.rounds ?? (args.quick ? 2 : 3);
const old = join(process.cwd(), "bench", ".old");
const sides = [
  { label: args.base, ref: args.base, root: join(old, "diff-base") },
  args.head
    ? { label: args.head, ref: args.head, root: join(old, "diff-head") }
    : { label: "working copy", ref: null, root: process.cwd() },
];
for (const side of sides) if (side.ref) extractRef(side.ref, side.root);

interface Collected {
  name: string;
  unit: string;
  samples: [number[], number[]];
  errors: [string | null, string | null];
}
const collected = new Map<string, Collected>();
const out = join(tmpdir(), `redline-bench-diff-${process.pid}.json`);
const started = performance.now();

for (let round = 1; round <= rounds; round++)
  for (const [side, { label, root }] of sides.entries()) {
    const start = performance.now();
    const run = spawnSync(
      process.execPath,
      [
        "--expose-gc",
        "--import",
        "tsx",
        "bench/bench.ts",
        "--root",
        root,
        "--out",
        out,
        ...(args.filter ? ["--filter", args.filter] : []),
        ...(args.quick ? ["--quick"] : []),
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    if (run.status !== 0)
      throw new Error(`The run of ${label} failed (exit ${run.status}).`);
    const results = JSON.parse(readFileSync(out, "utf8")) as Result[];
    for (const r of results) {
      const entry = collected.get(r.name) ?? {
        name: r.name,
        unit: r.unit,
        samples: [[], []],
        errors: [null, null],
      };
      entry.unit ||= r.unit;
      entry.samples[side].push(...r.samples);
      if (r.error) entry.errors[side] = r.error;
      collected.set(r.name, entry);
    }
    const seconds = ((performance.now() - start) / 1000).toFixed(0);
    console.error(`round ${round}/${rounds}: ${label} in ${seconds} s`);
  }
rmSync(out, { force: true });

const notes: string[] = [];
const rows = [...collected.values()].map((c) => {
  const [base, head] = c.samples;
  const missing = c.errors.findIndex((e, side) => e || !c.samples[side].length);
  if (missing >= 0) {
    const error = c.errors[missing] ?? "didn't run";
    notes.push(`${c.name}: ${sides[missing].label}: ${error.split("\n")[0]}`);
    return { c, cells: [c.name, "n/a", "", "n/a", "", "", "n/a"] };
  }
  const a = summarize(base);
  const b = summarize(head);
  const v = verdict(base, head);
  // Sizes get smaller and bigger, not faster and slower.
  const word =
    c.unit === "ms" || v === "within noise"
      ? v
      : v === "faster"
        ? "smaller"
        : "bigger";
  const show = (n: number) => `${formatNumber(n)} ${c.unit}`;
  return {
    c,
    verdict: word,
    change: changePercent(a.median, b.median),
    cells: [
      c.name,
      show(a.median),
      formatNumber(a.p90),
      show(b.median),
      formatNumber(b.p90),
      formatChange(changePercent(a.median, b.median)),
      word,
    ],
  };
});

const [base, head] = sides.map((s) => s.label);
const output = [
  `${base} (base) vs ${head} (head): ${rounds} runs of each, alternating${args.quick ? ", --quick" : ""}`,
  "",
  table(
    [
      "scenario",
      "base median",
      "p90",
      "head median",
      "p90",
      "change",
      "verdict",
    ],
    rows.map((r) => r.cells),
  ),
  "",
  "Within noise: the two sides' p10 to p90 overlap, or the change is under 1%.",
  ...(notes.length ? ["", "n/a:", ...notes.map((n) => `  ${n}`)] : []),
].join("\n");
console.log(output);
console.error(
  `\n${((performance.now() - started) / 1000).toFixed(0)} s in all`,
);

const label = `diff-${refLabel(base)}-${refLabel(args.head ?? "working")}${args.quick ? "-quick" : ""}`;
mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
writeFileSync(
  new URL(`./results/${label}.txt`, import.meta.url),
  output + "\n",
);
writeFileSync(
  new URL(`./results/${label}.json`, import.meta.url),
  JSON.stringify(
    {
      base,
      head,
      rounds,
      quick: args.quick,
      date: new Date().toISOString(),
      node: process.version,
      cpu: cpus()[0].model,
      results: rows.map(({ c, verdict, change }) => ({
        name: c.name,
        unit: c.unit,
        verdict: verdict ?? "n/a",
        change: change ?? null,
        base: c.samples[0],
        head: c.samples[1],
        errors: c.errors,
      })),
    },
    null,
    2,
  ) + "\n",
);
for (const side of sides)
  if (side.ref) rmSync(side.root, { recursive: true, force: true });
