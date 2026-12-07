interface DismissEvent {
  type: string;
  key?: string;
  target: EventTarget | null;
}

// Whether a key press or pointer press should close a popover: Escape, or a
// press anywhere outside `inside` (the popover and the button that opens it).
export function dismisses(
  event: DismissEvent,
  inside: Pick<Node, "contains"> | null,
): boolean {
  if (event.type === "keydown") return event.key === "Escape";
  return !inside?.contains(event.target as Node | null);
}
