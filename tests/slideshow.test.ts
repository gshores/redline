import { describe, expect, it } from "vitest";
import { nextIndex } from "../src/client/slideshowKeys";

const press = (key: string, index: number, count = 3) =>
  nextIndex({ key }, index, count);

describe("slide show keys", () => {
  it("moves on and back with PowerPoint's keys", () => {
    for (const key of [
      "ArrowRight",
      "ArrowDown",
      "PageDown",
      " ",
      "Enter",
      "n",
    ])
      expect(press(key, 1)).toBe(2);
    for (const key of ["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"])
      expect(press(key, 1)).toBe(0);
  });

  it("jumps to the first and last slide, and closes on Escape", () => {
    expect(press("Home", 2)).toBe(0);
    expect(press("End", 0)).toBe(2);
    expect(press("Escape", 1)).toBe("close");
  });

  it("shows the end screen after the last slide, then closes", () => {
    expect(press("ArrowRight", 2)).toBe(3);
    expect(press("ArrowRight", 3)).toBe("close");
    // Back from the end screen is the last slide.
    expect(press("ArrowLeft", 3)).toBe(2);
  });

  it("stays on the first slide going back", () => {
    expect(press("ArrowLeft", 0)).toBe(0);
  });

  it("leaves other keys and browser shortcuts alone", () => {
    expect(press("a", 1)).toBeNull();
    expect(press("F5", 1)).toBeNull();
    expect(nextIndex({ key: "p", ctrlKey: true }, 1, 3)).toBeNull();
    expect(nextIndex({ key: "n", metaKey: true }, 1, 3)).toBeNull();
    expect(nextIndex({ key: "ArrowLeft", altKey: true }, 1, 3)).toBeNull();
  });
});
