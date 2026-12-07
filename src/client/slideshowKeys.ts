const NEXT = ["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n"];
const BACK = ["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p"];

interface Key {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

// What a key does in a show of `count` slides: the index to show, "close",
// or null for keys the show leaves to the browser. Index `count` is the end
// screen; going on from it closes the show.
export function nextIndex(
  event: Key,
  index: number,
  count: number,
): number | "close" | null {
  // Ctrl+P, Ctrl+N and the like are the browser's.
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const { key } = event;
  if (key === "Escape") return "close";
  if (NEXT.includes(key)) return index >= count ? "close" : index + 1;
  if (BACK.includes(key)) return Math.max(0, index - 1);
  if (key === "Home") return 0;
  if (key === "End") return Math.max(0, count - 1);
  return null;
}

// Where a slide show is on its slide: a transition playing in, and how
// many of the slide's `clicks` have played, with the next one playing now
// or not. `startsItself` when the first click plays without one.
export interface OnSlide {
  index: number;
  transitioning: boolean;
  playing: boolean;
  done: number;
  clicks: number;
  startsItself: boolean;
}

// What moving to slide `to` does first, as PowerPoint plays it: going on
// finishes a transition or step that's playing, then plays the next
// click; going back undoes a click, but not one that played by itself.
// "go" means move to the slide.
export function showStep(
  to: number,
  at: OnSlide,
): "arrive" | "finish" | "play" | "unplay" | "undo" | "go" {
  if (to === at.index + 1) {
    if (at.transitioning) return "arrive";
    if (at.playing) return "finish";
    if (at.done < at.clicks) return "play";
  }
  if (to === at.index - 1 && !at.transitioning) {
    const floor = at.startsItself ? 1 : 0;
    if (at.playing && at.done >= floor) return "unplay";
    if (!at.playing && at.done > floor) return "undo";
  }
  return "go";
}
