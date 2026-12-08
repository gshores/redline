import { describe, expect, it } from "vitest";
import { isForTheBox, slideAfterKey } from "../src/client/editorKeys";
import { boxLabel } from "../src/client/SlideCanvas";
import { defaultElement, withDefaults } from "../src/shared/deck";

// Just what the check reads of an element.
const focused = (tagName: string, className = "") => ({
  tagName,
  classList: { contains: (c: string) => className.split(" ").includes(c) },
});

describe("the editor's keys", () => {
  it("act on the selected box from the page or a box", () => {
    expect(isForTheBox(focused("BODY"))).toBe(true);
    expect(isForTheBox(focused("DIV", "hit"))).toBe(true);
    expect(isForTheBox(focused("DIV", "hit empty"))).toBe(true);
  });

  it("leave buttons, lists, menus and the rest their own keys", () => {
    // An arrow on the font list, or Delete on Accept, used to move or delete
    // the selected box.
    for (const [tag, className] of [
      ["BUTTON", ""],
      ["SELECT", ""],
      ["INPUT", ""],
      ["TEXTAREA", "text-editor"],
      ["SUMMARY", ""],
      ["A", ""],
      ["DIV", "thumb-image"],
      ["DIV", "step-row"],
      ["DIV", "compare"],
      ["SECTION", "panel agents-panel"],
    ])
      expect(isForTheBox(focused(tag, className))).toBe(false);
  });
});

describe("the slide list's keys", () => {
  it("move up and down the slides, and to the ends", () => {
    expect(slideAfterKey("ArrowDown", 1, 4)).toBe(2);
    expect(slideAfterKey("ArrowUp", 1, 4)).toBe(0);
    expect(slideAfterKey("Home", 2, 4)).toBe(0);
    expect(slideAfterKey("End", 0, 4)).toBe(3);
  });

  it("stop at the first and last slide", () => {
    expect(slideAfterKey("ArrowUp", 0, 4)).toBe(0);
    expect(slideAfterKey("ArrowDown", 3, 4)).toBe(3);
  });

  it("leave other keys alone", () => {
    for (const key of ["Enter", " ", "Delete", "ArrowLeft", "a", "toString"])
      expect(slideAfterKey(key, 1, 4)).toBeNull();
  });
});

describe("a box's name for screen readers", () => {
  const box = (fields: object) =>
    withDefaults({ ...defaultElement("text"), id: "b", ...fields });

  it("is its kind and the first line of its text", () => {
    expect(boxLabel(box({ text: "Quarterly results\nUp 12%" }))).toBe(
      "Text box: Quarterly results",
    );
    expect(boxLabel(box({ type: "rect", text: "" }))).toBe("Rectangle");
  });
});
