import { describe, expect, it } from "vitest";
import {
  isFoldKey,
  RIBBON_KEY,
  ribbonOpen,
  saveRibbon,
} from "../src/client/Ribbon";

function memoryStorage(saved: Record<string, string> = {}) {
  const items = new Map(Object.entries(saved));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

const press = (key: string, mods: Partial<Record<string, boolean>> = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("folding the ribbon", () => {
  it("starts open and remembers being folded in this browser", () => {
    const storage = memoryStorage();
    expect(ribbonOpen(storage)).toBe(true);
    saveRibbon(storage, false);
    expect(storage.items.get(RIBBON_KEY)).toBe("folded");
    expect(ribbonOpen(storage)).toBe(false);
    saveRibbon(storage, true);
    expect(ribbonOpen(storage)).toBe(true);
  });

  it("stays open for anything else in storage", () => {
    for (const junk of ["", "hidden", "false", "0"])
      expect(ribbonOpen(memoryStorage({ [RIBBON_KEY]: junk }))).toBe(true);
  });

  it("folds on Ctrl+F1 or Cmd+F1 and nothing else", () => {
    expect(isFoldKey(press("F1", { ctrlKey: true }))).toBe(true);
    expect(isFoldKey(press("F1", { metaKey: true }))).toBe(true);
    expect(isFoldKey(press("F1"))).toBe(false);
    expect(isFoldKey(press("F1", { ctrlKey: true, shiftKey: true }))).toBe(
      false,
    );
    expect(isFoldKey(press("F1", { ctrlKey: true, altKey: true }))).toBe(false);
    expect(isFoldKey(press("F2", { ctrlKey: true }))).toBe(false);
  });
});
