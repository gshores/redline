import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addElement,
  addSlide,
  addTable,
  elementVersion,
  getElement,
  type NumberLink,
  readDeck,
  setCell,
  updateElement,
} from "../src/shared/deck";
import { linkNumber, refreshNumber, writtenNumbers } from "../src/shared/links";
import { lintDeck } from "../src/shared/lint";
import { acceptProposal, addProposal } from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import { createUndoManager } from "../src/shared/undo";

const CLAUDE = { name: "Claude", color: "#f97316" };

function demo() {
  const doc = new Y.Doc();
  seedDemoDeck(doc);
  const deck = readDeck(doc);
  const box = (slide: number, has: string) =>
    deck.slides[slide - 1].elements.find((e) => e.text.includes(has))!.id;
  return {
    doc,
    tableId: deck.tables[0].id,
    customers: box(2, "customers"),
    nextYear: box(3, "Grow past"),
  };
}

// An agent's text edit to a box, proposed and accepted by a person.
function acceptText(doc: Y.Doc, elementId: string, text: string) {
  const proposal = addProposal(doc, CLAUDE, "Edit text", {
    kind: "updateElement",
    elementId,
    baseVersion: elementVersion(getElement(doc, elementId)!),
    changes: { text },
  });
  expect(acceptProposal(doc, proposal.id, "Pat")).toEqual({ ok: true });
}

const numberIssues = (doc: Y.Doc) =>
  lintDeck(readDeck(doc)).filter((i) => i.kind === "number");
const textOf = (doc: Y.Doc, id: string) => getElement(doc, id)!.text;

// One box with one link to a Figures table:
// Revenue 4,600,000 / 3,900,000, Margin 62, Customers 1,240.
function box(text: string, link: Omit<NumberLink, "tableId">) {
  const doc = new Y.Doc();
  const tableId = addTable(doc, "Figures", [
    ["Metric", "Now", "Before"],
    ["Revenue", "4600000", "3900000"],
    ["Margin", "62", "58"],
    ["Customers", "1240", "980"],
  ]);
  const id = addElement(doc, addSlide(doc), {
    type: "text",
    text,
    links: [{ tableId, ...link }],
  })!;
  return { doc, tableId, id };
}

const REVENUE = { row: 1, col: 1, format: "millions" } as const;
const MARGIN = { row: 2, col: 1, format: "percent" } as const;
const CUSTOMERS = { row: 3, col: 1, format: "number" } as const;
const messages = (text: string, link: Omit<NumberLink, "tableId">) =>
  numberIssues(box(text, link).doc).map((i) => i.message);

describe("the two misses a real agent reported in the demo deck", () => {
  it("slide 3: after an accepted fix, the next cell change is found and fixed in place", () => {
    const { doc, tableId, nextYear } = demo();
    setCell(doc, tableId, 1, 2, "4800000");
    acceptText(doc, nextYear, textOf(doc, nextYear).replace("$4.6M", "$4.8M"));
    expect(numberIssues(doc).filter((i) => i.elementId === nextYear)).toEqual(
      [],
    );
    // The link holds no copy of the text that could still say $4.6M.
    expect(getElement(doc, nextYear)!.links[0]).toEqual({
      tableId,
      row: 1,
      col: 2,
      format: "millions",
    });

    setCell(doc, tableId, 1, 2, "5000000");
    const [issue] = numberIssues(doc).filter((i) => i.elementId === nextYear);
    expect(issue.message).toBe(
      `"$4.8M" doesn't match Financials C2, which is $5M.`,
    );
    refreshNumber(doc, nextYear, issue.linkIndex!);
    expect(textOf(doc, nextYear)).toBe(
      "Grow past $5M in revenue.\nKeep gross margin above 62%.",
    );
  });

  it("slide 2: a second, different number next to the linked one is flagged", () => {
    const { doc, customers } = demo();
    updateElement(doc, customers, { text: "1,340 customers 1,240" });
    const issues = numberIssues(doc);
    expect(issues).toEqual([
      expect.objectContaining({
        elementId: customers,
        linkIndex: 0,
        message: `Also says "1,340", but Financials C4 is 1,240.`,
      }),
    ]);
    // There's no safe guess at which words to keep, so no one-click fix.
    expect(issues[0].expected).toBeUndefined();
    refreshNumber(doc, customers, 0);
    expect(textOf(doc, customers)).toBe("1,340 customers 1,240");
  });

  it("slide 2: the fix replaces an edited number instead of adding the right one after it", () => {
    const { doc, customers } = demo();
    updateElement(doc, customers, { text: "1,340 customers" });
    const [issue] = numberIssues(doc);
    expect(issue.message).toBe(
      `"1,340" doesn't match Financials C4, which is 1,240.`,
    );
    expect(issue.expected).toBe("1,240");
    refreshNumber(doc, customers, 0);
    expect(textOf(doc, customers)).toBe("1,240 customers");
    expect(numberIssues(doc)).toEqual([]);
  });

  it("a link saved with an old `shown` text is read the same way", () => {
    const { doc, tableId, id } = box("$4.8M revenue", REVENUE);
    updateElement(doc, id, {
      links: [{ tableId, ...REVENUE, shown: "$4.6M" } as NumberLink],
    });
    setCell(doc, tableId, 1, 1, "4800000");
    expect(numberIssues(doc)).toEqual([]);
    setCell(doc, tableId, 1, 1, "5000000");
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("$5M revenue");
  });
});

