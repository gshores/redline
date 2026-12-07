import { describe, expect, it } from "vitest";
import { markMine, MINE_KEY, readMine } from "../src/shared/mine";

function memoryStorage(saved: Record<string, string> = {}) {
  const items = new Map(Object.entries(saved));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("agents marked as mine in this browser", () => {
  it("marks and unmarks agents by name", () => {
    const storage = memoryStorage();
    expect(readMine(storage)).toEqual([]);
    expect(markMine(storage, "Gabe's Claude", true)).toEqual(["Gabe's Claude"]);
    // Marking twice keeps one.
    markMine(storage, "Gabe's Claude", true);
    markMine(storage, "Laptop Claude", true);
    expect(readMine(storage)).toEqual(["Gabe's Claude", "Laptop Claude"]);
    expect(markMine(storage, "Gabe's Claude", false)).toEqual([
      "Laptop Claude",
    ]);
    expect(storage.items.get(MINE_KEY)).toBe('["Laptop Claude"]');
  });

  it("ignores anything in storage that isn't a list of names", () => {
    for (const junk of ["{", '"Claude"', '{"a":1}', "null"])
      expect(readMine(memoryStorage({ [MINE_KEY]: junk }))).toEqual([]);
    expect(
      readMine(memoryStorage({ [MINE_KEY]: '["Claude", 3, null, "Sam"]' })),
    ).toEqual(["Claude", "Sam"]);
    // And marking over junk starts a fresh list.
    const storage = memoryStorage({ [MINE_KEY]: "{" });
    expect(markMine(storage, "Claude", true)).toEqual(["Claude"]);
  });
});
