import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addTable,
  formatNumber,
  type NumberFormat,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import { lintDeck } from "../src/shared/lint";
import { type Rng, rng } from "./random";

const DECKS = 200;

// A number on a slide that we put there, so we know what it shows without
// reading the text back the way the linter does.
interface Slot {
  elementId: string;
  linkIndex: number;
  tableId: string;
  row: number;
  col: number;
  format: NumberFormat;
  shows: string;
  // A second, different number for the same thing, written after it.
  extra?: string;
}

// A box's text is fixed words around its slots, so we can rewrite one slot.
interface Box {
  id: string;
  words: string[];
  slots: Slot[];
}

const FORMATS: NumberFormat[] = [
  "millions",
  "currency",
  "number",
  "percent",
  "plain",
];

const KIND: Record<NumberFormat, string> = {
  millions: "money",
  currency: "money",
  percent: "percent",
  number: "count",
  plain: "count",
};

function randomValue(r: Rng, format: NumberFormat): string {
  switch (format) {
    case "millions":
      return String((1 + r.int(9000)) * 100_000);
    case "currency":
      return String(100 + r.int(1_000_000));
    case "number":
      return String(10 + r.int(100_000));
    case "percent":
      return String(r.int(1000) / 10);
    case "plain":
      // Above 15, so "up from 12" isn't within a quarter of it.
      return String(20 + r.int(480));
  }
}

const WORDS = [
  "Revenue reached",
  "In FY2026 margin was",
  "Q3 headcount:",
  "up from 12 last year,",
  "a 3x gain to",
  "versus 2025's",
  "and",
];

function buildDeck(r: Rng) {
  const doc = new Y.Doc();
  const cells = new Map<string, string>();
  const tables: { id: string; rows: number; cols: number }[] = [];
  for (let t = 0; t < 1 + r.int(3); t++) {
    const rows = 3 + r.int(6);
    const cols = 2 + r.int(4);
    const grid: string[][] = [];
    for (let row = 0; row < rows; row++) {
      grid.push([]);
      for (let col = 0; col < cols; col++)
        grid[row].push(row === 0 ? `H${col}` : col === 0 ? `Row ${row}` : "0");
    }
    const id = addTable(doc, `Table ${t}`, grid);
    tables.push({ id, rows, cols });
  }

  const boxes: Box[] = [];
  for (let s = 0; s < 3 + r.int(8); s++) {
    const slideId = addSlide(doc);
    for (let b = 0; b < 1 + r.int(5); b++) {
      const slots: Slot[] = [];
      const words: string[] = [r.pick(WORDS)];
      for (let k = 0; k < 1 + r.int(3); k++) {
        const table = r.pick(tables);
        const row = 1 + r.int(table.rows - 1);
        const col = 1 + r.int(table.cols - 1);
        const key = `${table.id}:${row}:${col}`;
        // A cell keeps one format, the way a real metric would.
        const format = FORMATS[(row + col) % FORMATS.length];
        if (!cells.has(key)) {
          const value = randomValue(r, format);
          cells.set(key, value);
          setCell(doc, table.id, row, col, value);
        }
        slots.push({
          elementId: "",
          linkIndex: k,
          tableId: table.id,
          row,
          col,
          format,
          shows: formatNumber(cells.get(key)!, format),
        });
        // Unlinked numbers next to linked ones, to tempt false alarms.
        words.push(
          r.pick(WORDS) + (r.chance(0.3) ? ` in ${2000 + r.int(30)}` : ""),
        );
      }
      const text = render({ id: "", words, slots });
      const id = addElement(doc, slideId, {
        type: "text",
        w: 900,
        h: 400,
        text,
        links: slots.map((slot) => ({
          tableId: slot.tableId,
          row: slot.row,
          col: slot.col,
          format: slot.format,
        })),
      })!;
      for (const slot of slots) slot.elementId = id;
      boxes.push({ id, words, slots });
    }
  }
  return { doc, boxes, cells };
}

function render(box: Box): string {
  return box.words
    .map((word, i) =>
      i < box.slots.length
        ? [word, box.slots[i].shows, box.slots[i].extra]
            .filter(Boolean)
            .join(" ")
        : word,
    )
    .join(" ");
}

function rewrite(doc: Y.Doc, box: Box) {
  updateElement(doc, box.id, { text: render(box) });
}

// A different value that also looks different once formatted.
function differentValue(r: Rng, slot: Slot, current: string) {
  for (;;) {
    const value = randomValue(r, slot.format);
    if (formatNumber(value, slot.format) !== formatNumber(current, slot.format))
      return value;
  }
}

