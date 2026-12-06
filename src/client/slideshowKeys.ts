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
