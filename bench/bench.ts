// Times Redline on large decks. Run with `npm run bench -- [label]`.
// Prints a table and writes every sample to bench/results/<label>.json.
// `npm run bench:diff` runs this too, once per ref, with --root pointing at
// that ref's code and --out at a file for the samples.
//
// Options: --filter <text> runs only scenarios whose name has it, --quick
// spends less time on each.
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseBenchArgs } from "./args";
import type { Load } from "./fixtures";
import { type Context, type Measure, scenarios, type Timed } from "./scenarios";
import { formatNumber, summarize } from "./stats";

export interface Result {
  name: string;
  unit: string;
  samples: number[];
  // How many times it ran while being timed.
  runs: number;
  // Why it couldn't run, such as code an older ref doesn't have.
  error?: string;
}

// Fast calls are timed in batches of at least this long, so the clock's
// resolution doesn't matter.
const BATCH_MS = 5;

async function sample(t: Timed, budgetMs: number, warmups: number) {
  const call = async () => {
    await t.before?.();
    const start = performance.now();
    const out = t.run();
    if (out instanceof Promise) await out;
    return performance.now() - start;
  };
  if (t.once) return { samples: [await call()], runs: 1 };
  await t.before?.();
  const first = t.run();
  const async = first instanceof Promise;
  if (async) await first;
  for (let i = 1; i < warmups; i++) await call();
  const batched = !async && !t.before;
  let per = 1;
  while (batched && per < 1e6) {
    const start = performance.now();
    for (let i = 0; i < per; i++) t.run();
    if (performance.now() - start >= BATCH_MS) break;
    per *= 2;
  }
  const samples: number[] = [];
  const begin = performance.now();
  // At least five samples, or two for calls that take seconds.
  const enough = () => {
    const spent = performance.now() - begin;
    return (
      (samples.length >= 5 && spent >= budgetMs) ||
      (samples.length >= 2 && spent >= 5 * budgetMs)
    );
  };
  while (!enough()) {
    if (!batched) {
      samples.push(await call());
      continue;
    }
    const start = performance.now();
    for (let i = 0; i < per; i++) t.run();
    samples.push((performance.now() - start) / per);
  }
  return { samples, runs: samples.length * per };
}

async function runScenarios(
  root: string,
  options: { filter: string | null; quick: boolean },
  onResult: (result: Result) => void = () => {},
): Promise<Result[]> {
  const load: Load = (path) => import(pathToFileURL(resolve(root, path)).href);
  const filter = options.filter?.toLowerCase();
  const chosen = scenarios.filter(
    (s) => !filter || s.name.toLowerCase().includes(filter),
  );
  const budgetMs = options.quick ? 100 : 400;
  const warmups = options.quick ? 1 : 3;
  let memo = new Map<string, Promise<unknown>>();
  const cleanups: (() => unknown)[] = [];
  let group = "";
  const endGroup = async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
    memo = new Map();
  };
  const ctx: Context = {
    load,
    quick: options.quick,
    shared<T>(key: string, build: () => T | Promise<T>) {
      if (!memo.has(key)) memo.set(key, Promise.resolve().then(build));
      return memo.get(key) as Promise<T>;
    },
    cleanup: (fn) => cleanups.push(fn),
  };
  const results: Result[] = [];
  for (const scenario of chosen) {
    if (scenario.group !== group) {
      await endGroup();
      group = scenario.group;
    }
    let result: Result;
    try {
      const measure: Measure = await scenario.measure(ctx);
      result =
        "value" in measure
          ? {
              name: scenario.name,
              unit: measure.unit,
              samples: [measure.value],
              runs: 1,
            }
          : {
              name: scenario.name,
              unit: "ms",
              ...(await sample(measure, budgetMs, warmups)),
            };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      result = { name: scenario.name, unit: "", samples: [], runs: 0, error };
    }
    results.push(result);
    onResult(result);
  }
  await endGroup();
  return results;
}

const NAME_WIDTH = 78;

function line(cells: string[]) {
  const [name, ...rest] = cells;
  return [name.padEnd(NAME_WIDTH), ...rest.map((c) => c.padStart(10))]
    .join(" ")
    .trimEnd();
}

const firstLine = (text: string) => text.split("\n")[0].slice(0, 100);

function row(result: Result) {
  if (result.error)
    return `${line([result.name, "n/a"])}  ${firstLine(result.error)}`;
  const s = summarize(result.samples);
  return line([
    result.name,
    formatNumber(s.median),
    result.samples.length > 1 ? formatNumber(s.p90) : "",
    result.unit,
    result.runs > 1 ? String(result.runs) : "",
  ]);
}

async function main() {
  const args = parseBenchArgs(process.argv.slice(2));
  const root = args.root ?? process.cwd();
  if (args.out) {
    const results = await runScenarios(root, args);
    writeFileSync(args.out, JSON.stringify(results));
    return;
  }
  if (!(globalThis as { gc?: unknown }).gc)
    console.log("Heap numbers are rough: run node with --expose-gc.\n");
  console.log(line(["scenario", "median", "p90", "unit", "runs"]));
  console.log("-".repeat(NAME_WIDTH + 44));
  const results = await runScenarios(root, args, (r) => console.log(row(r)));
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(
    new URL(`./results/${args.label}.json`, import.meta.url),
    JSON.stringify(
      {
        label: args.label,
        date: new Date().toISOString(),
        node: process.version,
        cpu: cpus()[0].model,
        quick: args.quick,
        results,
      },
      null,
      2,
    ) + "\n",
  );
}

if (process.argv[1]?.endsWith("bench.ts")) {
  await main();
  // The agents' server can leave timers behind.
  process.exit(0);
}
