import {
  DEFAULT_BACKGROUND,
  withDefaults,
  type Deck,
  type Slide,
} from "./deck";
import {
  onSlide,
  type ProposedChange,
  opsOf,
  type ProposalOp,
  slideSlot,
} from "./proposals";
import { NO_TRANSITION, transitionWithDefaults } from "./transitions";
import { animationsWithDefaults } from "./animations";

const PREVIEW_ID = "__preview";

// Boxes and slides a proposal adds have no ids until it's accepted, so the
// preview names them by the edit that adds them.
export const newBoxId = (i: number) => `${PREVIEW_ID}${i}`;
const newSlideId = (op: { ref?: string }, i: number) =>
  op.ref ?? `${PREVIEW_ID}slide${i}`;

interface Lookup {
  // Each box's slide; the first slide a box is on, if it's on more than one.
  slideOfBox: Map<string, string>;
  // Each slide's number, from 1.
  numbers: Map<string, number>;
}

// The editor asks where boxes are once per edit of every waiting suggestion
// on each change, so on a big deck scanning the slides each time was most of
// its work. A deck isn't changed after it's read, so it's worked out once.
const lookups = new WeakMap<Deck, Lookup>();

function lookup(deck: Deck): Lookup {
  let found = lookups.get(deck);
  if (!found) {
    const slideOfBox = new Map<string, string>();
    for (const s of deck.slides)
      for (const el of s.elements)
        if (!slideOfBox.has(el.id)) slideOfBox.set(el.id, s.id);
    found = {
      slideOfBox,
      numbers: new Map(deck.slides.map((s, i) => [s.id, i + 1])),
    };
    lookups.set(deck, found);
  }
  return found;
}

// The slide one edit of a proposal lands on.
export function slideOfOp(
  deck: Deck,
  op: ProposalOp,
  i: number,
): string | null {
  if (op.kind === "addSlide") return newSlideId(op, i);
  if (onSlide(op)) return op.slideId;
  return lookup(deck).slideOfBox.get(op.elementId) ?? null;
}

export interface Touched {
  id: string;
  // The slide's number now, or for a new slide, the number it would get.
  number: number;
  isNew: boolean;
}

// Every slide's id in the order they'd be in once the proposal is accepted,
// new slides included.
function slideOrder(deck: Deck, change: ProposedChange): string[] {
  const ids = deck.slides.map((s) => s.id);
  const added = new Set<string>();
  opsOf(change).forEach((op, i) => {
    if (op.kind !== "addSlide") return;
    ids.splice(slideSlot(ids, op, added), 0, newSlideId(op, i));
    added.add(newSlideId(op, i));
  });
  return ids;
}

// The slides a proposal changes or adds, in the order they'd be in once
// it's accepted.
export function touchedSlides(deck: Deck, change: ProposedChange): Touched[] {
  const ids = slideOrder(deck, change);
  const { numbers } = lookup(deck);
  const touched = new Set<string>();
  opsOf(change).forEach((op, i) => {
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
      transition: NO_TRANSITION,
      animations: [],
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
  const ops = opsOf(change);
  // Boxes the proposal adds go by the ids the preview gives them.
  const boxRefs = new Map<string, string>();
  ops.forEach((op, i) => {
    if (op.kind === "addElement" && op.ref) boxRefs.set(op.ref, newBoxId(i));
  });
  ops.forEach((op, i) => {
    result = previewOp(result ?? slide, op, i, boxRefs) ?? result;
  });
  return result;
}

function previewOp(
  slide: Slide,
  op: ProposalOp,
  i: number,
  boxRefs: Map<string, string>,
): Slide | null {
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
    case "setBackground":
      if (op.slideId !== slide.id) return null;
      // Accepting writes whatever the proposal holds, and the deck reads
      // anything but a string as the default.
      return {
        ...slide,
        background:
          typeof op.color === "string" ? op.color : DEFAULT_BACKGROUND,
      };
    case "setTransition":
      if (op.slideId !== slide.id) return null;
      return { ...slide, transition: transitionWithDefaults(op.transition) };
    case "setAnimations":
      if (op.slideId !== slide.id) return null;
      return {
        ...slide,
        animations: animationsWithDefaults(
          (Array.isArray(op.animations) ? op.animations : []).map((step) => ({
            ...step,
            elementId: boxRefs.get(step?.elementId) ?? step?.elementId,
          })),
        ),
      };
  }
}

// The whole deck as it would be once the proposal is accepted: boxes it
// deletes are gone, where the editor's preview still shows them marked. It
// only reads `deck`, so working out a dry run can never change the real one.
export function proposedDeck(deck: Deck, change: ProposedChange): Deck {
  const deleted = new Set(
    opsOf(change).flatMap((op) =>
      op.kind === "deleteElement" ? [op.elementId] : [],
    ),
  );
  const slides = slideOrder(deck, change).map((id) => {
    const slide = baseSlide(deck, id);
    const after = previewSlide(slide, change) ?? slide;
    return {
      ...after,
      elements: after.elements.filter((el) => !deleted.has(el.id)),
    };
  });
  return { ...deck, slides };
}

// The boxes a proposal changes, deletes or adds.
export function targetIds(change: ProposedChange): string[] {
  return opsOf(change).flatMap((op, i) => {
    if (op.kind === "addElement") return [newBoxId(i)];
    if (op.kind === "addSlide" || onSlide(op)) return [];
    return [op.elementId];
  });
}
