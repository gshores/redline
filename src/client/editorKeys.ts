// What the editor needs to know about the element a key was pressed on.
interface Focused {
  tagName: string;
  classList: { contains(token: string): boolean };
}

// The editor's shortcuts (nudge, delete, bold and the rest) act on the
// selected box, which stays selected while someone works in the panels. So
// they only act when focus is on the page itself or on a box: an arrow on the
// font list must pick a font, and Delete on a button must not delete a box.
export const isForTheBox = (target: Focused) =>
  target.tagName === "BODY" || target.classList.contains("hit");

// The slide a key on the slide list moves to, or null for keys it leaves
// alone.
export function slideAfterKey(
  key: string,
  index: number,
  count: number,
): number | null {
  const moves = new Map([
    ["ArrowUp", index - 1],
    ["ArrowDown", index + 1],
    ["Home", 0],
    ["End", count - 1],
  ]);
  const to = moves.get(key);
  return to === undefined ? null : Math.max(0, Math.min(count - 1, to));
}
