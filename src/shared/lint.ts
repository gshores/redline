import {
  cellName,
  type Deck,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
} from "./deck";
import { lintAnimations } from "./animationLint";
import { checkLinks } from "./links";
import { layoutText, TEXT_PADDING } from "./render";

export interface LintIssue {
  kind: "number" | "layout" | "animation";
  slideId: string;
  slideNumber: number;
  elementId: string;
  message: string;
  // For number issues: which link, and what the slide should say instead.
  // Only an issue the Checks panel can fix in one click has `expected`.
  linkIndex?: number;
  expected?: string;
}

// The room a box takes once turned about its center. Rounded so that float
// error at 90 or 180 degrees doesn't flag a box that only touches the edge.
function drawnBox(el: SlideElement) {
  const turn = (el.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(turn));
  const sin = Math.abs(Math.sin(turn));
  const halfW = (el.w * cos + el.h * sin) / 2;
  const halfH = (el.w * sin + el.h * cos) / 2;
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    left: round(cx - halfW),
    top: round(cy - halfH),
    right: round(cx + halfW),
    bottom: round(cy + halfH),
  };
}

export function lintDeck(deck: Deck): LintIssue[] {
  return deck.slides.flatMap((slide, i) => lintSlide(deck, slide, i + 1));
}

// A slide's issues depend only on the slide, its number and the tables its
// numbers are linked to, never on other slides.
export function lintSlide(
  deck: Pick<Deck, "tables">,
  slide: Slide,
  number: number,
): LintIssue[] {
  const issues = lintAnimations(slide, number);
  for (const el of slide.elements) {
    const at = { slideId: slide.id, slideNumber: number, elementId: el.id };
    checkLinks(deck, el).forEach((check, linkIndex) => {
      const { link, expected } = check;
      const table = deck.tables.find((t) => t.id === link.tableId);
      const source = `${table?.name ?? "a deleted table"} ${cellName(link.row, link.col)}`;
      const issue = { ...at, kind: "number" as const, linkIndex };
      if (expected === null)
        issues.push({
          ...issue,
          message: `A number here is linked to ${source}, which no longer exists.`,
        });
      else if (expected === "")
        issues.push({
          ...issue,
          message: `A number here is linked to ${source}, which is empty.`,
        });
      else if (check.unsure)
        issues.push({
          ...issue,
          message: `${source} is ${expected}, but it's not clear which of ${check.unsure.map((n) => `"${n.text}"`).join(", ")} should say so.`,
        });
      else if (!check.ok)
        issues.push({
          ...issue,
          expected,
          message: check.wrong
            ? `"${check.wrong.text}" doesn't match ${source}, which is ${expected}.`
            : `The number linked to ${source} isn't on the slide; it should be ${expected}.`,
        });
      for (const n of check.conflicts)
        issues.push({
          ...issue,
          message: `Also says "${n.text}", but ${source} is ${expected}.`,
        });
    });
    const drawn = drawnBox(el);
    if (
      drawn.left < 0 ||
      drawn.top < 0 ||
      drawn.right > SLIDE_WIDTH ||
      drawn.bottom > SLIDE_HEIGHT
    ) {
      issues.push({
        ...at,
        kind: "layout",
        message: "Box goes past the edge of the slide.",
      });
    }
    const { lines, height } = layoutText(el);
    if (lines.length > 0 && height + 2 * TEXT_PADDING > el.h + 1) {
      issues.push({
        ...at,
        kind: "layout",
        message: "Text doesn't fit in its box.",
      });
    }
  }
  return issues;
}
