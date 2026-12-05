import type { ReactNode } from "react";
import type * as Y from "yjs";
import {
  type Align,
  type ElementFields,
  type ElementType,
  moveElement,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
  updateElement,
  type VAlign,
} from "../shared/deck";
import { Icon, type IconName } from "./Icon";

const FONTS = [
  "Arial",
  "Helvetica",
  "Verdana",
  "Trebuchet MS",
  "Georgia",
  "Times New Roman",
  "Courier New",
];

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="ribbon-group" role="group" aria-label={label}>
      <div className="ribbon-controls">{children}</div>
      <div className="ribbon-label">{label}</div>
    </div>
  );
}

function Big(props: {
  icon: IconName;
  label: string;
  title: string;
  onClick?: () => void;
  href?: string;
}) {
  const inside = (
    <>
      <Icon name={props.icon} />
      <span>{props.label}</span>
    </>
  );
  return props.href ? (
    <a className="button big" href={props.href} title={props.title}>
      {inside}
    </a>
  ) : (
    <button className="big" title={props.title} onClick={props.onClick}>
      {inside}
    </button>
  );
}

function Small(props: {
  icon: IconName;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  on?: boolean;
  label?: string;
}) {
  return (
    <button
      className={`small${props.on ? " on" : ""}${props.label ? " labeled" : ""}`}
      title={props.title}
      aria-label={props.title}
      aria-pressed={props.on}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} />
      {props.label && <span>{props.label}</span>}
    </button>
  );
}

const ALIGNS: [Align, IconName, string][] = [
  ["left", "alignLeft", "Align left"],
  ["center", "alignCenter", "Center"],
  ["right", "alignRight", "Align right"],
];
const VALIGNS: [VAlign, IconName, string][] = [
  ["top", "top", "Text at the top"],
  ["middle", "middle", "Text in the middle"],
  ["bottom", "bottom", "Text at the bottom"],
];

