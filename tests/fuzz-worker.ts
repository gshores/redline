import { parentPort, workerData } from "node:worker_threads";
import { runSeed } from "./fuzz";

const { seeds, ops } = workerData as { seeds: number[]; ops: number };
const failed = seeds.filter((seed) => !runSeed(seed, ops).converged);
parentPort?.postMessage({ ran: seeds.length, failed });
