import { parentPort, workerData } from "node:worker_threads";
import { type Network, runSeed } from "./fuzz";

const { seeds, ops, network } = workerData as {
  seeds: number[];
  ops: number;
  network: Network;
};
for (const seed of seeds) {
  const start = Date.now();
  const { count, stuck, converged } = runSeed(seed, ops, network);
  parentPort?.postMessage({
    seed,
    clients: count,
    stuck,
    converged,
    ms: Date.now() - start,
  });
}
