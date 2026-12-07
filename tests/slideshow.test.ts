import { describe, expect, it } from "vitest";
import { nextIndex, type OnSlide, showStep } from "../src/client/slideshowKeys";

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

describe("slide show clicks", () => {
  // On slide 2 of a show, with three clicks of animations.
  const at = (fields: Partial<OnSlide>): OnSlide => ({
    index: 1,
    transitioning: false,
    playing: false,
    done: 0,
    clicks: 3,
    startsItself: false,
    ...fields,
  });

  it("plays each click before moving on, and finishes what's playing first", () => {
    const on = (fields: Partial<OnSlide>) => showStep(2, false, at(fields));
    expect(on({ transitioning: true })).toBe("arrive");
    expect(on({})).toBe("play");
    expect(on({ playing: true, done: 1 })).toBe("finish");
    expect(on({ done: 3 })).toBe("go");
    expect(on({ clicks: 0 })).toBe("go");
  });

  it("goes back a click at a time, but not past one that played by itself", () => {
    const back = (fields: Partial<OnSlide>) => showStep(0, true, at(fields));
    expect(back({ done: 2 })).toBe("undo");
    expect(back({ done: 2, playing: true })).toBe("unplay");
    expect(back({ done: 0 })).toBe("go");
    expect(back({ done: 1, startsItself: true })).toBe("go");
    expect(back({ done: 0, playing: true, startsItself: true })).toBe("go");
    expect(back({ done: 2, transitioning: true })).toBe("go");
    // On the first slide, back undoes clicks, then has nowhere to go.
    expect(showStep(0, true, at({ index: 0, done: 2 }))).toBe("undo");
    expect(showStep(0, true, at({ index: 0, done: 0 }))).toBe("stay");
  });

  it("jumps to another slide whatever is playing", () => {
    expect(showStep(3, false, at({ playing: true }))).toBe("go");
  });
});
