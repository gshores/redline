import { type ReactNode, useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import {
  type Align,
  type ElementFields,
  type ElementType,
  isLine,
  type ListStyle,
  moveElement,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
  updateElement,
  type VAlign,
} from "../shared/deck";
import { indentParagraphs } from "../shared/indent";
import { Icon, type IconName } from "./Icon";
import { NAMES } from "./Inspector";
import { LAYOUTS } from "./layouts";

const FONTS = [
  "Arial",
  "Calibri",
  "Cambria",
  "Courier New",
  "Garamond",
  "Georgia",
  "Helvetica",
  "Impact",
  "Segoe UI",
  "Tahoma",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
];

// The steps Grow and Shrink take, in px.
const SIZES = [
  8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 54, 60, 72, 88, 96, 120,
];
const SPACINGS = [1, 1.15, 1.5, 2, 2.5, 3];

// The next size up or down from `size`, or `size` at either end.
export function nextSize(size: number, bigger: boolean): number {
  return (
    (bigger
      ? SIZES.find((s) => s > size)
      : [...SIZES].reverse().find((s) => s < size)) ?? size
  );
}

const SHAPES: [ElementType, IconName][] = [
  ["rect", "rect"],
  ["ellipse", "ellipse"],
  ["triangle", "triangle"],
  ["diamond", "diamond"],
  ["hexagon", "hexagon"],
  ["blockArrow", "blockArrow"],
  ["chevron", "chevron"],
  ["star", "star"],
  ["line", "line"],
  ["arrow", "arrow"],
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
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  href?: string;
  // For a button that opens a menu: whether it's open.
  expanded?: boolean;
}) {
  const inside = (
    <>
      <Icon name={props.icon} />
      <span>
        {props.label}
        {props.expanded !== undefined && " ▾"}
      </span>
    </>
  );
  return props.href ? (
    <a className="button big" href={props.href} title={props.title}>
      {inside}
    </a>
  ) : (
    <button
      className="big"
      title={props.title}
      aria-expanded={props.expanded}
      onClick={props.onClick}
    >
      {inside}
    </button>
  );
}

function Small(props: {
  icon?: IconName;
  title: string;
  onClick: () => void;
  disabled?: boolean;
  on?: boolean;
  label?: ReactNode;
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
      {props.icon && <Icon name={props.icon} />}
      {props.label && <span>{props.label}</span>}
    </button>
  );
}