describe("reading numbers in text", () => {
  it("reads amounts, and skips numbers that are part of a name", () => {
    const read = (text: string) =>
      writtenNumbers(text).map(({ text, value, kind, year }) => ({
        text,
        value,
        kind,
        year,
      }));
    expect(read("$4.6M, 4,600,000 and 62% in FY2026, Q3 and 2025.")).toEqual([
      { text: "$4.6M", value: 4_600_000, kind: "money", year: false },
      { text: "4,600,000", value: 4_600_000, kind: "count", year: false },
      { text: "62%", value: 62, kind: "percent", year: false },
      { text: "2025", value: 2025, kind: "count", year: true },
    ]);
    expect(read("a 3x gain, 1.5x faster, $2.1 million, 12K users")).toEqual([
      { text: "$2.1 million", value: 2_100_000, kind: "money", year: false },
      { text: "12K", value: 12_000, kind: "count", year: false },
    ]);
  });
});

describe("formatting doesn't matter, the value does", () => {
  it("$4.6M, $4,600,000, 4,600,000 and 4600000 all show a millions link", () => {
    for (const text of ["$4.6M", "$4,600,000", "4,600,000", "4600000"])
      expect(messages(`Revenue ${text}`, REVENUE)).toEqual([]);
  });

  it("62% and 62 show a percent link; $62 doesn't", () => {
    expect(messages("62% margin", MARGIN)).toEqual([]);
    expect(messages("Margin (%): 62", MARGIN)).toEqual([]);
    expect(messages("$62 margin", MARGIN)).toHaveLength(1);
  });

  it("1,240 and 1240 show a number link; 1,240% doesn't", () => {
    expect(messages("1,240 customers", CUSTOMERS)).toEqual([]);
    expect(messages("1240 customers", CUSTOMERS)).toEqual([]);
    expect(messages("1,240% customers", CUSTOMERS)).toHaveLength(1);
  });

  it("a number must be right to the digits it shows", () => {
    // $5M is 4.6M rounded, but not what the link shows; $4.62M is too
    // precise to be 4,600,000.
    expect(messages("Revenue $5M", REVENUE)).toEqual([
      `"$5M" doesn't match Figures B2, which is $4.6M.`,
    ]);
    expect(messages("Revenue $4.62M", REVENUE)).toEqual([
      `"$4.62M" doesn't match Figures B2, which is $4.6M.`,
    ]);
  });
});