describe("number linter", () => {
  it(`catches at least 95% of planted errors with at most 1 false alarm per deck, over ${DECKS} decks`, () => {
    let planted = 0;
    let caught = 0;
    let worstFalseAlarms = 0;
    let cleanDeckAlarms = 0;

    for (let seed = 1; seed <= DECKS; seed++) {
      const r = rng(seed);
      const { doc, boxes, cells } = buildDeck(r);
      cleanDeckAlarms += lintDeck(readDeck(doc)).filter(
        (i) => i.kind === "number",
      ).length;

      const slots = boxes.flatMap((b) => b.slots);
      // Every cell's current value, kept apart from the deck.
      const cell = (s: Slot) => cells.get(`${s.tableId}:${s.row}:${s.col}`);

      for (let n = 0; n < 1 + r.int(5); n++) {
        const slot = r.pick(slots);
        const box = boxes.find((b) => b.id === slot.elementId)!;
        const key = `${slot.tableId}:${slot.row}:${slot.col}`;
        switch (r.int(8)) {
          case 0: // The source cell changes.
          case 1: {
            const value = differentValue(r, slot, cell(slot)!);
            cells.set(key, value);
            setCell(doc, slot.tableId, slot.row, slot.col, value);
            break;
          }
          case 2: // Someone types a different number on the slide.
            slot.shows = formatNumber(
              differentValue(r, slot, cell(slot)!),
              slot.format,
            );
            rewrite(doc, box);
            break;
          case 3: // Someone deletes the number.
            slot.shows = "TBD";
            rewrite(doc, box);
            break;
          case 4: // The cell is cleared.
            cells.set(key, "");
            setCell(doc, slot.tableId, slot.row, slot.col, "");
            break;
          case 5: // Harmless: the words around the numbers change.
            box.words = box.words.map((w) => `${w} (updated)`);
            rewrite(doc, box);
            break;
          case 6: {
            // Harmless: the cell changes but still shows the same.
            const current = cell(slot)!;
            const same = formatNumber(current, slot.format);
            for (const nudge of [1, -1, 10, -10]) {
              const value = String(Number(current) + nudge);
              if (current !== "" && formatNumber(value, slot.format) === same) {
                cells.set(key, value);
                setCell(doc, slot.tableId, slot.row, slot.col, value);
                break;
              }
            }
            break;
          }
          case 7: {
            // Someone writes a second, different number next to it, about
            // a tenth off, the way "1,340 customers 1,240" happened.
            // Only where no other number in the box is written the same
            // way, so there's no doubt which one it contradicts.
            const current = Number(cell(slot));
            const alone = box.slots.every(
              (o) => o === slot || KIND[o.format] !== KIND[slot.format],
            );
            const extra = formatNumber(
              String(Math.round(current * 1.1)),
              slot.format,
            );
            if (
              alone &&
              current >= 10 &&
              extra !== formatNumber(cell(slot)!, slot.format)
            ) {
              slot.extra = extra;
              rewrite(doc, box);
            }
          }
        }
      }

      // Ground truth: a slot is wrong when what it shows differs from its
      // cell's formatted value, or a second number contradicts it.
      const wrong = new Set(
        slots
          .filter(
            (s) =>
              s.shows !== formatNumber(cell(s) ?? "", s.format) ||
              s.extra !== undefined,
          )
          .map((s) => `${s.elementId}:${s.linkIndex}`),
      );
      const flagged = new Set(
        lintDeck(readDeck(doc))
          .filter((i) => i.kind === "number")
          .map((i) => `${i.elementId}:${i.linkIndex}`),
      );
      planted += wrong.size;
      caught += [...wrong].filter((k) => flagged.has(k)).length;
      const falseAlarms = [...flagged].filter((k) => !wrong.has(k)).length;
      worstFalseAlarms = Math.max(worstFalseAlarms, falseAlarms);
    }

    console.log(
      `number linter: caught ${caught}/${planted} planted errors (${((100 * caught) / planted).toFixed(1)}%), worst deck had ${worstFalseAlarms} false alarm(s)`,
    );
    expect(cleanDeckAlarms).toBe(0);
    expect(planted).toBeGreaterThan(200);
    expect(caught / planted).toBeGreaterThanOrEqual(0.95);
    expect(worstFalseAlarms).toBeLessThanOrEqual(1);
  });
});
