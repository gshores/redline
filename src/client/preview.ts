import {
  DEFAULT_BACKGROUND,
  withDefaults,
  type Deck,
  type Slide,
} from "../shared/deck";
import {
  type ProposedChange,
  opsOf,
  type ProposalOp,
} from "../shared/proposals";

const PREVIEW_ID = "__preview";

// Boxes and slides a proposal adds have no ids until it's accepted, so the
// preview names them by the edit that adds them.
const newBoxId = (i: number) => `${PREVIEW_ID}${i}`;
const newSlideId = (op: { ref?: string }, i: number) =>
  op.ref ?? `${PREVIEW_ID}slide${i}`;

// The slide one edit of a proposal lands on.
export function slideOfOp(
  deck: Deck,
  op: ProposalOp,
  i: number,
): string | null {
  if (op.kind === "addSlide") return newSlideId(op, i);
  if (op.kind === "addElement") return op.slideId;
  const id = op.elementId;
  return (
    deck.slides.find((s) => s.elements.some((el) => el.id === id))?.id ?? null
  );
}

export interface Touched {
  id: string;
  // The slide's number now, or for a new slide, the number it would get.
  number: number;
  isNew: boolean;
}

// The slides a proposal changes or adds, in the order they'd be in once
// it's accepted.
export function touchedSlides(deck: Deck, change: ProposedChange): Touched[] {
  const ids = deck.slides.map((s) => s.id);
  const numbers = new Map(ids.map((id, i) => [id, i + 1]));
  const touched = new Set<string>();
  opsOf(change).forEach((op, i) => {
    if (op.kind === "addSlide") {
      const at = Math.min(op.index ?? ids.length, ids.length);
      ids.splice(Math.max(0, at), 0, newSlideId(op, i));
    }
    const id = slideOfOp(deck, op, i);
    if (id) touched.add(id);
  });
  return ids.flatMap((id, i) =>
    touched.has(id)
      ? [{ id, number: numbers.get(id) ?? i + 1, isNew: !numbers.has(id) }]
      : [],
  );
}

// The slide behind a touched slide: the deck's own, or a blank one the
// proposal adds.
export function baseSlide(deck: Deck, id: string): Slide {
  return (
    deck.slides.find((s) => s.id === id) ?? {
      id,
      background: DEFAULT_BACKGROUND,
      notes: "",
      elements: [],
    }
  );
}

// The slide as it would look if the proposal were accepted, or null if the
// proposal doesn't touch it. Proposals come from the shared document, so
// their fields are checked like the deck's.
export function previewSlide(
  slide: Slide,
  change: ProposedChange,
): Slide | null {
  let result: Slide | null = null;
  opsOf(change).forEach((op, i) => {
    result = previewOp(result ?? slide, op, i) ?? result;
  });
  return result;
}

function previewOp(slide: Slide, op: ProposalOp, i: number): Slide | null {
  switch (op.kind) {
    case "updateElement":
      if (!slide.elements.some((el) => el.id === op.elementId)) return null;
      return {
        ...slide,
        elements: slide.elements.map((el) =>
          el.id === op.elementId ? withDefaults({ ...el, ...op.changes }) : el,
        ),
      };
    case "deleteElement":
      return slide.elements.some((el) => el.id === op.elementId) ? slide : null;
    case "addElement":
      if (op.slideId !== slide.id) return null;
      return {
        ...slide,
        elements: [
          ...slide.elements,
          withDefaults({ ...op.element, id: newBoxId(i) }),
        ],
      };
    case "addSlide":
      return newSlideId(op, i) === slide.id ? slide : null;
  }
}

// The boxes a proposal changes, deletes or adds.
export function targetIds(change: ProposedChange): string[] {
  return opsOf(change).flatMap((op, i) => {
    if (op.kind === "addSlide") return [];
    if (op.kind === "addElement") return [newBoxId(i)];
    return [op.elementId];
  });
}