describe("numbers that contradict a linked one", () => {
  it("flags a second number for the same thing", () => {
    expect(messages("62% margin (65%)", MARGIN)).toEqual([
      `Also says "65%", but Figures B3 is 62%.`,
    ]);
    expect(messages("Revenue $4.6M, or $4.8M", REVENUE)).toEqual([
      `Also says "$4.8M", but Figures B2 is $4.6M.`,
    ]);
    // A comparison that isn't in a source table can't be told apart.
    expect(messages("1,240 customers, up from 1,100", CUSTOMERS)).toEqual([
      `Also says "1,100", but Figures B4 is 1,240.`,
    ]);
  });

  it("leaves unrelated numbers alone", () => {
    const fine = [
      // Years, and numbers that are part of a name.
      ["1,240 customers in 2026, more than in FY2025 or Q3 2024", CUSTOMERS],
      // Far from the linked number in size.
      ["1,240 customers in 14 countries", CUSTOMERS],
      ["Revenue $4.6M, costs $3.1M", REVENUE],
      // Written another way: a percent next to a count.
      ["1,240 customers, up 1,100%", CUSTOMERS],
      // Another value from a source table.
      ["Revenue grew from $3.9M to $4.6M", REVENUE],
      ["1,240 customers, up from 980", CUSTOMERS],
      // The same value twice, in two formats.
      ["Revenue $4.6M ($4,600,000)", REVENUE],
    ] as const;
    for (const [text, link] of fine) expect(messages(text, link)).toEqual([]);
  });

  it("waits until every linked number is found", () => {
    // 1,100 may be the number someone typed over 1,240, so it's not also
    // called a contradiction.
    const { doc, tableId, id } = box("1,100 customers and 62%", CUSTOMERS);
    updateElement(doc, id, {
      text: "1,100 customers and 62%",
      links: [
        { tableId, ...CUSTOMERS },
        { tableId, ...MARGIN },
      ],
    });
    expect(numberIssues(doc).map((i) => i.message)).toEqual([
      `"1,100" doesn't match Figures B4, which is 1,240.`,
    ]);
  });

  it("needs a number for each link, so a cell linked twice is checked twice", () => {
    const { doc, tableId, id } = box("", CUSTOMERS);
    updateElement(doc, id, {
      text: "1,240 customers, and 1,180 of them stayed",
      links: [
        { tableId, ...CUSTOMERS },
        { tableId, ...CUSTOMERS },
      ],
    });
    expect(numberIssues(doc).map((i) => i.message)).toEqual([
      `"1,180" doesn't match Figures B4, which is 1,240.`,
    ]);
  });
});

describe("the one-click fix", () => {
  it("replaces the number that went stale, not a table value next to it", () => {
    const { doc, tableId, id } = box(
      "Revenue grew from $3.9M to $4.6M",
      REVENUE,
    );
    setCell(doc, tableId, 1, 1, "4200000");
    const [issue] = numberIssues(doc);
    expect(issue.message).toBe(
      `"$4.6M" doesn't match Figures B2, which is $4.2M.`,
    );
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("Revenue grew from $3.9M to $4.2M");
  });

  it("doesn't guess between two numbers that could be the stale one", () => {
    const { doc, tableId, id } = box("Revenue $4.6M, costs $4.5M", REVENUE);
    setCell(doc, tableId, 1, 1, "4800000");
    const issues = numberIssues(doc);
    expect(issues.map((i) => i.message)).toEqual([
      `Figures B2 is $4.8M, but it's not clear which of "$4.6M", "$4.5M" should say so.`,
    ]);
    expect(issues[0].expected).toBeUndefined();
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("Revenue $4.6M, costs $4.5M");
  });

  it("replaces negative numbers and zeros instead of adding after them", () => {
    const cases = [
      ["Margin -5%", "-5", "-6", "Margin -6%"],
      ["Growth 5%", "5", "-2", "Growth -2%"],
      ["Churn 5%", "5", "0", "Churn 0%"],
      ["Churn 0%", "0", "3", "Churn 3%"],
      // A dash between numbers isn't a minus sign.
      ["Growth 10-15%", "15", "18", "Growth 10-18%"],
    ] as const;
    for (const [text, from, to, fixed] of cases) {
      const { doc, tableId, id } = box(text, MARGIN);
      setCell(doc, tableId, 2, 1, from);
      expect(numberIssues(doc)).toEqual([]);
      setCell(doc, tableId, 2, 1, to);
      refreshNumber(doc, id, 0);
      expect(textOf(doc, id)).toBe(fixed);
      expect(numberIssues(doc)).toEqual([]);
    }
  });

  it("adds the value when nothing on the slide stands for it", () => {
    const { doc, id } = box("Revenue TBD", REVENUE);
    expect(numberIssues(doc)[0].message).toBe(
      "The number linked to Figures B2 isn't on the slide; it should be $4.6M.",
    );
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("Revenue TBD $4.6M");
  });

  it("can be undone", () => {
    const { doc, tableId, id } = box("$4.6M revenue", REVENUE);
    setCell(doc, tableId, 1, 1, "4800000");
    const undo = createUndoManager(doc);
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("$4.8M revenue");
    undo.undo();
    expect(textOf(doc, id)).toBe("$4.6M revenue");
    expect(numberIssues(doc)).toHaveLength(1);
  });

  it("flags an empty cell without offering to put nothing in", () => {
    const { doc, tableId } = box("$4.6M revenue", REVENUE);
    setCell(doc, tableId, 1, 1, "");
    const issues = numberIssues(doc);
    expect(issues.map((i) => i.message)).toEqual([
      "A number here is linked to Figures B2, which is empty.",
    ]);
    expect(issues[0].expected).toBeUndefined();
  });
});

