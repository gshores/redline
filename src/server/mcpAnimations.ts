import { z } from "zod";
import {
  type AnimationStep,
  animationsWithDefaults,
  clickNumbers,
  EFFECT_TYPES,
  EFFECTS,
  type EffectType,
  MAX_PATH_POINTS,
  MAX_STEPS,
  MAX_TIME,
  PULSE_COLOR,
  timeline,
  TRIGGERS,
} from "../shared/animations";
import type { Slide } from "../shared/deck";
import { momentAt, slideAtStart, slideMotion } from "../shared/motion";
import { renderSlideSvg } from "../shared/render";
import { morphFrame, seedOf, transitionPlan } from "../client/transitionFrames";

// What agents read about animations, in tool descriptions and in
// list_animations.
export const ANIMATIONS_GUIDE =
  'A slide\'s animations are one ordered list of steps, like PowerPoint\'s Animation Pane; each moves one box. An entrance brings a box in (a box whose first step is an entrance is hidden until it plays), an exit takes it out, an emphasis draws the eye to it, and a path moves it. Each step starts "onClick" (the presenter clicks), "withPrevious" (at the same moment as the step before) or "afterPrevious" (once everything before it in that click has ended), then waits `delay` ms and runs `duration` ms. Steps before the first onClick play as the slide comes on. `byParagraph` brings text in a paragraph at a time, each its own click when the step is onClick. To build a slide up point by point, give each box an entrance on click in reading order; to have boxes follow each other without clicks, use afterPrevious. Example: [{"boxId":"title","effect":"fade","trigger":"withPrevious"},{"boxId":"chart","effect":"wipe","option":"left","trigger":"afterPrevious","delay":250},{"boxId":"bullets","effect":"flyIn","option":"bottom","byParagraph":true}]. Proposing replaces the slide\'s whole list, so include the steps you keep. Check what you made with render_motion_frames (with the same edits as a dry run) before you propose: it draws the slide at moments through the sequence.';

const stepField = z.object({
  boxId: z
    .string()
    .describe(
      "The box this step moves: an id from read_deck, or the `ref` of a box an add_box edit earlier in the same change set adds.",
    ),
  effect: z
    .enum(EFFECT_TYPES as [EffectType, ...EffectType[]])
    .describe(
      "An effect from list_animations. Entrances: appear, fade, flyIn, floatIn, split, wipe, shape, wheel, randomBars, growTurn, zoom, swivel, bounce. Emphasis: pulse, colorPulse, teeter, spin, growShrink, transparency. Exits: disappear, fadeOut, flyOut, floatOut, splitOut, wipeOut, shapeOut, wheelOut, randomBarsOut, shrinkTurn, zoomOut, swivelOut, bounceOut. Paths: lines, arcs, customPath.",
    ),
  option: z
    .string()
    .optional()
    .describe(
      'One of the effect\'s options from list_animations, like "left" for flyIn from the left. Leave out for the first.',
    ),
  trigger: z
    .enum(TRIGGERS as [string, ...string[]])
    .optional()
    .describe("onClick (the default), withPrevious or afterPrevious."),
  delay: z.number().min(0).max(MAX_TIME).optional().describe("Ms. Default 0."),
  duration: z
    .number()
    .min(0)
    .max(MAX_TIME)
    .optional()
    .describe("Ms. Leave out for PowerPoint's default for the effect."),
  byParagraph: z
    .boolean()
    .optional()
    .describe("Text a paragraph at a time. Not for paths."),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe(
      `Only for colorPulse: the color, like "#c00000". Default ${PULSE_COLOR}.`,
    ),
  path: z
    .array(z.tuple([z.number(), z.number()]))
    .min(2)
    .max(MAX_PATH_POINTS)
    .optional()
    .describe(
      "Only for customPath: points in px from where the box is, starting [0, 0], like [[0,0],[200,-80],[400,0]]. The box ends where the path ends and stays there.",
    ),
});

export const animationsField = z
  .array(stepField)
  .max(MAX_STEPS)
  .describe(
    "Every animation step on the slide, in the order they play. An empty list removes them all.",
  );

export type StepInput = z.infer<typeof stepField>;

// The steps an agent asked for, or why they can't be.
export function animationsFrom(input: StepInput[]): AnimationStep[] | string {
  for (const [i, step] of input.entries()) {
    const at = `Step ${i + 1}`;
    const { options } = EFFECTS[step.effect];
    if (step.option !== undefined && !options.some(([o]) => o === step.option))
      return options.length
        ? `${at}: ${step.effect} has no option "${step.option}". Use one of: ${options.map(([o]) => o).join(", ")}.`
        : `${at}: ${step.effect} has no options.`;
    if (step.color !== undefined && step.effect !== "colorPulse")
      return `${at}: only colorPulse takes a color.`;
    if (step.path !== undefined && step.effect !== "customPath")
      return `${at}: only customPath takes a path.`;
    if (step.effect === "customPath" && !step.path)
      return `${at}: customPath needs a path.`;
    if (step.byParagraph && EFFECTS[step.effect].class === "path")
      return `${at}: a path moves the whole box, not one paragraph at a time.`;
  }
  return animationsWithDefaults(
    input.map(({ boxId, ...step }, i) => ({
      ...step,
      id: `step${i + 1}`,
      elementId: boxId,
    })),
  );
}