// The bar across the top of the editor, grouped the way PowerPoint's Home
// tab is: slides, things to insert, then the look of the selected box.
export function Ribbon(props: {
  doc: Y.Doc;
  slide: Slide | null;
  slideIndex: number;
  slideCount: number;
  selected: SlideElement | null;
  undo: Y.UndoManager | null;
  exportHref: string;
  onAdd: (type: ElementType) => void;
  onPickImage: () => void;
  onPickPptx: () => void;
  onNewSlide: () => void;
  onDuplicateSlide: () => void;
  onDeleteSlide: () => void;
}) {
  const { doc, slide, selected: el, undo } = props;
  const set = (changes: Partial<ElementFields>) =>
    el && updateElement(doc, el.id, changes);
  const noText = !el || el.type === "image";
  const index = el && slide ? slide.elements.indexOf(el) : -1;
  const last = (slide?.elements.length ?? 0) - 1;

  return (
    <div className="ribbon" role="toolbar" aria-label="Editing">
      <Group label="Undo">
        <div className="stack">
          <Small
            icon="undo"
            title="Undo (Ctrl+Z)"
            disabled={!undo?.canUndo()}
            onClick={() => undo?.undo()}
          />
          <Small
            icon="redo"
            title="Redo (Ctrl+Shift+Z)"
            disabled={!undo?.canRedo()}
            onClick={() => undo?.redo()}
          />
        </div>
      </Group>

      <Group label="Slides">
        <Big
          icon="plus"
          label="New slide"
          title="Add a slide after this one"
          onClick={props.onNewSlide}
        />
        <div className="stack">
          <Small
            icon="copy"
            label="Duplicate"
            title="Duplicate this slide"
            disabled={!slide}
            onClick={props.onDuplicateSlide}
          />
          <Small
            icon="trash"
            label="Delete"
            title="Delete this slide"
            disabled={!slide || props.slideCount < 2}
            onClick={props.onDeleteSlide}
          />
        </div>
      </Group>

      <Group label="Insert">
        <Big
          icon="text"
          label="Text box"
          title="Add a text box"
          onClick={() => props.onAdd("text")}
        />
        <Big
          icon="rect"
          label="Rectangle"
          title="Add a rectangle"
          onClick={() => props.onAdd("rect")}
        />
        <Big
          icon="ellipse"
          label="Ellipse"
          title="Add an ellipse"
          onClick={() => props.onAdd("ellipse")}
        />
        <Big
          icon="image"
          label="Picture"
          title="Add a picture (you can also paste or drop one on the slide)"
          onClick={props.onPickImage}
        />
      </Group>

      <Group label="Font">
        <div className="stack">
          <div className="line">
            <select
              className="font-name"
              disabled={noText}
              value={el?.font ?? "Arial"}
              onChange={(e) => set({ font: e.target.value })}
              aria-label="Font"
            >
              {(el && !FONTS.includes(el.font)
                ? [el.font, ...FONTS]
                : FONTS
              ).map((font) => (
                <option key={font} value={font}>
                  {font}
                </option>
              ))}
            </select>
            <input
              className="font-size"
              type="number"
              min={1}
              disabled={noText}
              value={el?.fontSize ?? 24}
              aria-label="Font size"
              onChange={(e) => {
                const size = Number(e.target.value);
                if (size >= 1) set({ fontSize: size });
              }}
            />
          </div>
          <div className="line">
            <button
              className={`small${el?.bold ? " on" : ""}`}
              title="Bold (Ctrl+B)"
              aria-label="Bold"
              aria-pressed={!!el?.bold}
              disabled={noText}
              onClick={() => set({ bold: !el?.bold })}
            >
              <b>B</b>
            </button>
            <button
              className={`small${el?.italic ? " on" : ""}`}
              title="Italic (Ctrl+I)"
              aria-label="Italic"
              aria-pressed={!!el?.italic}
              disabled={noText}
              onClick={() => set({ italic: !el?.italic })}
            >
              <i>I</i>
            </button>
            <label className="text-color" title="Text color">
              <span style={{ borderColor: el?.color ?? "#111827" }}>A</span>
              <input
                type="color"
                disabled={noText}
                value={el?.color ?? "#111827"}
                onChange={(e) => set({ color: e.target.value })}
                aria-label="Text color"
              />
            </label>
          </div>
        </div>
      </Group>

      <Group label="Paragraph">
        <div className="stack">
          <div className="line">
            {ALIGNS.map(([align, icon, title]) => (
              <Small
                key={align}
                icon={icon}
                title={title}
                disabled={noText}
                on={!noText && el?.align === align}
                onClick={() => set({ align })}
              />
            ))}
          </div>
          <div className="line">
            {VALIGNS.map(([valign, icon, title]) => (
              <Small
                key={valign}
                icon={icon}
                title={title}
                disabled={noText}
                on={!noText && el?.valign === valign}
                onClick={() => set({ valign })}
              />
            ))}
          </div>
        </div>
      </Group>

      <Group label="Arrange">
        <div className="stack">
          <div className="line">
            <Small
              icon="front"
              title="Bring to front"
              disabled={!el || index === last}
              onClick={() => el && moveElement(doc, el.id, last)}
            />
            <Small
              icon="forward"
              title="Bring forward"
              disabled={!el || index === last}
              onClick={() => el && moveElement(doc, el.id, index + 1)}
            />
            <Small
              icon="centerAcross"
              title="Center across the slide"
              disabled={!el}
              onClick={() =>
                el && set({ x: Math.round((SLIDE_WIDTH - el.w) / 2) })
              }
            />
          </div>
          <div className="line">
            <Small
              icon="back"
              title="Send to back"
              disabled={!el || index === 0}
              onClick={() => el && moveElement(doc, el.id, 0)}
            />
            <Small
              icon="backward"
              title="Send backward"
              disabled={!el || index === 0}
              onClick={() => el && moveElement(doc, el.id, index - 1)}
            />
            <Small
              icon="centerDown"
              title="Center down the slide"
              disabled={!el}
              onClick={() =>
                el && set({ y: Math.round((SLIDE_HEIGHT - el.h) / 2) })
              }
            />
          </div>
        </div>
      </Group>

      <span className="ribbon-spacer" />

      <Group label="PowerPoint">
        <Big
          icon="upload"
          label="Import"
          title="Add the slides of a .pptx file after this slide"
          onClick={props.onPickPptx}
        />
        <Big
          icon="download"
          label="Export"
          title="Download the deck as a .pptx file"
          href={props.exportHref}
        />
      </Group>
    </div>
  );
}
