import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  deleteElement,
  elementVersion,
  moveSlide,
  readDeck,
  type Slide,
  type SlideElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  type ProposalOp,
} from "../src/shared/proposals";
import { renderSlideSvg } from "../src/shared/render";
import { seedDemoDeck } from "../src/shared/seed";
import {
  previewSlide,
  slideOfOp,
  targetIds,
  touchedSlides,
} from "../src/shared/preview";

const claude = { name: "Claude", color: "#f97316" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const slide = readDeck(doc).slides[0];
  return { doc, slide, box: slide.elements[0] };
}

// What the reviewer saw, and the slide once they accept.
function previewAndAccept(doc: Y.Doc, slide: Slide, op: ProposalOp) {
  const preview = previewSlide(slide, op);
  const p = addProposal(doc, claude, "s", op);
  expect(acceptProposal(doc, p.id, "Jordan")).toEqual({ ok: true });
  return { preview, deck: readDeck(doc) };
}

const withoutIds = (elements: SlideElement[]) =>
  elements.map((el) => ({ ...el, id: "" }));

describe("previewing a suggestion shows what accepting it does", () => {
  it("for an edit", () => {
    const { doc, slide, box } = demo();
    const { preview, deck } = previewAndAccept(doc, slide, {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: {
        text: "New",
        x: 10,
        fill: "#000000",
        bold: true,
        rotation: 45,
        list: "bullet",
        opacity: 0.5,
      },
    });
    expect(preview).toEqual(deck.slides[0]);
  });

  it("for a new box", () => {
    const { doc, slide } = demo();
    const op: ProposalOp = {
      kind: "addElement",
      slideId: slide.id,
      element: { type: "ellipse", text: "Hi", fill: "#000000", x: 5 },
    };
    const { preview, deck } = previewAndAccept(doc, slide, op);
    expect(preview!.elements.at(-1)!.id).toBe(targetIds(op)[0]);
    expect(withoutIds(preview!.elements)).toEqual(
      withoutIds(deck.slides[0].elements),
    );
  });

  // The box stays in the preview, outlined, so the reviewer sees what goes.
  it("for a deletion", () => {
    const { doc, slide, box } = demo();
    const op: ProposalOp = {
      kind: "deleteElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
    };
    const { preview, deck } = previewAndAccept(doc, slide, op);
    expect(preview).toEqual(slide);
    expect(targetIds(op)).toEqual([box.id]);
    expect(deck.slides[0]).toEqual({
      ...slide,
      elements: slide.elements.filter((el) => el.id !== box.id),
    });
  });

  // There's no slide yet to preview; accepting adds a blank one.
  it("for a new slide", () => {
    const { doc, slide } = demo();
    const before = readDeck(doc).slides.length;
    const { preview, deck } = previewAndAccept(doc, slide, {
      kind: "addSlide",
      index: 1,
    });
    expect(preview).toBeNull();
    expect(deck.slides).toHaveLength(before + 1);
    expect(deck.slides[1].elements).toEqual([]);
  });

  it("shows nothing for a box or slide that isn't on this slide", () => {
    const { slide, box } = demo();
    const other = { ...slide, id: "other", elements: [] };
    const update: ProposalOp = {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "New" },
    };
    expect(previewSlide(other, update)).toBeNull();
    expect(
      previewSlide(other, {
        kind: "addElement",
        slideId: slide.id,
        element: { type: "rect" },
      }),
    ).toBeNull();
  });
});

// An agent's text goes into the preview, then into the page as SVG markup.
describe("agent text in a preview is escaped", () => {
  const nasty = `</tspan><script>alert(1)</script> "quoted" & <b>`;

  it.each(["left", "center"] as const)("aligned %s", (align) => {
    const { slide, box } = demo();
    const op: ProposalOp = {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: nasty, font: nasty, align, list: "bullet" },
    };
    const svg = renderSlideSvg(previewSlide(slide, op)!, {
      highlights: { [targetIds(op)[0]]: claude.color },
    });
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("<b>");
    expect(svg).not.toContain('"quoted"');
    // The text wraps onto two lines here.
    expect(svg).toContain(
      "&lt;/tspan&gt;&lt;script&gt;alert(1)&lt;/script&gt;</tspan>",
    );
    expect(svg).toContain("&quot;quoted&quot; &amp; &lt;b&gt;</tspan>");
  });

  it("in a new box", () => {
    const { slide } = demo();
    const svg = renderSlideSvg(
      previewSlide(slide, {
        kind: "addElement",
        slideId: slide.id,
        element: { type: "text", text: nasty },
      })!,
    );
    expect(svg).not.toContain("<script");
    expect(svg).toContain("&lt;script&gt;");
  });
});

describe("finding the slides a suggestion touches", () => {
  const edit = (elementId: string): ProposalOp => ({
    kind: "updateElement",
    elementId,
    baseVersion: "",
    changes: { text: "New" },
  });

  it("follows a box that moves to another slide", () => {
    const { doc, box } = demo();
    const before = readDeck(doc);
    const [first, second] = before.slides;
    expect(slideOfOp(before, edit(box.id), 0)).toBe(first.id);

    deleteElement(doc, box.id);
    addElement(doc, second.id, { ...box });
    const after = readDeck(doc);
    expect(slideOfOp(after, edit(box.id), 0)).toBe(second.id);
    expect(touchedSlides(after, edit(box.id))).toEqual([
      { id: second.id, number: 2, isNew: false },
    ]);
    // The deck read before the move still says where the box was then.
    expect(slideOfOp(before, edit(box.id), 0)).toBe(first.id);
  });

  it("numbers slides as they are after one moves", () => {
    const { doc, box } = demo();
    const first = readDeck(doc).slides[0];
    expect(touchedSlides(readDeck(doc), edit(box.id))[0].number).toBe(1);
    moveSlide(doc, first.id, 2);
    expect(touchedSlides(readDeck(doc), edit(box.id))).toEqual([
      { id: first.id, number: 3, isNew: false },
    ]);
  });

  it("finds nothing for a box that's gone", () => {
    const { doc, box } = demo();
    deleteElement(doc, box.id);
    expect(slideOfOp(readDeck(doc), edit(box.id), 0)).toBeNull();
    expect(touchedSlides(readDeck(doc), edit(box.id))).toEqual([]);
  });

  it("goes by the first slide a box is on", () => {
    const { doc, box } = demo();
    const [first, second] = readDeck(doc).slides;
    addElement(doc, second.id, { ...box });
    expect(slideOfOp(readDeck(doc), edit(box.id), 0)).toBe(first.id);
  });
});
