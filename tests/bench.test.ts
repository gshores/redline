import { describe, expect, it } from "vitest";
import { parseBenchArgs, parseDiffArgs } from "../bench/args";
import { pinned } from "../bench/fixtures";
import { codePaths, refLabel } from "../bench/refs";
import { scenarios } from "../bench/scenarios";
import {
  changePercent,
  formatChange,
  median,
  percentile,
  summarize,
  table,
  verdict,
} from "../bench/stats";

describe("bench stats", () => {
  it("takes the median of odd and even counts, in any order", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
  });

  it("takes percentiles by nearest rank", () => {
    const tens = Array.from({ length: 10 }, (_, i) => (i + 1) * 10);
    expect(percentile(tens, 10)).toBe(10);
    expect(percentile(tens, 90)).toBe(90);
    expect(percentile(tens, 50)).toBe(50);
    // With two samples, the spread is just the two.
    expect(summarize([5, 1])).toEqual({ median: 3, p10: 1, p90: 5 });
  });

  it("calls a change noise when the two runs' spreads overlap", () => {
    expect(verdict([10, 11, 12, 13], [12.5, 13.5, 14.5, 15.5])).toBe(
      "within noise",
    );
    expect(verdict([10, 10.1, 10.2], [5, 5.1, 5.2])).toBe("faster");
    expect(verdict([10, 10.1, 10.2], [20, 20.1, 20.2])).toBe("slower");
    // A wide run that reaches the other is noise, however far its median.
    expect(verdict([10, 10, 10], [8, 30, 40])).toBe("within noise");
    expect(verdict([4, 4], [4, 4])).toBe("within noise");
  });

  it("calls a change under 1% noise, even when the spreads don't meet", () => {
    expect(verdict([100, 100], [100.5, 100.5])).toBe("within noise");
    expect(verdict([100, 100], [98, 98])).toBe("faster");
  });

  it("gives the change in percent", () => {
    expect(changePercent(10, 12)).toBeCloseTo(20);
    expect(changePercent(10, 5)).toBe(-50);
    expect(changePercent(0, 0)).toBe(0);
    expect(formatChange(20)).toBe("+20.0%");
    expect(formatChange(-3.25)).toBe("-3.3%");
    expect(formatChange(Infinity)).toBe("n/a");
  });

  it("lines up a table", () => {
    expect(
      table(
        ["name", "ms"],
        [
          ["a", "1.5"],
          ["longer", "10"],
        ],
      ),
    ).toBe("name     ms\n------  ---\na       1.5\nlonger   10");
  });
});

describe("bench command lines", () => {
  it("reads npm run bench's", () => {
    expect(parseBenchArgs([])).toEqual({
      label: "latest",
      root: null,
      filter: null,
      quick: false,
      out: null,
    });
    expect(
      parseBenchArgs([
        "before",
        "--quick",
        "--filter",
        "accept",
        "--root",
        "x",
      ]),
    ).toEqual({
      label: "before",
      root: "x",
      filter: "accept",
      quick: true,
      out: null,
    });
    expect(() => parseBenchArgs(["--filter"])).toThrow("needs a value");
    expect(() => parseBenchArgs(["--fast"])).toThrow("Unknown option");
  });

  it("reads npm run bench:diff's", () => {
    expect(parseDiffArgs(["main"])).toEqual({
      base: "main",
      head: null,
      filter: null,
      quick: false,
      rounds: null,
    });
    expect(
      parseDiffArgs(["--quick", "main", "HEAD~2", "--rounds", "5"]),
    ).toEqual({
      base: "main",
      head: "HEAD~2",
      filter: null,
      quick: true,
      rounds: 5,
    });
    expect(() => parseDiffArgs([])).toThrow("Usage");
    expect(() => parseDiffArgs(["a", "b", "c"])).toThrow("Usage");
    expect(() => parseDiffArgs(["main", "--rounds", "0"])).toThrow("--rounds");
    expect(() => parseDiffArgs(["main", "--filter", "--quick"])).toThrow(
      "needs a value",
    );
  });
});

describe("bench refs", () => {
  it("takes the code the bench loads and leaves the rest", () => {
    expect(
      codePaths([
        "src/shared/deck.ts",
        "src/server/app.ts",
        "src/client/transitionFrames.ts",
        "src/client/App.tsx",
        "src/client/vite-env.d.ts",
        "src/client/styles.css",
        "tests/fuzz.ts",
        "tests/random.ts",
        "tests/deck.test.ts",
      ]),
    ).toEqual([
      "src/shared/deck.ts",
      "src/server/app.ts",
      "src/client/transitionFrames.ts",
      "tests/fuzz.ts",
      "tests/random.ts",
    ]);
  });

  it("names a ref so it fits in a file name", () => {
    expect(refLabel("origin/main~2")).toBe("origin_main_2");
    expect(refLabel("v1.0")).toBe("v1.0");
  });
});

describe("bench fixtures and scenarios", () => {
  it("pins ids and clocks while building, then puts them back", () => {
    const { randomUUID } = crypto;
    const { now } = Date;
    const a = pinned(1, () => [crypto.randomUUID(), Date.now()]);
    const b = pinned(1, () => [crypto.randomUUID(), Date.now()]);
    expect(a).toEqual(b);
    expect(crypto.randomUUID).toBe(randomUUID);
    expect(Date.now).toBe(now);
  });

  it("gives every scenario its own name, so runs can be matched up", () => {
    const names = scenarios.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
