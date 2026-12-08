import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { timeline } from "../shared/animations";
import type { Slide } from "../shared/deck";
import { slideAtStart, slideMotion } from "../shared/motion";
import { renderSlideSvg } from "../shared/render";
import { AnimationPlayer } from "./AnimationPlayer";
import { useModal } from "./modal";
import { isBack, nextIndex, showStep } from "./slideshowKeys";
import { TransitionPlayer } from "./TransitionPlayer";

// The deck full screen, one slide at a time, as PowerPoint presents it.
// After the last slide comes a black "end" screen, then it closes. Each
// click plays the slide's next animations, then moves to the next slide.
export function Slideshow({
  slides,
  start,
  onClose,
}: {
  slides: Slide[];
  start: number;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(start);
  // The slide being moved on from while a transition plays: null for the
  // black before the first slide, undefined when nothing plays. Going back
  // or jumping shows the slide at once, as PowerPoint does.
  const [from, setFrom] = useState<Slide | null | undefined>(null);
  // Each move plays its own transition, even to a slide shown before.
  const [move, setMove] = useState(0);
  // How many of the slide's clicks have played, and whether the next one
  // is playing now.
  const [done, setDone] = useState(0);
  const [playing, setPlaying] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref);
  // The editor re-renders as the deck changes; full screen is entered once.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    // Full screen needs the click that opened the show; without it, the show
    // still fills the window.
    ref.current?.requestFullscreen?.().catch(() => {});
    const onFullscreen = () => !document.fullscreenElement && close.current();
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (document.fullscreenElement) void document.exitFullscreen();
    };
  }, []);

  const slide = slides[Math.min(index, slides.length - 1)];
  const ended = index >= slides.length;
  const clicks = slide && !ended ? timeline(slide) : [];
  // Steps set to start with the slide play once it's in, without a click.
  const startsItself = (s: Slide | undefined) => {
    const first = s ? timeline(s)[0] : undefined;
    return !!first && !first.onClick;
  };
  const arrived = () => {
    setFrom(undefined);
    if (done === 0 && startsItself(slide)) setPlaying(true);
  };

  const go = (to: ReturnType<typeof nextIndex>, back = false) => {
    if (to === "close") return onClose();
    if (to === null) return;
    const step = showStep(to, back, {
      index,
      transitioning: from !== undefined,
      playing,
      done,
      clicks: clicks.length,
      startsItself: startsItself(slide),
    });
    if (step === "stay") return;
    if (step === "arrive") return arrived();
    if (step === "play") return setPlaying(true);
    if (step === "unplay") return setPlaying(false);
    if (step === "undo") return setDone(done - 1);
    if (step === "finish") {
      setPlaying(false);
      setDone(done + 1);
      return;
    }
    setFrom(to === index + 1 ? (slides[index] ?? null) : undefined);
    setIndex(to);
    setMove(move + 1);
    // Going back shows the slide as it was left; a jump starts it afresh.
    setDone(back && slides[to] ? timeline(slides[to]).length : 0);
    setPlaying(to !== index + 1 && !back && startsItself(slides[to]));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const to = nextIndex(e, index, slides.length);
      if (to !== null) e.preventDefault();
      go(to, isBack(e));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return createPortal(
    <div
      ref={ref}
      className="slideshow"
      role="dialog"
      aria-modal="true"
      aria-label="Slide show"
      tabIndex={-1}
      onClick={() => go(nextIndex({ key: "ArrowRight" }, index, slides.length))}
      onContextMenu={(e) => {
        e.preventDefault();
        go(nextIndex({ key: "ArrowLeft" }, index, slides.length), true);
      }}
    >
      {ended || !slide ? (
        <p className="slideshow-end">End of slide show. Click to exit.</p>
      ) : (
        <div className="slideshow-slide">
          <div
            className="slideshow-still"
            dangerouslySetInnerHTML={{
              __html: renderSlideSvg(slide, {
                motion: slideMotion(slide, done, -1),
              }),
            }}
          />
          {from !== undefined ? (
            <TransitionPlayer
              key={move}
              from={from}
              to={slideAtStart(slide)}
              transition={slide.transition}
              onDone={arrived}
            />
          ) : (
            playing && (
              <AnimationPlayer
                key={`${move}-${done}`}
                slide={slide}
                click={done}
                through="click"
                onDone={() => {
                  setPlaying(false);
                  setDone(done + 1);
                }}
              />
            )
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
