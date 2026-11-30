import type * as Y from "yjs";
import { addElement, addSlide, addTable, formatNumber } from "./deck";

// A small deck to start from, so a new deck has something to edit and link.
export function seedDemoDeck(doc: Y.Doc): void {
  doc.transact(() => {
    const table = addTable(doc, "Financials", [
      ["Metric", "FY2025", "FY2026"],
      ["Revenue", "3900000", "4600000"],
      ["Gross margin", "58", "62"],
      ["Customers", "980", "1240"],
    ]);
    const revenue = formatNumber("4600000", "millions");
    const margin = formatNumber("62", "percent");
    const customers = formatNumber("1240", "number");

    const title = addSlide(doc);
    addElement(doc, title, {
      type: "text",
      x: 80,
      y: 180,
      w: 800,
      h: 80,
      fontSize: 48,
      text: "FY2026 Business Review",
    });
    addElement(doc, title, {
      type: "text",
      x: 80,
      y: 270,
      w: 800,
      h: 50,
      fontSize: 24,
      color: "#6b7280",
      text: "Prepared by the finance team",
    });

    const results = addSlide(doc);
    addElement(doc, results, {
      type: "text",
      x: 60,
      y: 40,
      w: 840,
      h: 70,
      fontSize: 40,
      text: "Results",
    });
    addElement(doc, results, {
      type: "rect",
      x: 60,
      y: 150,
      w: 260,
      h: 160,
      fill: "#4f7cff",
      fontSize: 32,
      text: `${revenue} revenue`,
      links: [
        { tableId: table, row: 1, col: 2, format: "millions", shown: revenue },
      ],
    });
    addElement(doc, results, {
      type: "rect",
      x: 350,
      y: 150,
      w: 260,
      h: 160,
      fill: "#16a34a",
      fontSize: 32,
      text: `${margin} gross margin`,
      links: [
        { tableId: table, row: 2, col: 2, format: "percent", shown: margin },
      ],
    });
    addElement(doc, results, {
      type: "rect",
      x: 640,
      y: 150,
      w: 260,
      h: 160,
      fill: "#9333ea",
      fontSize: 32,
      text: `${customers} customers`,
      links: [
        { tableId: table, row: 3, col: 2, format: "number", shown: customers },
      ],
    });

    const next = addSlide(doc);
    addElement(doc, next, {
      type: "text",
      x: 60,
      y: 40,
      w: 840,
      h: 70,
      fontSize: 40,
      text: "Next year",
    });
    addElement(doc, next, {
      type: "text",
      x: 60,
      y: 130,
      w: 840,
      h: 200,
      fontSize: 28,
      text: `Grow past ${revenue} in revenue.\nKeep gross margin above ${margin}.`,
      links: [
        { tableId: table, row: 1, col: 2, format: "millions", shown: revenue },
        { tableId: table, row: 2, col: 2, format: "percent", shown: margin },
      ],
    });
  });
}
