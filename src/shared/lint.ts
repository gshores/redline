import {
  cellName,
  type Deck,
  formatNumber,
  getCell,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
} from "./deck";
import { LINE_HEIGHT, TEXT_PADDING, wrapText } from "./render";

export interface LintIssue {
  kind: "number" | "layout";
  slideId: string;
  slideNumber: number;
  elementId: string;
  message: string;
  // For number issues: what the slide should say instead.
  expected?: string;
}

export function lintDeck(deck: Deck): LintIssue[] {
  const issues: LintIssue[] = [];
  deck.slides.forEach((slide, i) => {
    for (const el of slide.elements) {
      const at = { slideId: slide.id, slideNumber: i + 1, elementId: el.id };
      for (const link of el.links) {
        const table = deck.tables.find((t) => t.id === link.tableId);
        const cell = getCell(deck, link.tableId, link.row, link.col);
        const source = `${table?.name ?? "a deleted table"} ${cellName(link.row, link.col)}`;
        if (cell === null) {
          issues.push({
            ...at,
            kind: "number",
            message: `"${link.shown}" is linked to ${source}, which no longer exists.`,
          });
          continue;
        }
        const expected = formatNumber(cell, link.format);
        if (el.text.includes(expected)) continue;
        issues.push({
          ...at,
          kind: "number",
          expected,
          message: el.text.includes(link.shown)
            ? `"${link.shown}" is out of date: ${source} is now ${expected}.`
            : `The number linked to ${source} was edited; it should be ${expected}.`,
        });
      }
      if (
        el.x < 0 ||
        el.y < 0 ||
        el.x + el.w > SLIDE_WIDTH ||
        el.y + el.h > SLIDE_HEIGHT
      ) {
        issues.push({
          ...at,
          kind: "layout",
          message: "Box goes past the edge of the slide.",
        });
      }
      const lines = wrapText(el.text, el.w, el.fontSize).length;
      if (
        el.text &&
        lines * el.fontSize * LINE_HEIGHT + 2 * TEXT_PADDING > el.h + 1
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
