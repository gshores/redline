import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import {
  isLine,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  type SlideElement,
  updateElement,
} from "../shared/deck";
import { indentParagraphs } from "../shared/indent";
import { AGENT_IDLE_MS } from "../shared/presence";
import {
  fontStack,
  LINE_HEIGHT,
  LIST_INDENT,
  lineEnds,
  renderSlideSvg,
  TEXT_PADDING,
} from "../shared/render";
import { NAMES } from "./Inspector";
import { inkOn, peerKey } from "./LiveActivity";
import { onOthersPresence, type Presence, presenceLabel } from "./useDeck";

interface Drag {
  id: string;
  mode: "move" | "resize" | "rotate" | "start" | "end";
  startX: number;
  startY: number;
  el: SlideElement;
}

interface Props {
  doc: Y.Doc;
  slide: Slide;
  // Shown instead of `slide` while someone looks at a proposal.
  preview: Slide | null;
  highlights: Record<string, string>;
  peers: Presence[];
  // Where others' pointers are now: the editor doesn't redraw as they move.
  awareness: Awareness | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onPointer: (point: { x: number; y: number } | null) => void;
  // Drawn over the slide, like a transition playing.
  overlay?: ReactNode;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

// Turns a point around another, clockwise, as the SVG's rotate() does.
function turn(
  [x, y]: number[],
  [cx, cy]: number[],
  degrees: number,
): [number, number] {
  const [cos, sin] = [Math.cos(radians(degrees)), Math.sin(radians(degrees))];
  return [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ];
}

const center = (el: SlideElement) => [el.x + el.w / 2, el.y + el.h / 2];

const hasText = (el: SlideElement) => el.type !== "image" && !isLine(el.type);

// What a screen reader calls a box: its kind and the start of its text.
export function boxLabel(el: SlideElement): string {
  const line = el.text.split("\n")[0].slice(0, 60);
  return line ? `${NAMES[el.type]}: ${line}` : NAMES[el.type];
}

// A line's two ends where they show on the slide, rotation included.
function ends(el: SlideElement) {
  const { x1, y1, x2, y2 } = lineEnds(el);
  return [
    turn([x1, y1], center(el), el.rotation),
    turn([x2, y2], center(el), el.rotation),
  ];
}

// The box, direction and flips for a line between two points.
function lineBetween([x1, y1]: number[], [x2, y2]: number[]) {
  return {
    x: Math.round(Math.min(x1, x2)),
    y: Math.round(Math.min(y1, y2)),
    w: Math.round(Math.abs(x2 - x1)),
    h: Math.round(Math.abs(y2 - y1)),
    flipH: x2 < x1,
    flipV: y2 < y1,
    rotation: 0,
  };
}

// Where a box sits on the page: placed, sized and turned like the SVG.
function placed(el: SlideElement): React.CSSProperties {
  if (isLine(el.type)) {
    // A thin strip along the line, so it's easy to grab and doesn't cover
    // what's around it.
    const [[x1, y1], [x2, y2]] = ends(el);
    const length = Math.hypot(x2 - x1, y2 - y1);
    return {
      left: (x1 + x2) / 2 - length / 2,
      top: (y1 + y2) / 2 - 7,
      width: length,
      height: 14,
      transform: `rotate(${(Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI}deg)`,
    };
  }
  return {
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
  };
}

export function SlideCanvas(props: Props) {
  const { doc, slide, preview, highlights, peers, selectedId } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const hits = useRef(new Map<string, HTMLDivElement>());
  const [, onPresence] = useReducer((n: number) => n + 1, 0);
  const { awareness } = props;
  useEffect(
    () => (awareness ? onOthersPresence(awareness, onPresence) : undefined),
    [awareness],
  );

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // The whole slide fits in the space, like PowerPoint's "fit to window".
    const observer = new ResizeObserver(() =>
      setScale(
        Math.max(
          0.1,
          Math.min(
            2,
            wrap.clientWidth / SLIDE_WIDTH,
            wrap.clientHeight / SLIDE_HEIGHT,
          ),
        ),
      ),
    );
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  const toSlide = (e: React.PointerEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - rect.left) / scale),
      y: Math.round((e.clientY - rect.top) / scale),
    };
  };

  const startDrag = (e: React.PointerEvent, id: string, mode: Drag["mode"]) => {
    const el = slide.elements.find((x) => x.id === id);
    if (!el || editingId === id) return;
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    props.onSelect(id);
    drag.current = { id, mode, startX: e.clientX, startY: e.clientY, el };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const point = toSlide(e);
    props.onPointer(point);
    const d = drag.current;
    if (!d) return;
    const { el } = d;
    const dx = (e.clientX - d.startX) / scale;
    const dy = (e.clientY - d.startY) / scale;
    if (d.mode === "move") {
      updateElement(doc, d.id, {
        x: Math.round(el.x + dx),
        y: Math.round(el.y + dy),
      });
    } else if (d.mode === "start" || d.mode === "end") {
      const [start, end] = ends(el);
      const moved = [point.x, point.y];
      updateElement(
        doc,
        d.id,
        d.mode === "end" ? lineBetween(start, moved) : lineBetween(moved, end),
      );
    } else if (d.mode === "rotate") {
      const [cx, cy] = center(el);
      let angle = (Math.atan2(point.y - cy, point.x - cx) * 180) / Math.PI + 90;
      if (e.shiftKey) angle = Math.round(angle / 15) * 15;
      updateElement(doc, d.id, {
        rotation: Math.round(((angle % 360) + 360) % 360),
      });
    } else {
      // Resizing a turned box: measure the drag along its own sides, and keep
      // its top left corner where it is on the slide.
      const [cos, sin] = [
        Math.cos(radians(el.rotation)),
        Math.sin(radians(el.rotation)),
      ];
      const w = Math.max(20, Math.round(el.w + dx * cos + dy * sin));
      const h = Math.max(20, Math.round(el.h - dx * sin + dy * cos));
      const corner = turn([el.x, el.y], center(el), el.rotation);
      const [cx, cy] = turn(
        [corner[0] + w / 2, corner[1] + h / 2],
        corner,
        el.rotation,
      );
      updateElement(doc, d.id, {
        x: Math.round(cx - w / 2),
        y: Math.round(cy - h / 2),
        w,
        h,
      });
    }
  };

  // Others' pointers re-render the canvas many times a second, and drawing
  // the slide again each time is most of that cost.
  const svg = useMemo(
    () => renderSlideSvg(preview ?? slide, { highlights }),
    [preview, slide, highlights],
  );
  const editing = slide.elements.find((el) => el.id === editingId);
  const selected = slide.elements.find((el) => el.id === selectedId);
  const isEmpty = (el: SlideElement) =>
    el.type === "text" && !el.text && !preview;
  // Tags on the same box, or across the whole slide, stack instead of
  // covering each other, so several agents on one slide stay readable.
  const tagsAt = new Map<string, number>();
  const nextTag = (at: string) => {
    const n = tagsAt.get(at) ?? 0;
    tagsAt.set(at, n + 1);
    return n;
  };

  return (
    <div className="stage" ref={wrapRef}>
      <div
        className="slide-frame"
        style={{ width: SLIDE_WIDTH * scale, height: SLIDE_HEIGHT * scale }}
      >
        <div
          className="slide"
          style={{
            width: SLIDE_WIDTH,
            height: SLIDE_HEIGHT,
            transform: `scale(${scale})`,
            // Who's where stays readable however small the slide is drawn.
            ["--px" as string]: 1 / scale,
          }}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          // A touch the browser takes over as a scroll ends the drag too, or
          // the box would follow the pointer the next time it moved.
          onPointerCancel={() => (drag.current = null)}
          onLostPointerCapture={() => (drag.current = null)}
          onPointerLeave={() => props.onPointer(null)}
          onPointerDown={() => {
            drag.current = null;
            props.onSelect(null);
            setEditingId(null);
          }}
        >
          <div dangerouslySetInnerHTML={{ __html: svg }} />
          {slide.elements.map((el) => (
            <div
              key={el.id}
              ref={(node) => {
                if (node) hits.current.set(el.id, node);
                else hits.current.delete(el.id);
              }}
              className={`hit${isEmpty(el) ? " empty" : ""}`}
              style={placed(el)}
              // Tab goes through the boxes and selects each, so the ribbon,
              // the Format tab and the editor's keys work without a mouse.
              tabIndex={0}
              role="button"
              aria-label={boxLabel(el)}
              aria-pressed={el.id === selectedId}
              onFocus={() => props.onSelect(el.id)}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === "F2") && hasText(el)) {
                  // Or the Enter would land in the text as a new line.
                  e.preventDefault();
                  setEditingId(el.id);
                }
              }}
              onPointerDown={(e) => startDrag(e, el.id, "move")}
              onDoubleClick={() => hasText(el) && setEditingId(el.id)}
            >
              {isEmpty(el) && (
                <span style={{ fontSize: Math.min(el.fontSize, 28) }}>
                  Double-click to add text
                </span>
              )}
            </div>
          ))}
          {peers
            .filter((p) => p.slideId === slide.id)
            .map((p) => {
              const ids = p.agent ? (p.elementIds ?? []) : [p.selectedId];
              const boxes = slide.elements.filter((x) => ids.includes(x.id));
              const color = p.user?.color;
              const label = presenceLabel(p);
              const pointer = (
                awareness?.getStates().get(p.clientId) as Presence | undefined
              )?.pointer;
              const whole = p.agent && boxes.length === 0 ? nextTag("") : -1;
              // A new key each time an agent acts restarts its fade and
              // plays its pulse.
              return (
                <div
                  key={peerKey(p)}
                  className={p.agent ? `agent-look ${p.activity}` : undefined}
                  style={
                    p.agent
                      ? { animationDuration: `${AGENT_IDLE_MS}ms` }
                      : undefined
                  }
                >
                  {boxes.map((el) => (
                    <div
                      key={el.id}
                      className="peer-selection"
                      style={{ ...placed(el), borderColor: color, color }}
                    >
                      <span
                        style={{
                          background: color,
                          color: inkOn(color),
                          top: `calc(${-20 - 20 * nextTag(el.id)}px * var(--px))`,
                        }}
                      >
                        {label}
                      </span>
                    </div>
                  ))}
                  {whole >= 0 && (
                    <div
                      className="peer-selection whole-slide"
                      style={{ borderColor: color, color, inset: whole * 5 }}
                    >
                      <span
                        style={{
                          background: color,
                          color: inkOn(color),
                          bottom: `calc(${6 + 22 * whole}px * var(--px))`,
                        }}
                      >
                        {label}
                      </span>
                    </div>
                  )}
                  {pointer && (
                    <div
                      className="peer-pointer"
                      style={{
                        left: pointer.x,
                        top: pointer.y,
                        background: p.user?.color,
                      }}
                    >
                      {p.user?.name}
                    </div>
                  )}
                </div>
              );
            })}
          {selected && isLine(selected.type) && (
            <>
              <div className="selection line" style={placed(selected)} />
              {ends(selected).map(([x, y], i) => (
                <div
                  key={i}
                  className="handle"
                  title="Drag to move this end"
                  style={{ left: x, top: y }}
                  onPointerDown={(e) =>
                    startDrag(e, selected.id, i === 0 ? "start" : "end")
                  }
                />
              ))}
            </>
          )}
          {selected && !isLine(selected.type) && (
            <div className="selection" style={placed(selected)}>
              <div
                className="rotate-handle"
                title="Drag to rotate (Shift snaps to 15°)"
                onPointerDown={(e) => startDrag(e, selected.id, "rotate")}
              />
              <div
                className="resize"
                title="Drag to resize"
                onPointerDown={(e) => startDrag(e, selected.id, "resize")}
              />
            </div>
          )}
          {editing && (
            <TextEditor
              el={editing}
              onChange={(text) => updateElement(doc, editing.id, { text })}
              onDone={(escaped) => {
                setEditingId(null);
                if (escaped) hits.current.get(editing.id)?.focus();
              }}
            />
          )}
        </div>
        {props.overlay}
      </div>
    </div>
  );
}

