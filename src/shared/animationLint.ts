import { EFFECTS, type Part, timeline } from "./animations";
import type { Slide, SlideElement } from "./deck";
import type { LintIssue } from "./lint";

const overlap = (a: SlideElement, b: SlideElement) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const holds = (outer: SlideElement, inner: SlideElement) =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

// Whether two boxes moving at once make text hard to read. A box with no
// text that holds the other is the card the text sits on, built in with it
// on purpose.
export function clash(a: SlideElement, b: SlideElement): boolean {
  if (!(a.text || b.text) || !overlap(a, b)) return false;
  return !((!a.text && holds(a, b)) || (!b.text && holds(b, a)));
}

// Common mistakes in a slide's animations: a step on a box that's gone, a
// box brought in while it's showing or taken out once it's gone, and text
// moving in or out over another box at the same moment, which no one can
// read.
export function lintAnimations(slide: Slide, number: number): LintIssue[] {
  const issues: LintIssue[] = [];
  const seen = new Set<string>();
  const at = (elementId: string, message: string) => {
    const key = JSON.stringify([elementId, message]);
    if (seen.has(key)) return;
    seen.add(key);
    issues.push({
      kind: "animation",
      slideId: slide.id,
      slideNumber: number,
      elementId,
      message,
    });
  };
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
  // A step that goes by paragraph has a part per paragraph, so comparing
  // every pair of parts took seconds on long text. Instead, each part is
  // only checked against the steps before it in its click, and only when
  // it starts before something earlier ends. Each step's parts in a click
  // share its duration and start one after another (see timeline), so the
  // first that overlaps it is found by binary search. Issues come out in
  // the order comparing every pair would find them: by the earlier part,
  // then the later one.
  const moving = (step: number) =>
    EFFECTS[slide.animations[step].effect].class !== "emphasis";
  for (const click of timeline(slide)) {
    const parts = click.parts.filter((p) => moving(p.step));
    // Each step's parts are side by side in the click.
    const runs: { from: number; to: number }[] = [];
    parts.forEach((p, i) => {
      if (i > 0 && parts[i - 1].step === p.step) runs[runs.length - 1].to++;
      else runs.push({ from: i, to: i + 1 });
    });
    const found: { a: Part; b: Part; i: number; j: number }[] = [];
    let latestEnd = -Infinity;
    for (const run of runs) {
      for (let j = run.from; j < run.to; j++) {
        const b = parts[j];
        if (b.start < latestEnd) {
          for (const earlier of runs) {
            if (earlier === run) break;
            const i = firstEndingAfter(parts, earlier, b.start);
            if (i === earlier.to) continue;
            const a = parts[i];
            if (a.elementId === b.elementId || !(a.start < b.end)) continue;
            const [ea, eb] = [boxes.get(a.elementId), boxes.get(b.elementId)];
            if (!ea || !eb || !clash(ea, eb)) continue;
            found.push({ a, b, i, j });
          }
        }
        latestEnd = Math.max(latestEnd, b.end);
      }
    }
    found.sort((x, y) => x.i - y.i || x.j - y.j);
    for (const { a, b } of found)
      at(
        b.elementId,
        `${name(b.step)} plays over the same spot as ${name(a.step).toLowerCase()} at the same moment, so the text is hard to read. Start one after the other.`,
      );
  }
  return issues;
}

// The first part in the run that ends after `time`, or `run.to` if none.
function firstEndingAfter(
  parts: Part[],
  run: { from: number; to: number },
  time: number,
): number {
  let [lo, hi] = [run.from, run.to];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (parts[mid].end > time) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
