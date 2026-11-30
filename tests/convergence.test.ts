import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";

// The spec's target is 1,000 seeds of 10,000 operations. That takes a while,
// so `npm test` runs a smaller sample and `npm run test:fuzz` runs it all.
const FULL = import.meta.env.MODE === "fuzz";
const SEEDS = Number(process.env.FUZZ_SEEDS ?? (FULL ? 1000 : 32));
const OPS = Number(process.env.FUZZ_OPS ?? (FULL ? 10_000 : 1000));

// Seeds are independent, so spread them over worker threads.
function runInWorkers(seeds: number[], ops: number) {
  const workers = Math.max(
    1,
    Math.min(availableParallelism() - 1, seeds.length),
  );
  return Promise.all(
    Array.from(
      { length: workers },
      (_, i) =>
        new Promise<{ ran: number; failed: number[] }>((resolve, reject) => {
          const worker = new Worker(
            new URL("./fuzz-worker.mjs", import.meta.url),
            {
              workerData: {
                seeds: seeds.filter((_, j) => j % workers === i),
                ops,
              },
            },
          );
          worker.once("message", resolve);
          worker.once("error", reject);
        }),
    ),
  );
}

describe("convergence fuzzing", () => {
  it(
    `reaches the same state on ${SEEDS} seeds of ${OPS} operations with 2 to 16 clients`,
    async () => {
      const seeds = Array.from({ length: SEEDS }, (_, i) => i + 1);
      const results = await runInWorkers(seeds, OPS);
      expect(results.reduce((n, r) => n + r.ran, 0)).toBe(SEEDS);
      expect(results.flatMap((r) => r.failed)).toEqual([]);
    },
    24 * 60 * 60 * 1000,
  );
});
