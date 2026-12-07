import { describe, expect, it } from "vitest";
import { lintAnimations } from "../src/shared/animationLint";
import {
  animationsWithDefaults,
  EFFECT_TYPES,
  EFFECTS,
  timeline,
  TRIGGERS,
} from "../src/shared/animations";
import {
  defaultElement,
  type Slide,
  type SlideElement,
  withDefaults,
} from "../src/shared/deck";
import type { LintIssue } from "../src/shared/lint";
import {
  type Motion,
  paragraphRects,
  partMotion,
  type Progress,
  slideMotion,
} from "../src/shared/motion";
import { type Rng, rng } from "./random";

// lintAnimations compared every pair of moving parts in a click, and
// slideMotion filtered every part once per box and once per paragraph. A
// step that goes by paragraph has a part per paragraph, so long text took
// seconds. These are the old versions, to check the faster ones return
// exactly the same.

const overlap = (a: SlideElement, b: SlideElement) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function lintAnimationsBefore(slide: Slide, number: number): LintIssue[] {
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

const NOTHING = { hidden: false, opacity: 1, transform: "" };

function slideMotionBefore(slide: Slide, click: number, t: number): Motion {
  const clicks = timeline(slide);
  const progress: Progress[] = clicks.flatMap((c, i) =>
    [...c.parts]
      .sort((a, b) => a.start - b.start)
      .map((part) => ({
        part,
        p:
          i < click
            ? 1
            : i > click ||
                t < part.start ||
                (t === part.start && part.end > part.start)
              ? null
              : part.end > part.start
                ? Math.min(
                    1,
                    Math.max(0, (t - part.start) / (part.end - part.start)),
                  )
                : 1,
      })),
  );
  const motion: Motion = {};
  for (const el of slide.elements) {
    const mine = progress.filter((x) => x.part.elementId === el.id);
    if (mine.length === 0) continue;
    const rect = { x: el.x, y: el.y, w: el.w, h: el.h };
    const box =
      partMotion(
        slide,
        mine.filter((x) => x.part.paragraph === null),
        rect,
        el.id,
      ) ?? NOTHING;
    const byParagraph = mine.filter((x) => x.part.paragraph !== null);
    if (byParagraph.length === 0) {
      motion[el.id] = { box };
      continue;
    }
    const rects = paragraphRects(slide, el.id);
    const of = (k: number) => byParagraph.filter((x) => x.part.paragraph === k);
    motion[el.id] = {
      box,
      shape: partMotion(slide, of(0), rect, el.id) ?? NOTHING,
      paragraphs: rects.map(
        (r, k) => partMotion(slide, of(k), r, `${el.id}${k}`) ?? NOTHING,
      ),
    };
  }
  return motion;
}

function slideOf(
  elements: SlideElement[],
  animations: Partial<Slide["animations"][number]>[],
): Slide {
  return {
    id: "slide",
    background: "#ffffff",
    notes: "",
    transition: { type: "none", option: "", duration: 0 },
    animations: animationsWithDefaults(animations),
    elements,
  } as Slide;
}

// A slide with a few boxes, some overlapping, some with text of up to many
// paragraphs, and steps of every kind, some on boxes that are gone.
function randomSlide(r: Rng): Slide {
  const long = r.chance(0.2);
  const elements = Array.from({ length: 1 + r.int(6) }, (_, i) => {
    const text = r.chance(0.3)
      ? ""
      : Array.from({ length: 1 + r.int(long ? 40 : 6) }, (_, k) =>
          r.chance(0.1) ? "" : `line ${k}`,
        ).join("\n");
    return withDefaults({
      ...defaultElement(r.chance(0.6) ? "text" : "rect"),
      id: `box${i}`,
      text,
      x: r.int(4) * 100,
      y: r.int(3) * 100,
      w: 1 + r.int(400),
      h: 1 + r.int(300),
    });
  });
  const ids = [...elements.map((el) => el.id), "gone"];
  const animations = Array.from({ length: r.int(16) }, (_, i) => ({
    id: `s${i}`,
    elementId: r.pick(ids),
    effect: r.pick(EFFECT_TYPES),
    trigger: r.chance(0.4) ? "withPrevious" : r.pick(TRIGGERS),
    delay: r.pick([0, 0, 0, 100, 250, 500, 1500]),
    duration: r.pick([0, 250, 500, 500, 1000, 2000]),
    byParagraph: r.chance(0.5),
  }));
  return slideOf(elements, animations);
}

describe("animation speed-ups keep the same results", () => {
  it("lintAnimations finds the same issues in the same order", () => {
    const r = rng(41);
    let withOverlaps = 0;
    for (let n = 0; n < 4000; n++) {
      const slide = randomSlide(r);
      const before = lintAnimationsBefore(slide, 3);
      expect(lintAnimations(slide, 3)).toEqual(before);
      if (before.filter((i) => i.message.includes("same spot")).length > 1)
        withOverlaps++;
    }
    // Enough slides have text playing over text more than once for the
    // order to be checked.
    expect(withOverlaps).toBeGreaterThan(300);
  });

  it("slideMotion shows every box the same way at every moment", () => {
    const r = rng(42);
    for (let n = 0; n < 1500; n++) {
      const slide = randomSlide(r);
      const clicks = timeline(slide);
      for (let k = 0; k < 4; k++) {
        const click = r.int(clicks.length + 1);
        const parts = clicks[click]?.parts ?? [];
        const t = r.chance(0.5)
          ? r.pick([-1, 0, r.int(5000)])
          : r.chance(0.5)
            ? (r.pick(parts)?.start ?? 0)
            : (r.pick(parts)?.end ?? 0);
        expect(slideMotion(slide, click, t)).toEqual(
          slideMotionBefore(slide, click, t),
        );
      }
    }
  });

  // Two overlapping boxes of 400 paragraphs, 40 steps by paragraph that
  // each start with the one before: 16,000 parts in one click. Comparing
  // every pair took about 10 s.
  it("handles thousands of paragraphs quickly", () => {
    const text = Array.from({ length: 400 }, () => "a").join("\n");
    const elements = [0, 1].map((i) =>
      withDefaults({
        ...defaultElement("text"),
        id: `t${i}`,
        text,
        x: 10,
        y: 10,
        w: 400,
        h: 400,
      }),
    );
    const slide = slideOf(
      elements,
      Array.from({ length: 40 }, (_, i) => ({
        id: `s${i}`,
        elementId: `t${i % 2}`,
        effect: "fade" as const,
        trigger: "withPrevious" as const,
        byParagraph: true,
      })),
    );
    expect(timeline(slide)[0].parts).toHaveLength(16_000);
    let start = performance.now();
    expect(lintAnimations(slide, 1)).toHaveLength(77);
    expect(performance.now() - start).toBeLessThan(1000);
    start = performance.now();
    slideMotion(slide, 0, 100);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
