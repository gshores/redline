import type * as Y from "yjs";
import {
  type Deck,
  findNumber,
  formatNumber,
  getCell,
  getElement,
  type NumberLink,
  readTables,
  type SlideElement,
  updateElement,
} from "./deck";

// A link stores only which cell and which format. Which number in the text is
// the linked one is worked out from the text each time, so an edit, an
// accepted suggestion or an undo can't leave the link pointing at old text.

type Kind = "money" | "percent" | "count";

// A number as written in a box's text.
export interface WrittenNumber {
  text: string;
  at: number;
  value: number;
  // What one in its last shown digit is worth: 0.1M for "$4.6M".
  step: number;
  kind: Kind;
  year: boolean;
}

const SCALE: Record<string, number> = {
  K: 1e3,
  M: 1e6,
  B: 1e9,
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
};

// "$4.6M", "4,600,000", "62%", "1,240", "3.5 million", "-5%", "$-1,300".
// Not a number glued to letters ("FY2026", "Q3", "3x"), which is a name, not
// an amount. A minus sign counts only at the start of a word, so the "15%"
// in "10-15%" stays positive.
const NUMBER =
  /(?<![\p{L}\d.,$])((?<![^\s(])-)?(\$)?(-)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%|[KMB]|\s(?:thousand|million|billion))?(?![\p{L}\d]|[.,]\d)/gu;

export function writtenNumbers(text: string): WrittenNumber[] {
  return [...text.matchAll(NUMBER)].map((m) => {
    const [
      whole,
      minus,
      dollar,
      dollarMinus,
      digits,
      decimals = "",
      suffix = "",
    ] = m;
    const scale = SCALE[suffix.trim()] ?? 1;
    const places = Math.max(0, decimals.length - 1);
    const sign = minus || dollarMinus ? -1 : 1;
    return {
      text: whole,
      at: m.index,
      value: sign * Number(digits.replace(/,/g, "") + decimals) * scale,
      step: 10 ** -places * scale,
      kind: dollar ? "money" : suffix === "%" ? "percent" : "count",
      year:
        sign > 0 &&
        !dollar &&
        !suffix &&
        !decimals &&
        /^(19|20)\d\d$/.test(digits),
    };
  });
}

const near = (a: number, b: number, within: number) =>
  Math.abs(a - b) <= within + 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

// Whether a written number shows a cell, given what the link's format makes
// of the cell. It must be the value the link shows, to the digits the link
// shows, and the cell's value to the digits it shows itself: "$4,600,000" and
// "4600000" show $4.6M, "$5M" and "$4.62M" don't. A bare number can stand for
// money or a percent; "$" and "%" must match the format.
function shows(n: WrittenNumber, want: WrittenNumber, cell: number) {
  return (
    (n.kind === "count" || n.kind === want.kind) &&
    near(n.value, want.value, want.step / 2) &&
    near(n.value, cell, n.step / 2)
  );
}

function cellValue(cell: string) {
  const text = cell.replace(/[$,%\s]/g, "");
  return text === "" ? NaN : Number(text);
}

// A number counts as the same thing as a linked one when it's written the same
// way and is within a quarter of its size: 1,340 next to 1,240, not 14 next to
// 1,240 or $3.1M next to $4.6M.
const SAME_THING = { below: 0.8, above: 1.25 };
// A number the cell's new value replaces is at most ten times off.
const REPLACEABLE = { below: 0.1, above: 10 };

// How big a number is, for telling how far apart two are. Sign aside, so a
// value that went negative still finds the number it replaces, and at least
// one of the linked number's last digit, so a value of 0 has a size.
const size = (n: WrittenNumber, want: WrittenNumber) =>
  Math.max(Math.abs(n.value), want.step);

function within(
  n: WrittenNumber,
  want: WrittenNumber,
  band: typeof SAME_THING,
) {
  const ratio = size(n, want) / size(want, want);
  return n.kind === want.kind && ratio >= band.below && ratio <= band.above;
}

const distance = (n: WrittenNumber, want: WrittenNumber) =>
  Math.abs(Math.log(size(n, want) / size(want, want)));

export interface LinkCheck {
  link: NumberLink;
  // The cell's value in the link's format; null if the cell is gone.
  expected: string | null;
  ok: boolean;
  // The number on the slide that stands where the cell's value should be.
  wrong?: WrittenNumber;
  // When more than one number could be the one that went stale: which one
  // is for a person to say, so there's no one-click fix.
  unsure?: WrittenNumber[];
  // Numbers next to a correct one that say something else about it.
  conflicts: WrittenNumber[];
}

