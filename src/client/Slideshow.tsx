import { useEffect, useRef, useState } from "react";
import type { Slide } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";

const NEXT = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n"];
const BACK = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"];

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

  // Past the last slide is the end screen; past that, the show closes.
  const next = () => {
    if (index >= slides.length) onClose();
    else setIndex(index + 1);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") onClose();
      else if (NEXT.includes(e.key)) next();
      else if (BACK.includes(e.key)) setIndex(Math.max(0, index - 1));
      else if (e.key === "Home") setIndex(0);
      else if (e.key === "End") setIndex(slides.length - 1);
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
      onClick={next}
      onContextMenu={(e) => {
        e.preventDefault();
        setIndex(Math.max(0, index - 1));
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
