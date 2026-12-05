import { useRef } from "react";
import type * as Y from "yjs";
import {
  deleteElement,
  duplicateElement,
  type ElementFields,
  setBackground,
  type Slide,
  type SlideElement,
  type SourceTable,
  updateElement,
} from "../shared/deck";
import { uploadImage } from "./images";
import { LinkNumbers } from "./LinkNumbers";

export const NAMES = {
  text: "Text box",
  rect: "Rectangle",
  ellipse: "Ellipse",
  image: "Image",
};

const BACKGROUNDS = [
  "#ffffff",
  "#f8fafc",
  "#f1f5f9",
  "#fef3c7",
  "#ecfdf5",
  "#eff6ff",
  "#1e293b",
  "#0f172a",
];

type NumberKey = "x" | "y" | "w" | "h" | "fontSize" | "strokeWidth" | "radius";

const LABELS: Record<NumberKey, string> = {
  x: "X",
  y: "Y",
  w: "Width",
  h: "Height",
  fontSize: "Size",
  strokeWidth: "Width",
  radius: "Corners",
};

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
  const replaceRef = useRef<HTMLInputElement>(null);
  const set = (changes: Partial<ElementFields>) =>
    updateElement(doc, el.id, changes);
  const number = (key: NumberKey, min?: number) => (
    <label>
      {LABELS[key]}
      <input
        type="number"
        min={min}
        value={el[key]}
        onChange={(e) => {
          const value = Number(e.target.value);
          if (Number.isFinite(value) && (min === undefined || value >= min))
            set({ [key]: value });
        }}
      />
    </label>
  );
  const isImage = el.type === "image";

  return (
    <section className="panel inspector">
      <h3>Format {NAMES[el.type].toLowerCase()}</h3>
      <div className="grid">
        {number("x")}
        {number("y")}
        {number("w", 1)}
        {number("h", 1)}
      </div>

      <h4>{isImage ? "Picture" : "Shape"}</h4>
      <div className="grid">
        {!isImage && (
          <div className="field">
            Fill
            <span className="color-row">
              <input
                type="color"
                value={el.fill === "none" ? "#ffffff" : el.fill}
                onChange={(e) => set({ fill: e.target.value })}
              />
              <label className="check">
                <input
                  type="checkbox"
                  checked={el.fill === "none"}
                  onChange={(e) =>
                    set({ fill: e.target.checked ? "none" : "#e5e7eb" })
                  }
                />
                None
              </label>
            </span>
          </div>
        )}
        <div className="field">
          Border
          <span className="color-row">
            <input
              type="color"
              value={el.stroke === "none" ? "#111827" : el.stroke}
              onChange={(e) => set({ stroke: e.target.value })}
            />
            <label className="check">
              <input
                type="checkbox"
                checked={el.stroke === "none"}
                onChange={(e) =>
                  set({ stroke: e.target.checked ? "none" : "#111827" })
                }
              />
              None
            </label>
          </span>
        </div>
        {el.stroke !== "none" && number("strokeWidth", 0)}
        {el.type === "rect" && number("radius", 0)}
      </div>
      {isImage && (
        <div className="actions">
          <button onClick={() => replaceRef.current?.click()}>
            Replace image
          </button>
          <input
            ref={replaceRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              const src = file ? await uploadImage(file) : null;
              if (src) set({ src });
            }}
          />
        </div>
      )}

      {!isImage && <LinkNumbers doc={doc} el={el} tables={tables} />}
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

// What shows when no box is selected: the slide's own settings.
export function SlideSettings({ doc, slide }: { doc: Y.Doc; slide: Slide }) {
  return (
    <section className="panel inspector">
      <h3>Slide</h3>
      <div className="field">
        Background
        <span className="swatches">
          {BACKGROUNDS.map((color) => (
            <button
              key={color}
              className={`swatch${slide.background === color ? " on" : ""}`}
              style={{ background: color }}
              title={color}
              aria-label={`Background ${color}`}
              onClick={() => setBackground(doc, slide.id, color)}
            />
          ))}
          <input
            type="color"
            value={slide.background}
            title="Any color"
            onChange={(e) => setBackground(doc, slide.id, e.target.value)}
          />
        </span>
      </div>
      <p className="hint">
        Select a box to style it. Paste or drop a picture onto the slide to add
        it.
      </p>
    </section>
  );
}