// Typing into a box. In a list, tabs are levels: Tab and Shift+Tab move the
// paragraphs under the cursor in and out, and each tab is as wide as a level.
function TextEditor({
  el,
  onChange,
  onDone,
}: {
  el: SlideElement;
  onChange: (text: string) => void;
  // Escaped, rather than clicked away from, which leaves focus where it went.
  onDone: (escaped: boolean) => void;
}) {
  const step = el.list === "none" ? 0 : el.fontSize * LIST_INDENT;
  return (
    <textarea
      className="text-editor"
      aria-label="Text of the box"
      autoFocus
      value={el.text}
      style={{
        ...placed(el),
        fontSize: el.fontSize,
        fontFamily: fontStack(el.font),
        fontWeight: el.bold ? "bold" : "normal",
        fontStyle: el.italic ? "italic" : "normal",
        textDecoration:
          [el.underline && "underline", el.strike && "line-through"]
            .filter(Boolean)
            .join(" ") || undefined,
        lineHeight: LINE_HEIGHT * el.lineSpacing,
        padding: TEXT_PADDING,
        paddingLeft: TEXT_PADDING + (el.align === "left" ? step : 0),
        tabSize: step ? `${step}px` : undefined,
        textAlign: el.align,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onDone(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone(true);
        if (e.key === "Tab" && el.list !== "none") {
          e.preventDefault();
          const box = e.currentTarget;
          const next = indentParagraphs(
            box.value,
            box.selectionStart,
            box.selectionEnd,
            e.shiftKey ? -1 : 1,
          );
          onChange(next.text);
          // Put the cursor back once React has the new text in the box.
          requestAnimationFrame(() =>
            box.setSelectionRange(next.start, next.end),
          );
        }
      }}
    />
  );
}