// A menu under a ribbon button. The ribbon scrolls sideways, which would clip
// a menu inside it, so the menu is placed on the page instead.
function useMenu() {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  // Closing it with focus inside, from the keyboard, puts focus back on its
  // button rather than dropping it to the top of the page with the menu.
  const button = useRef<HTMLElement | null>(null);
  const close = () => {
    const inside = document.activeElement?.closest(".ribbon-menu");
    setAt(null);
    if (inside) button.current?.focus();
  };
  useEffect(() => {
    if (!at) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [at]);
  return {
    isOpen: at !== null,
    open: (e: React.MouseEvent<HTMLElement>) => {
      e.stopPropagation();
      button.current = e.currentTarget;
      const box = e.currentTarget.getBoundingClientRect();
      setAt(at ? null : { left: box.left, top: box.bottom + 4 });
    },
    show: (children: ReactNode, className = "") =>
      at && (
        <div
          className={`menu ribbon-menu ${className}`}
          style={{ left: at.left, top: at.top }}
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
        >
          {children}
        </div>
      ),
  };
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

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
export const RIBBON_KEY = "redline-ribbon";

// Most visits are reviewing, not typing, so the ribbon can be folded away and
// stays that way in this browser until it's opened again.
export const ribbonOpen = (storage: Storage) =>
  storage.getItem(RIBBON_KEY) !== "folded";

export function saveRibbon(storage: Storage, open: boolean) {
  storage.setItem(RIBBON_KEY, open ? "open" : "folded");
}

// Ctrl+F1 folds PowerPoint's ribbon, so it folds this one too.
export const isFoldKey = (e: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}) => e.key === "F1" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;

// The bar across the top of the editor, grouped the way PowerPoint's Home
// tab is: slides, things to insert, then the look of the selected box.
export function Ribbon(props: {
  doc: Y.Doc;
  slide: Slide | null;
  slideCount: number;
  selected: SlideElement | null;
  undo: Y.UndoManager | null;
  exportHref: string;
  onAdd: (type: ElementType) => void;
  onPickImage: () => void;
  onPickPptx: () => void;
  onNewSlide: (layout: number) => void;
  onDuplicateSlide: () => void;
  onDeleteSlide: () => void;
  onPresent: (fromStart: boolean) => void;
}) {
  const { doc, slide, selected: el, undo } = props;
  const set = (changes: Partial<ElementFields>) =>
    el && updateElement(doc, el.id, changes);
  const noText = !el || el.type === "image" || isLine(el.type);
  const index = el && slide ? slide.elements.indexOf(el) : -1;
  const last = (slide?.elements.length ?? 0) - 1;
  const layouts = useMenu();
  const shapes = useMenu();
  const [open, setOpen] = useState(() => ribbonOpen(localStorage));
  const fold = (next: boolean) => {
    setOpen(next);
    saveRibbon(localStorage, next);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isFoldKey(e)) return;
      e.preventDefault();
      setOpen((was) => {
        saveRibbon(localStorage, !was);
        return !was;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggle = (key: "bold" | "italic" | "underline" | "strike") =>
    el && set({ [key]: !el[key] });
  const list = (style: ListStyle) =>
    el && set({ list: el.list === style ? "none" : style });
  const indent = (delta: 1 | -1) =>
    el &&
    set({ text: indentParagraphs(el.text, 0, el.text.length, delta).text });
  const resize = (bigger: boolean) =>
    el && set({ fontSize: nextSize(el.fontSize, bigger) });

  return (
    <div className={`ribbon-shell${open ? "" : " folded"}`}>
      <div className="ribbon-fold">
        <div
          className="ribbon"
          role="toolbar"
          aria-label="Editing"
          inert={!open}
          // A click on a button leaves focus on the box it styles, so the
          // editor's keys, which only act with focus on a box or the page,
          // still nudge it or make it italic after a click on Bold.
          onMouseDown={(e) =>
            (e.target as Element).closest("button") && e.preventDefault()
          }
        >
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
              title="Add a slide after this one, with a layout"
              expanded={layouts.isOpen}
              onClick={layouts.open}
            />
            {layouts.show(
              LAYOUTS.map((layout, i) => (
                <button key={layout.name} onClick={() => props.onNewSlide(i)}>
                  <Icon name="layout" /> {layout.name}
                </button>
              )),
            )}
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
              icon="shapes"
              label="Shapes"
              title="Add a shape, line or arrow"
              expanded={shapes.isOpen}
              onClick={shapes.open}
            />
            {shapes.show(
              SHAPES.map(([type, icon]) => (
                <button
                  key={type}
                  title={NAMES[type]}
                  aria-label={NAMES[type]}
                  onClick={() => props.onAdd(type)}
                >
                  <Icon name={icon} />
                </button>
              )),
              "shape-grid",
            )}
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
                <Small
                  title="Bigger text (Ctrl+])"
                  label={<span className="grow">A</span>}
                  disabled={noText}
                  onClick={() => resize(true)}
                />
                <Small
                  title="Smaller text (Ctrl+[)"
                  label={<span className="shrink">A</span>}
                  disabled={noText}
                  onClick={() => resize(false)}
                />
              </div>
              <div className="line">
                <Small
                  title="Bold (Ctrl+B)"
                  label={<b>B</b>}
                  on={!noText && el?.bold}
                  disabled={noText}
                  onClick={() => toggle("bold")}
                />
                <Small
                  title="Italic (Ctrl+I)"
                  label={<i>I</i>}
                  on={!noText && el?.italic}
                  disabled={noText}
                  onClick={() => toggle("italic")}
                />
                <Small
                  title="Underline (Ctrl+U)"
                  label={<u>U</u>}
                  on={!noText && el?.underline}
                  disabled={noText}
                  onClick={() => toggle("underline")}
                />
                <Small
                  title="Strikethrough"
                  label={<s>ab</s>}
                  on={!noText && el?.strike}
                  disabled={noText}
                  onClick={() => toggle("strike")}
                />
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
                <Small
                  icon="bullets"
                  title="Bullets"
                  on={!noText && el?.list === "bullet"}
                  disabled={noText}
                  onClick={() => list("bullet")}
                />
                <Small
                  icon="numbering"
                  title="Numbering"
                  on={!noText && el?.list === "number"}
                  disabled={noText}
                  onClick={() => list("number")}
                />
                <Small
                  icon="outdent"
                  title="Decrease list level (Shift+Tab while typing)"
                  disabled={noText || el?.list === "none"}
                  onClick={() => indent(-1)}
                />
                <Small
                  icon="indent"
                  title="Increase list level (Tab while typing)"
                  disabled={noText || el?.list === "none"}
                  onClick={() => indent(1)}
                />
                <label className="spacing" title="Line spacing">
                  <Icon name="spacing" />
                  <select
                    disabled={noText}
                    value={el?.lineSpacing ?? 1}
                    onChange={(e) =>
                      set({ lineSpacing: Number(e.target.value) })
                    }
                    aria-label="Line spacing"
                  >
                    {(el && !SPACINGS.includes(el.lineSpacing)
                      ? [el.lineSpacing, ...SPACINGS]
                      : SPACINGS
                    ).map((spacing) => (
                      <option key={spacing} value={spacing}>
                        {spacing.toFixed(spacing % 1 ? 2 : 1).replace(/0$/, "")}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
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
                <span className="divider" />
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
                <Small
                  icon="rotate"
                  title="Rotate right 90°"
                  disabled={!el}
                  onClick={() =>
                    el && set({ rotation: (el.rotation + 90) % 360 })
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
                <Small
                  icon="flipH"
                  title="Flip horizontally"
                  disabled={!el}
                  onClick={() => el && set({ flipH: !el.flipH })}
                />
                <Small
                  icon="flipV"
                  title="Flip vertically"
                  disabled={!el}
                  onClick={() => el && set({ flipV: !el.flipV })}
                />
              </div>
            </div>
          </Group>

          <Group label="Slide Show">
            <Big
              icon="present"
              label="Present"
              title="Present from the first slide (F5), or from this one (Shift+F5)"
              onClick={(e) => props.onPresent(!e.shiftKey)}
            />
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
      </div>
      <button
        className="ribbon-toggle"
        aria-expanded={open}
        title={
          open ? "Hide the toolbar (Ctrl+F1)" : "Show the toolbar (Ctrl+F1)"
        }
        aria-label={open ? "Hide the toolbar" : "Show the toolbar"}
        onClick={() => fold(!open)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 7.5 6 4.5 9 7.5" />
        </svg>
        <span>Toolbar</span>
      </button>
    </div>
  );
}
