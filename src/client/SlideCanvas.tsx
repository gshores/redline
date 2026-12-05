import { useLayoutEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  type Slide,
  updateElement,
} from "../shared/deck";
import { fontStack, renderSlideSvg, TEXT_PADDING } from "../shared/render";
import type { Presence } from "./useDeck";

interface Drag {
  id: string;
  mode: "move" | "resize";
  startX: number;
  startY: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  doc: Y.Doc;
  slide: Slide;
  // Shown instead of `slide` while someone looks at a proposal.
  preview: Slide | null;
  highlights: Record<string, string>;
  peers: Presence[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onPointer: (point: { x: number; y: number } | null) => void;
}

export function SlideCanvas(props: Props) {
  const { doc, slide, preview, highlights, peers, selectedId } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);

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
    drag.current = {
      id,
      mode,
      startX: e.clientX,
      startY: e.clientY,
      x: el.x,
      y: el.y,
      w: el.w,
      h: el.h,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    props.onPointer(toSlide(e));
    const d = drag.current;
    if (!d) return;
    const dx = Math.round((e.clientX - d.startX) / scale);
    const dy = Math.round((e.clientY - d.startY) / scale);
    if (d.mode === "move")
      updateElement(doc, d.id, { x: d.x + dx, y: d.y + dy });
    else
      updateElement(doc, d.id, {
        w: Math.max(20, d.w + dx),
        h: Math.max(20, d.h + dy),
      });
  };

  const svg = renderSlideSvg(preview ?? slide, { highlights });
  const editing = slide.elements.find((el) => el.id === editingId);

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
          }}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerLeave={() => props.onPointer(null)}
          onPointerDown={() => {
            props.onSelect(null);
            setEditingId(null);
          }}
        >
          <div dangerouslySetInnerHTML={{ __html: svg }} />
          {slide.elements.map((el) => (
            <div
              key={el.id}
              className="hit"
              style={{ left: el.x, top: el.y, width: el.w, height: el.h }}
              onPointerDown={(e) => startDrag(e, el.id, "move")}
              onDoubleClick={() => el.type !== "image" && setEditingId(el.id)}
            />
          ))}
          {peers
            .filter((p) => p.slideId === slide.id)
            .map((p) => {
              const el = slide.elements.find((x) => x.id === p.selectedId);
              return (
                <div key={p.clientId}>
                  {el && (
                    <div
                      className="peer-selection"
                      style={{
                        left: el.x - 4,
                        top: el.y - 4,
                        width: el.w + 8,
                        height: el.h + 8,
                        borderColor: p.user?.color,
                      }}
                    >
                      <span style={{ background: p.user?.color }}>
                        {p.user?.name}
                      </span>
                    </div>
                  )}
                  {p.pointer && (
                    <div
                      className="peer-pointer"
                      style={{
                        left: p.pointer.x,
                        top: p.pointer.y,
                        background: p.user?.color,
                      }}
                    >
                      {p.user?.name}
                    </div>
                  )}
                </div>
              );
            })}
          {slide.elements
            .filter((el) => el.id === selectedId)
            .map((el) => (
              <div
                key={el.id}
                className="selection"
                style={{ left: el.x, top: el.y, width: el.w, height: el.h }}
              >
                <div
                  className="resize"
                  title="Drag to resize"
                  onPointerDown={(e) => startDrag(e, el.id, "resize")}
                />
              </div>
            ))}
          {editing && (
            <textarea
              className="text-editor"
              autoFocus
              value={editing.text}
              style={{
                left: editing.x,
                top: editing.y,
                width: editing.w,
                height: editing.h,
                fontSize: editing.fontSize,
                fontFamily: fontStack(editing.font),
                fontWeight: editing.bold ? "bold" : "normal",
                fontStyle: editing.italic ? "italic" : "normal",
                padding: TEXT_PADDING,
                textAlign: editing.align,
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onChange={(e) =>
                updateElement(doc, editing.id, { text: e.target.value })
              }
              onBlur={() => setEditingId(null)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditingId(null);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
