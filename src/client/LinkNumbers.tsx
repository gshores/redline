import { useState } from "react";
import type * as Y from "yjs";
import {
  cellName,
  formatNumber,
  getCell,
  type NumberFormat,
  type NumberLink,
  type SlideElement,
  type SourceTable,
  unlinkNumber,
} from "../shared/deck";
import { linkNumber } from "../shared/links";

const FORMATS: Record<NumberFormat, string> = {
  millions: "$4.6M",
  currency: "$4,600,000",
  number: "4,600,000",
  percent: "62%",
  plain: "As typed",
};

// Lists a box's linked numbers and links a new one to a source cell.
export function LinkNumbers(props: {
  doc: Y.Doc;
  el: SlideElement;
  tables: SourceTable[];
}) {
  const { doc, el, tables } = props;
  const [cell, setCell] = useState("");
  const [format, setFormat] = useState<NumberFormat>("number");
  const tableName = (id: string) =>
    tables.find((t) => t.id === id)?.name ?? "deleted table";
  // What the cell says now, the way the link shows it.
  const shownFor = (l: NumberLink) => {
    const value = getCell({ tables }, l.tableId, l.row, l.col);
    return value === null ? "?" : formatNumber(value, l.format);
  };

  // Every non-header cell, labelled with its row and column headers.
  const options = tables.flatMap((t) =>
    t.cells.slice(1).flatMap((row, r) =>
      row.slice(1).map((value, c) => ({
        key: `${t.id}:${r + 1}:${c + 1}`,
        label: `${t.name} ${cellName(r + 1, c + 1)}: ${row[0]} ${t.cells[0][c + 1]} = ${value}`,
      })),
    ),
  );

  const link = () => {
    const [tableId, row, col] = cell.split(":");
    if (!tableId) return;
    linkNumber(doc, el.id, {
      tableId,
      row: Number(row),
      col: Number(col),
      format,
    });
  };

  const preview = (() => {
    const [tableId, row, col] = cell.split(":");
    const t = tables.find((x) => x.id === tableId);
    const value = t?.cells[Number(row)]?.[Number(col)];
    return value === undefined ? null : formatNumber(value, format);
  })();

  return (
    <div className="links">
      <h4>Linked numbers</h4>
      {el.links.length === 0 && (
        <p className="hint">None. Link one so the linter can watch it.</p>
      )}
      {el.links.map((l, i) => (
        <div key={i} className="link">
          <span>
            {shownFor(l)} ← {tableName(l.tableId)} {cellName(l.row, l.col)}
          </span>
          <button onClick={() => unlinkNumber(doc, el.id, i)}>Unlink</button>
        </div>
      ))}
      <select value={cell} onChange={(e) => setCell(e.target.value)}>
        <option value="">Pick a source cell…</option>
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      <div className="link-row">
        <select
          value={format}
          onChange={(e) => setFormat(e.target.value as NumberFormat)}
        >
          {Object.entries(FORMATS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button disabled={!preview} onClick={link}>
          Link {preview ?? ""}
        </button>
      </div>
    </div>
  );
}
