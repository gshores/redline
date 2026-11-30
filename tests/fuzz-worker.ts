import { parentPort, workerData } from "node:worker_threads";
import { runSeed } from "./fuzz";

const { seeds, ops } = workerData as { seeds: number[]; ops: number };
for (const seed of seeds) {
  const start = Date.now();
  const { count, converged } = runSeed(seed, ops);
  parentPort?.postMessage({
    seed,
    clients: count,
    converged,
    ms: Date.now() - start,
  });
}