// Checks every linked number in a box, and every other number that could be
// mistaken for one. A number is fine if it shows one of the box's linked
// cells, is a year, is written another way (a count next to a percent), is
// far from every linked number in size, or is a value in one of the deck's
// source tables ("up from $3.9M last year").
export function checkLinks(
  deck: Pick<Deck, "tables">,
  el: SlideElement,
): LinkCheck[] {
  const written = writtenNumbers(el.text);
  // Numbers that show a linked cell, and so aren't loose.
  const used = new Set<WrittenNumber>();
  // Each link needs a number of its own, so a cell linked twice needs two.
  const owned = new Set<WrittenNumber>();
  // `want` is the expected value as a written number, when the cell holds one.
  const checks = el.links.map((link): LinkCheck & { want?: WrittenNumber } => {
    const cell = getCell(deck, link.tableId, link.row, link.col);
    if (cell === null)
      return { link, expected: null, ok: false, conflicts: [] };
    const expected = formatNumber(cell, link.format);
    const [want] = writtenNumbers(expected);
    const value = cellValue(cell);
    if (want?.text !== expected || !Number.isFinite(value))
      return {
        link,
        expected,
        ok: !!expected && findNumber(el.text, expected) >= 0,
        conflicts: [],
      };
    const matches = written.filter((n) => shows(n, want, value));
    matches.forEach((n) => used.add(n));
    // One written exactly as the format writes it goes first, so "$4.6M
    // ($4,600,000)" can be linked in both formats.
    const [own] = matches
      .filter((n) => !owned.has(n))
      .sort(
        (a, b) => Number(b.text === expected) - Number(a.text === expected),
      );
    if (own) owned.add(own);
    return { link, expected, ok: !!own, want, conflicts: [] };
  });

  const loose = () => written.filter((n) => !used.has(n) && !n.year);

  // Each linked number that's missing takes the loose number of its kind it
  // could be as the one it should replace, passing over values from the
  // tables ("up from $3.9M"). Without knowing the old value, two such numbers
  // ("Revenue $1.2M, costs $1.25M") can't be told apart, and guessing would
  // overwrite the wrong one.
  for (const check of checks) {
    const want = check.want;
    if (check.ok || !want) continue;
    const rank = (n: WrittenNumber) =>
      (inTables(deck, n) ? 100 : 0) + distance(n, want);
    const candidates = loose()
      .filter((n) => within(n, want, REPLACEABLE))
      .sort((a, b) => rank(a) - rank(b));
    const notInTables = candidates.filter((n) => !inTables(deck, n));
    if (notInTables.length > 1) check.unsure = notInTables;
    else if (candidates.length > 0) {
      check.wrong = candidates[0];
      used.add(candidates[0]);
    }
  }

  // What's left and close in size to a correct linked number contradicts it.
  // Only once every linked number is found: until then a loose number may be
  // a missing one's, and the box is flagged for that already.
  const allFound = checks.every((c) => c.ok);
  for (const n of allFound ? loose() : []) {
    const [owner] = checks
      .filter(
        (c) => c.want && within(n, c.want, SAME_THING) && !inTables(deck, n),
      )
      .sort((a, b) => distance(n, a.want!) - distance(n, b.want!));
    owner?.conflicts.push(n);
  }

  return checks.map(({ link, expected, ok, wrong, unsure, conflicts }) => ({
    link,
    expected,
    ok,
    wrong,
    unsure,
    conflicts,
  }));
}

function inTables(deck: Pick<Deck, "tables">, n: WrittenNumber) {
  return deck.tables.some((table) =>
    table.cells.some((row) =>
      row.some((cell) => near(n.value, cellValue(cell), n.step / 2)),
    ),
  );
}

// Ties a number in a box to a cell. The cell's formatted value is added to the
// box's text unless the text already shows it.
export function linkNumber(
  doc: Y.Doc,
  elementId: string,
  link: NumberLink,
): void {
  doc.transact(() => {
    const el = getElement(doc, elementId);
    if (!el) return;
    const tables = readTables(doc);
    // Checked with the box's other links, which each own a number already.
    const links = [...el.links, link];
    const check = checkLinks({ tables }, { ...el, links }).at(-1)!;
    if (check.expected === null) return;
    updateElement(doc, elementId, {
      text: check.ok ? el.text : `${el.text} ${check.expected}`.trim(),
      links,
    });
  });
}

// Puts the cell's current value on the slide in place of the number that
// stands where it should be, or after the text if there's none.
export function refreshNumber(
  doc: Y.Doc,
  elementId: string,
  index: number,
): void {
  doc.transact(() => {
    const el = getElement(doc, elementId);
    const check = el && checkLinks({ tables: readTables(doc) }, el)[index];
    if (!el || !check || check.ok || check.unsure || !check.expected) return;
    const { wrong, expected } = check;
    const text = wrong
      ? el.text.slice(0, wrong.at) +
        expected +
        el.text.slice(wrong.at + wrong.text.length)
      : `${el.text} ${expected}`.trim();
    updateElement(doc, elementId, { text });
  });
}
