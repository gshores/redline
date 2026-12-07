import { type Deck, type Slide, withDefaults } from "../shared/deck";
import type { ProposalOp } from "../shared/proposals";

export const PREVIEW_ID = "__preview";

// The slide as it would look if the proposal were accepted. Proposals come
// from the shared document, so their fields are checked like the deck's.
export function previewSlide(slide: Slide, op: ProposalOp): Slide | null {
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
          withDefaults({ ...op.element, id: PREVIEW_ID }),
        ],
      };
    case "addSlide":
      return null;
  }
}

export function targetId(op: ProposalOp): string | null {
  if (op.kind === "updateElement" || op.kind === "deleteElement")
    return op.elementId;
  if (op.kind === "addElement") return PREVIEW_ID;
  return null;
}

export function slideOf(deck: Deck, op: ProposalOp): string | null {
  if (op.kind === "addElement") return op.slideId;
  if (op.kind === "addSlide") return null;
  const id = op.elementId;
  return (
    deck.slides.find((s) => s.elements.some((el) => el.id === id))?.id ?? null
  );
}