// Every effect with its options, for list_animations.
export function listAnimations() {
  return {
    effects: EFFECT_TYPES.map((effect) => ({
      effect,
      label: EFFECTS[effect].label,
      class: EFFECTS[effect].class,
      options: EFFECTS[effect].options.map(([option, label]) => ({
        option,
        label,
      })),
      defaultDuration: EFFECTS[effect].duration,
    })),
    triggers: TRIGGERS,
    howTheyWork: ANIMATIONS_GUIDE,
    powerpoint:
      "Every effect exports as PowerPoint's own preset, so the file plays in PowerPoint, and a .pptx import reads them back.",
  };
}

const DEFAULT_AT = [0, 25, 50, 75, 100];

// What each animated box is doing, in words an agent can check.
function boxStates(slide: Slide, motion: ReturnType<typeof slideMotion>) {
  return Object.entries(motion).map(([id, m]) => {
    const el = slide.elements.find((e) => e.id === id);
    return {
      boxId: id,
      text: el?.text.slice(0, 40) ?? "",
      shown: !m.box.hidden,
      ...(m.box.hidden
        ? {}
        : {
            opacity: Math.round(m.box.opacity * 100) / 100,
            ...(m.box.transform ? { transform: m.box.transform } : {}),
            ...(m.box.clip ? { partlyRevealed: true } : {}),
            ...(m.paragraphs
              ? {
                  paragraphsShown: m.paragraphs.filter((p) => !p.hidden).length,
                }
              : {}),
          }),
    };
  });
}

// Frames of a slide's animations, each at a moment `at` percent of the way
// through, as if each click came the moment the last one ended.
export function animationFrames(slide: Slide, at = DEFAULT_AT) {
  const clicks = timeline(slide);
  const numbers = clickNumbers(slide);
  return {
    summary: {
      steps: slide.animations.map((step, i) => ({
        number: i + 1,
        boxId: step.elementId,
        effect: step.effect,
        trigger: step.trigger,
        click: numbers[i],
      })),
      clicks: clicks.map((c, i) => ({
        click: c.onClick ? (clicks[0].onClick ? i + 1 : i) : 0,
        ms: c.duration,
      })),
      totalMs: clicks.reduce((sum, c) => sum + c.duration, 0),
    },
    frames: at.map((percent) => {
      const { click, t, ms } = momentAt(slide, percent / 100);
      const motion =
        clicks.length > 0
          ? slideMotion(slide, click, t)
          : slideMotion(slide, 0, -1);
      return {
        percent,
        ms: Math.round(ms),
        boxes: boxStates(slide, motion),
        svg: renderSlideSvg(slide, { motion }),
      };
    }),
  };
}

// Frames of the transition into `to` from `from` (null for black), as
// SVG. Layers are HTML in a foreignObject, transformed with the same CSS
// the editor and slide show play.
export function transitionFrames(
  from: Slide | null,
  to: Slide,
  at = DEFAULT_AT,
) {
  const incoming = slideAtStart(to);
  const { transition } = to;
  const frame = (percent: number) => {
    const t = percent / 100;
    if (transition.type === "none") return renderSlideSvg(incoming);
    if (transition.type === "morph") {
      const f = morphFrame(from, incoming, t);
      const layer = (slide: Slide, opacity = 1) =>
        `<g opacity="${opacity}">${renderSlideSvg(slide)}</g>`;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">${layer(f.moving)}${layer(f.leaving, f.leavingOpacity)}${layer(f.arriving, f.arrivingOpacity)}</svg>`;
    }
    const plan = transitionPlan(transition, 960, seedOf(to.id));
    const svgs = {
      from: from ? renderSlideSvg(from) : "",
      to: renderSlideSvg(incoming),
      white: "",
    };
    const layers = plan.layers
      .map((layer, i) => {
        const f = plan.frame(t)[i];
        const style = [
          "position:absolute",
          "inset:0",
          `transform-origin:${layer.origin}`,
          `transform:${f.transform}`,
          `opacity:${f.opacity}`,
          `clip-path:${f.clipPath}`,
          `filter:${f.filter}`,
          `z-index:${f.zIndex}`,
          layer.show === "white" ? "background:#fff" : "",
          layer.flat ? "backface-visibility:hidden" : "",
        ]
          .filter(Boolean)
          .join(";")
          .replace(/"/g, "'");
        return `<div style="${style}">${svgs[layer.show]}</div>`;
      })
      .join("");
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540"><foreignObject width="960" height="540"><div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:960px;height:540px;overflow:hidden;background:#000">${layers}</div></foreignObject></svg>`;
  };
  return {
    summary: { transition, durationMs: transition.duration },
    frames: at.map((percent) => ({
      percent,
      ms: Math.round((transition.duration * percent) / 100),
      svg: frame(percent),
    })),
  };
}

export const atField = z
  .array(z.number().min(0).max(100))
  .min(1)
  .max(12)
  .optional()
  .describe(
    "Moments to draw, in percent of the way through. Default 0, 25, 50, 75, 100.",
  );
