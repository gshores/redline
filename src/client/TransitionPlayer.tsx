import { useLayoutEffect, useRef } from "react";
import type { Slide } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";
import type { Transition } from "../shared/transitions";
import { playLetters } from "./playLetters";
import { morphFrame, seedOf, transitionPlan } from "./transitionFrames";

// Keyframes per layer; enough that curves and clips look smooth.
const STEPS = 40;

function layerDiv(svg: string): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "transition-layer";
  div.innerHTML = svg;
  return div;
}

// Plays one transition from `from` (null before the first slide, which
// comes in from black) to `to`, filling its parent, then calls onDone.
// `word` is what a letters transition spells when it names no word.
export function TransitionPlayer({
  from,
  to,
  transition,
  word,
  onDone,
}: {
  from: Slide | null;
  to: Slide;
  transition: Transition;
  word: string;
  onDone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  // Plays once per mount; the caller gives each play its own key.
  useLayoutEffect(() => {
    const stage = ref.current!;
    const svgOf = (slide: Slide | null) => (slide ? renderSlideSvg(slide) : "");
    let stopped = false;
    const finish = () => !stopped && done.current();
    if (transition.duration <= 0 || transition.type === "none") {
      finish();
      return;
    }

    if (transition.letters) {
      const stop = playLetters(
        stage,
        from,
        to,
        transition.letters,
        word,
        seedOf(to.id),
        finish,
      );
      return () => {
        stopped = true;
        stop();
        stage.replaceChildren();
      };
    }

    if (transition.type === "morph") {
      const [moving, leaving, arriving] = [0, 1, 2].map(() => {
        const div = layerDiv("");
        stage.append(div);
        return div;
      });
      const start = performance.now();
      let frame = 0;
      const draw = (now: number) => {
        if (stopped) return;
        const t = Math.min(1, (now - start) / transition.duration);
        const f = morphFrame(from, to, t);
        moving.innerHTML = renderSlideSvg(f.moving);
        leaving.innerHTML = renderSlideSvg(f.leaving);
        arriving.innerHTML = renderSlideSvg(f.arriving);
        leaving.style.opacity = String(f.leavingOpacity);
        arriving.style.opacity = String(f.arrivingOpacity);
        if (t < 1) frame = requestAnimationFrame(draw);
        else finish();
      };
      frame = requestAnimationFrame(draw);
      return () => {
        stopped = true;
        cancelAnimationFrame(frame);
        stage.replaceChildren();
      };
    }

    const plan = transitionPlan(
      transition,
      stage.clientWidth || 960,
      seedOf(to.id),
    );
    const svgs = { from: svgOf(from), to: svgOf(to), white: "" };
    const frames = Array.from({ length: STEPS + 1 }, (_, i) =>
      plan.frame(i / STEPS),
    );
    const animations = plan.layers.map((layer, j) => {
      const div = layerDiv(svgs[layer.show]);
      if (layer.show === "white") div.style.background = "#fff";
      div.style.transformOrigin = layer.origin;
      if (layer.flat) div.style.backfaceVisibility = "hidden";
      stage.append(div);
      return div.animate(
        frames.map((f, i) => ({ ...f[j], offset: i / STEPS })),
        { duration: transition.duration, easing: "linear", fill: "forwards" },
      );
    });
    Promise.all(animations.map((a) => a.finished)).then(finish, () => {});
    return () => {
      stopped = true;
      animations.forEach((a) => a.cancel());
      stage.replaceChildren();
    };
  }, []);

  return <div className="transition-stage" ref={ref} aria-hidden />;
}
