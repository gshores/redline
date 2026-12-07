import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  deleteElement,
  deleteSlide,
  getElement,
  moveElement,
  moveSlide,
  readDeck,
  updateElement,
} from "../src/shared/deck";
import { type Network, runSeed } from "./fuzz";

// The spec's target is 1,000 seeds of 10,000 operations. That takes a while,
// so `npm test` runs a smaller sample and `npm run test:fuzz` runs it all.
// FUZZ_FIRST and FUZZ_SEEDS run a slice, e.g. seeds 101 to 200.
const FULL = import.meta.env.MODE === "fuzz";
const FIRST = Number(process.env.FUZZ_FIRST ?? 1);
const SEEDS = Number(process.env.FUZZ_SEEDS ?? (FULL ? 1000 : 32));
const OPS = Number(process.env.FUZZ_OPS ?? (FULL ? 10_000 : 1000));
const RELAY_SEEDS = FULL ? 200 : 16;
const TIMEOUT = FULL ? 24 * 60 * 60 * 1000 : 5 * 60 * 1000;

interface SeedResult {
  seed: number;
  clients: number;
  stuck: number;
  converged: boolean;
  ms: number;
}

// Seeds are independent, so spread them over worker threads.
async function runInWorkers(seeds: number[], ops: number, network: Network) {
  const count = Math.max(1, Math.min(availableParallelism() - 1, seeds.length));
  const results: SeedResult[] = [];
  await Promise.all(
    Array.from({ length: count }, (_, i) => {
      const mine = seeds.filter((_, j) => j % count === i);
      return new Promise<void>((resolve, reject) => {
        const worker = new Worker(
          new URL("./fuzz-worker.mjs", import.meta.url),
          {
            workerData: { seeds: mine, ops, network },
          },
        );
        let done = 0;
        worker.on("message", (result: SeedResult) => {
          results.push(result);
          if (FULL)
            console.log(
              `${network} seed ${result.seed}: ${result.clients} clients, ${result.ms} ms, ${result.stuck} stuck before resync, ${result.converged ? "converged" : "DIVERGED"}`,
            );
          if (++done === mine.length) worker.terminate().then(() => resolve());
        });
        worker.once("error", reject);
        // A worker that dies without an error, e.g. out of memory, would
        // otherwise leave the test waiting until it times out.
        worker.once("exit", (code) => {
          if (done < mine.length)
            reject(new Error(`worker exited with code ${code}`));
        });
      });
    }),
  );
  return results;
}

describe("convergence fuzzing", () => {
  it("replays a seed exactly, so a failure can be debugged", () => {
    const first = runSeed(7, 100);
    const again = runSeed(7, 100);
    expect(first.converged).toBe(true);
    expect(again.state).toBe(first.state);
    expect(runSeed(8, 100).state).not.toBe(first.state);
  });

  it(
    `reaches the same state on ${SEEDS} seeds of ${OPS} operations with 2 to 16 clients`,
    async () => {
      const seeds = Array.from({ length: SEEDS }, (_, i) => FIRST + i);
      const results = await runInWorkers(seeds, OPS, "mesh");
      expect(results).toHaveLength(SEEDS);
      expect(results.filter((r) => !r.converged).map((r) => r.seed)).toEqual(
        [],
      );
    },
    TIMEOUT,
  );

  it(
    `settles without a resync when updates go through a server in order (${RELAY_SEEDS} seeds)`,
    async () => {
      const seeds = Array.from({ length: RELAY_SEEDS }, (_, i) => FIRST + i);
      const results = await runInWorkers(seeds, OPS, "relay");
      expect(results).toHaveLength(RELAY_SEEDS);
      expect(
        results.filter((r) => !r.converged || r.stuck > 0).map((r) => r.seed),
      ).toEqual([]);
    },
    TIMEOUT,
  );
});

// Jordan and Sam, each with the deck open, and a way to sync them once both
// have made a change.
function twoPeople() {
  const jordan = new Y.Doc();
  const slideId = addSlide(jordan);
  const boxId = addElement(jordan, slideId, { type: "text", text: "Old" })!;
  addElement(jordan, slideId, { type: "rect" });
  addElement(jordan, slideId, { type: "rect" });
  addSlide(jordan);
  addSlide(jordan);
  const sam = new Y.Doc();
  Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));
  const sync = () => {
    Y.applyUpdate(jordan, Y.encodeStateAsUpdate(sam));
    Y.applyUpdate(sam, Y.encodeStateAsUpdate(jordan));
  };
  return { jordan, sam, slideId, boxId, sync };
}

const slideIds = (doc: Y.Doc) => readDeck(doc).slides.map((s) => s.id);
const boxIds = (doc: Y.Doc) =>
  readDeck(doc).slides.flatMap((s) => s.elements.map((el) => el.id));

describe("moving the same slide or box at the same time", () => {
  it("shows one copy of a box two people reordered at once", () => {
    const { jordan, sam, boxId, sync } = twoPeople();
    moveElement(jordan, boxId, 2);
    moveElement(sam, boxId, 1);
    sync();
    expect(boxIds(jordan).filter((id) => id === boxId)).toHaveLength(1);
    expect(boxIds(jordan)).toHaveLength(3);
    expect(readDeck(sam)).toEqual(readDeck(jordan));
  });

  it("edits the copy everyone sees", () => {
    const { jordan, sam, slideId, boxId, sync } = twoPeople();
    moveSlide(jordan, slideId, 2);
    moveSlide(sam, slideId, 1);
    sync();
    updateElement(sam, boxId, { text: "New" });
    sync();
    expect(getElement(jordan, boxId)?.text).toBe("New");
    expect(
      readDeck(jordan).slides.find((s) => s.id === slideId)?.elements[0],
    ).toMatchObject({ id: boxId, text: "New" });
  });

  it("never brings an old copy back when the slide or box is moved or deleted again", () => {
    const { jordan, sam, slideId, boxId, sync } = twoPeople();
    moveSlide(jordan, slideId, 2);
    moveSlide(sam, slideId, 1);
    moveElement(jordan, boxId, 2);
    moveElement(sam, boxId, 1);
    sync();
    updateElement(jordan, boxId, { text: "New" });
    moveSlide(jordan, slideId, 0);
    moveElement(jordan, boxId, 2);
    sync();
    expect(slideIds(sam)[0]).toBe(slideId);
    expect(readDeck(sam).slides[0].elements[2]).toMatchObject({
      id: boxId,
      text: "New",
    });
    expect(readDeck(sam).slides).toHaveLength(3);
    expect(readDeck(sam).slides[0].elements).toHaveLength(3);

    deleteElement(sam, boxId);
    deleteSlide(sam, slideId);
    sync();
    expect(getElement(jordan, boxId)).toBeNull();
    expect(slideIds(jordan)).not.toContain(slideId);
  });
});
