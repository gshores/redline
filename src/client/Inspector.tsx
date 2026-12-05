import type * as Y from "yjs";
import {
  deleteElement,
  duplicateElement,
  type ElementFields,
  type SlideElement,
  type SourceTable,
  updateElement,
} from "../shared/deck";
import { LinkNumbers } from "./LinkNumbers";

const NAMES = { text: "Text box", rect: "Rectangle", ellipse: "Ellipse" };

export function Inspector({
  doc,
  el,
  tables,
  onSelect,
}: {
  doc: Y.Doc;
  el: SlideElement;
  tables: SourceTable[];
  onSelect: (id: string | null) => void;
}) {
  const set = (changes: Partial<ElementFields>) =>
    updateElement(doc, el.id, changes);
  const number = (key: "x" | "y" | "w" | "h" | "fontSize") => (
    <label>
      {key === "fontSize" ? "Font size" : key}
      <input
        type="number"
        value={el[key]}
        onChange={(e) => {
          const value = Number(e.target.value);
          if (Number.isFinite(value)) set({ [key]: value });
        }}
      />
    </label>
  );

  return (
    <section className="panel inspector">
      <h3>{NAMES[el.type]}</h3>
      <div className="grid">
        {number("x")}
        {number("y")}
        {number("w")}
        {number("h")}
      </div>
      <div className="grid">
        <label>
          Fill
          <input
            type="color"
            value={el.fill === "none" ? "#ffffff" : el.fill}
            onChange={(e) => set({ fill: e.target.value })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={el.fill === "none"}
            onChange={(e) =>
              set({ fill: e.target.checked ? "none" : "#e5e7eb" })
            }
          />
          No fill
        </label>
        <label>
          Text color
          <input
            type="color"
            value={el.color}
            onChange={(e) => set({ color: e.target.value })}
          />
        </label>
        {number("fontSize")}
      </div>
      <p className="hint">Double-click a box to edit its text.</p>
      <LinkNumbers doc={doc} el={el} tables={tables} />
      <div className="actions">
        <button
          onClick={() => onSelect(duplicateElement(doc, el.id))}
          title="Duplicate (Ctrl+D)"
        >
          Duplicate
        </button>
        <button className="danger" onClick={() => deleteElement(doc, el.id)}>
          Delete box
        </button>
      </div>
    </section>
  );
}