describe("links stay right as the text changes", () => {
  it("through a person's edit", () => {
    const { doc, tableId, id } = box("$4.6M revenue", REVENUE);
    updateElement(doc, id, { text: "Revenue this year: $4,600,000" });
    expect(numberIssues(doc)).toEqual([]);
    setCell(doc, tableId, 1, 1, "4800000");
    refreshNumber(doc, id, 0);
    expect(textOf(doc, id)).toBe("Revenue this year: $4.8M");
  });

  it("through an accepted suggestion, and its undo and redo", () => {
    const { doc, tableId, nextYear } = demo();
    const before = textOf(doc, nextYear);
    setCell(doc, tableId, 1, 2, "4800000");
    const undo = createUndoManager(doc);
    acceptText(doc, nextYear, before.replace("$4.6M", "$4.8M"));
    expect(numberIssues(doc).map((i) => i.slideNumber)).toEqual([2]);

    undo.undo();
    expect(textOf(doc, nextYear)).toBe(before);
    expect(numberIssues(doc).map((i) => i.slideNumber)).toEqual([2, 3]);

    undo.redo();
    expect(numberIssues(doc).map((i) => i.slideNumber)).toEqual([2]);
  });

  it("linking the same cell twice adds the number a second time", () => {
    const { doc, tableId, id } = box("1,240 customers", CUSTOMERS);
    linkNumber(doc, id, { tableId, ...CUSTOMERS });
    expect(textOf(doc, id)).toBe("1,240 customers 1,240");
    expect(numberIssues(doc)).toEqual([]);
  });

  it("reads a link to a cell that can't exist as a missing cell", () => {
    for (const row of [-1, 0.5, 99]) {
      const { doc } = box("$4.6M", { ...REVENUE, row });
      const [issue, ...more] = numberIssues(doc);
      expect(issue.message).toMatch(/which no longer exists/);
      expect(more).toEqual([]);
    }
  });

  it("linking a number already on the slide in another format doesn't add it again", () => {
    const { doc, tableId, id } = box("Revenue 4,600,000 at 62%", MARGIN);
    linkNumber(doc, id, { tableId, ...REVENUE });
    expect(textOf(doc, id)).toBe("Revenue 4,600,000 at 62%");
    linkNumber(doc, id, { tableId, ...CUSTOMERS });
    expect(textOf(doc, id)).toBe("Revenue 4,600,000 at 62% 1,240");
    expect(getElement(doc, id)!.links).toHaveLength(3);
    expect(numberIssues(doc)).toEqual([]);
  });
});
