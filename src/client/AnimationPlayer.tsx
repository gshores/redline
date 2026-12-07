import { useLayoutEffect, useRef } from "react";
import { timeline } from "../shared/animations";
import type { Slide } from "../shared/deck";
import { slideMotion } from "../shared/motion";
import { renderSlideSvg } from "../shared/render";

// Plays a slide's animations over its parent, from `t` ms into click
// `click`: that click alone ("click", as the slide show plays it) or on
// to the last ("end", as the editor previews them), then calls onDone.
// Each frame is the whole slide, drawn by renderSlideSvg with each
// animated box where it is at that moment.
export function AnimationPlayer({
  slide,
  click,
  t = 0,
  through,
  onDone,
}: {
  slide: Slide;
  click: number;
  t?: number;
  through: "click" | "end";
  onDone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  // Plays once per mount; the caller gives each play its own key.
  useLayoutEffect(() => {
    const stage = ref.current!;
    const clicks = timeline(slide);
    const last = through === "click" ? click : clicks.length - 1;
    const begin = performance.now();
    let frame = 0;
    let stopped = false;
    const draw = (now: number) => {
      if (stopped) return;
      let c = click;
      let at = t + (now - begin);
      while (c < last && at > clicks[c].duration) {
        at -= clicks[c].duration;
        c++;
      }
      const length = clicks[c]?.duration ?? 0;
      stage.innerHTML = renderSlideSvg(slide, {
        motion: slideMotion(slide, c, Math.min(at, length)),
      });
      if (c >= last && at >= length) done.current();
      else frame = requestAnimationFrame(draw);
    };
    draw(begin);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, []);

  return <div className="animation-stage" ref={ref} aria-hidden />;
}
