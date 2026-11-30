import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

// The spec's target is 1,000 seeds of 10,000 operations. That takes a while,
// so `npm test` runs a smaller sample and `npm run test:fuzz` runs it all.
// FUZZ_FIRST and FUZZ_SEEDS run a slice, e.g. seeds 101 to 200.
const FULL = import.meta.env.MODE === "fuzz";
const FIRST = Number(process.env.FUZZ_FIRST ?? 1);
const SEEDS = Number(process.env.FUZZ_SEEDS ?? (FULL ? 1000 : 32));
const OPS = Number(process.env.FUZZ_OPS ?? (FULL ? 10_000 : 1000));

interface SeedResult {
  seed: number;
  clients: number;
  converged: boolean;
  ms: number;
}

// Seeds are independent, so spread them over worker threads.
async function runInWorkers(seeds: number[], ops: number) {
  const count = Math.max(1, Math.min(availableParallelism() - 1, seeds.length));
  const results: SeedResult[] = [];
  await Promise.all(
    Array.from({ length: count }, (_, i) => {
      const mine = seeds.filter((_, j) => j % count === i);
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(
          new URL("./fuzz-worker.mjs", import.meta.url),
          {
            workerData: { seeds: mine, ops },
          },
        );
        let done = 0;
        worker.on("message", (result: SeedResult) => {
          results.push(result);
          if (FULL)
            console.log(
              `seed ${result.seed}: ${result.clients} clients, ${result.ms} ms, ${result.converged ? "converged" : "DIVERGED"}`,
            );
          if (++done === mine.length) worker.terminate().then(() => resolve());
        });
        worker.once("error", reject);
      });
    }),
  );
  return results;
}

describe("convergence fuzzing", () => {
  it(
    `reaches the same state on ${SEEDS} seeds of ${OPS} operations with 2 to 16 clients`,
    async () => {
      const seeds = Array.from({ length: SEEDS }, (_, i) => FIRST + i);
      const results = await runInWorkers(seeds, OPS);
      expect(results).toHaveLength(SEEDS);
      expect(results.filter((r) => !r.converged).map((r) => r.seed)).toEqual(
        [],
      );
    },
    24 * 60 * 60 * 1000,
  );
});
