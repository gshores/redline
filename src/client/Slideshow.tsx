import { useEffect, useRef, useState } from "react";
import type { Slide } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";
import { nextIndex } from "./slideshowKeys";

// The deck full screen, one slide at a time, as PowerPoint presents it.
// After the last slide comes a black "end" screen, then it closes.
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
  const ref = useRef<HTMLDivElement>(null);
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

  const go = (to: ReturnType<typeof nextIndex>) => {
    if (to === "close") onClose();
    else if (to !== null) setIndex(to);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const to = nextIndex(e, index, slides.length);
      if (to !== null) e.preventDefault();
      go(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const slide = slides[Math.min(index, slides.length - 1)];
  const ended = index >= slides.length;
  return (
    <div
      ref={ref}
      className="slideshow"
      role="dialog"
      aria-label="Slide show"
      onClick={() => go(nextIndex({ key: "ArrowRight" }, index, slides.length))}
      onContextMenu={(e) => {
        e.preventDefault();
        go(nextIndex({ key: "ArrowLeft" }, index, slides.length));
      }}
    >
      {ended || !slide ? (
        <p className="slideshow-end">End of slide show. Click to exit.</p>
      ) : (
        <div
          className="slideshow-slide"
          dangerouslySetInnerHTML={{ __html: renderSlideSvg(slide) }}
        />
      )}
    </div>
  );
}
