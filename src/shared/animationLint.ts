import { EFFECTS, timeline } from "./animations";
import type { Slide, SlideElement } from "./deck";
import type { LintIssue } from "./lint";

const overlap = (a: SlideElement, b: SlideElement) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// Common mistakes in a slide's animations: a step on a box that's gone, a
// box brought in while it's showing or taken out once it's gone, and text
// moving in or out over another box at the same moment, which no one can
// read.
export function lintAnimations(slide: Slide, number: number): LintIssue[] {
  const issues: LintIssue[] = [];
  const at = (elementId: string, message: string) =>
    issues.some((i) => i.elementId === elementId && i.message === message) ||
    issues.push({
      kind: "animation",
      slideId: slide.id,
      slideNumber: number,
      elementId,
      message,
    });
  const boxes = new Map(slide.elements.map((el) => [el.id, el]));
  const name = (n: number) => `Animation ${n + 1}`;

  // Whether each box shows, step by step: it starts hidden if the first
  // step that shows or hides it brings it in.
  const showing = new Map<string, boolean>();
  slide.animations.forEach((step, i) => {
    if (!boxes.has(step.elementId)) {
      at(
        step.elementId,
        `${name(i)} is for a box that's no longer on the slide.`,
      );
      return;
    }
    const cls = EFFECTS[step.effect].class;
    if (cls !== "entrance" && cls !== "exit") return;
    if (!showing.has(step.elementId)) {
      showing.set(step.elementId, cls === "exit");
      if (cls === "exit" && i === 0 && step.trigger !== "onClick")
        at(
          step.elementId,
          `${name(i)} takes the box out as the slide starts, with no entrance, so no one sees it. Start it on click, or give the box an entrance first.`,
        );
    }
    if (cls === "entrance" && showing.get(step.elementId))
      at(step.elementId, `${name(i)} brings in a box that's already showing.`);
    if (cls === "exit" && !showing.get(step.elementId))
      at(step.elementId, `${name(i)} takes out a box that has already left.`);
    showing.set(step.elementId, cls === "entrance");
  });

  // Text coming, going or moving over another box that's doing the same.
  const moving = (step: number) =>
    EFFECTS[slide.animations[step].effect].class !== "emphasis";
  for (const click of timeline(slide)) {
    const parts = click.parts.filter((p) => moving(p.step));
    parts.forEach((a, i) => {
      for (const b of parts.slice(i + 1)) {
        if (a.elementId === b.elementId) continue;
        const [ea, eb] = [boxes.get(a.elementId), boxes.get(b.elementId)];
        if (!ea || !eb || !(ea.text || eb.text) || !overlap(ea, eb)) continue;
        if (a.start < b.end && b.start < a.end)
          at(
            b.elementId,
            `${name(b.step)} plays over the same spot as ${name(a.step).toLowerCase()} at the same moment, so the text is hard to read. Start one after the other.`,
          );
      }
    });
  }
  return issues;
}
