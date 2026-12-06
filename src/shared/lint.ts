import {
  cellName,
  type Deck,
  findNumber,
  formatNumber,
  getCell,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type SlideElement,
} from "./deck";
import { layoutText, TEXT_PADDING } from "./render";

export interface LintIssue {
  kind: "number" | "layout";
  slideId: string;
  slideNumber: number;
  elementId: string;
  message: string;
  // For number issues: which link, and what the slide should say instead.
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
  const issues: LintIssue[] = [];
  deck.slides.forEach((slide, i) => {
    for (const el of slide.elements) {
      const at = { slideId: slide.id, slideNumber: i + 1, elementId: el.id };
      el.links.forEach((link, linkIndex) => {
        const table = deck.tables.find((t) => t.id === link.tableId);
        const cell = getCell(deck, link.tableId, link.row, link.col);
        const source = `${table?.name ?? "a deleted table"} ${cellName(link.row, link.col)}`;
        if (cell === null) {
          issues.push({
            ...at,
            kind: "number",
            linkIndex,
            message: `"${link.shown}" is linked to ${source}, which no longer exists.`,
          });
          return;
        }
        const expected = formatNumber(cell, link.format);
        if (findNumber(el.text, expected) >= 0) return;
        issues.push({
          ...at,
          kind: "number",
          linkIndex,
          expected,
          message:
            findNumber(el.text, link.shown) >= 0
              ? `"${link.shown}" is out of date: ${source} is now ${expected}.`
              : `The number linked to ${source} was edited; it should be ${expected}.`,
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
      const { lines, lineHeight } = layoutText(el);
      if (
        lines.length > 0 &&
        lines.length * lineHeight + 2 * TEXT_PADDING > el.h + 1
      ) {
        issues.push({
          ...at,
          kind: "layout",
          message: "Text doesn't fit in its box.",
        });
      }
    }
  });
  return issues;
}
