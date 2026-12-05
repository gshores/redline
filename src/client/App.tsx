import { useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import {
  addElement,
  addSlide,
  deleteElement,
  deleteSlide,
  duplicateElement,
  duplicateSlide,
  type ElementType,
  getElement,
  moveSlide,
  readDeck,
  updateElement,
} from "../shared/deck";
import { lintDeck } from "../shared/lint";
import { listProposals } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import { createUndoManager } from "../shared/undo";
import { listVersions } from "../shared/versions";
import { ConnectClaude } from "./ConnectClaude";
import { Inspector } from "./Inspector";
import { LintPanel } from "./LintPanel";
import { previewSlide, slideOf, targetId } from "./preview";
import { ReviewPanel } from "./ReviewPanel";
import { SlideCanvas } from "./SlideCanvas";
import { TablesPanel } from "./TablesPanel";
import { type Connection, type Person, useDeck } from "./useDeck";
import { VersionsPanel } from "./VersionsPanel";

const LINT_COLOR = "#dc2626";
// Dark enough for white names on them to be readable.
const PEOPLE_COLORS = ["#2563eb", "#047857", "#dc2626", "#7c3aed", "#0e7490"];

function loadMe(): Person {
  const saved = sessionStorage.getItem("redline-me");
  if (saved) return JSON.parse(saved) as Person;
  return {
    name: `Guest ${Math.floor(100 + Math.random() * 900)}`,
    color: PEOPLE_COLORS[Math.floor(Math.random() * PEOPLE_COLORS.length)],
  };
}

export function App() {
  const deckId = new URLSearchParams(location.search).get("deck") ?? "demo";
  const { connection, peers, revision } = useDeck(deckId);
  const [me, setMe] = useState(loadMe);

  useEffect(
    () => sessionStorage.setItem("redline-me", JSON.stringify(me)),
    [me],
  );

  return (
    <div className="app">
      <header>
        <div className="brand">
          <img src="/logo.svg" alt="" width={26} height={26} />
          <strong>Redline</strong>
        </div>
        <span className="deck-name" title="Deck">
          {deckId}
        </span>
        <div className="people">
          {peers.map((p) => (
            <span
              key={p.clientId}
              className="person"
              style={{ background: p.user?.color }}
            >
              {p.user?.name}
            </span>
          ))}
          <input
            className="me"
            style={{ borderColor: me.color }}
            value={me.name}
            onChange={(e) => setMe({ ...me, name: e.target.value })}
            title="Your name"
          />
        </div>
        <a className="button" href={`/api/decks/${deckId}/export.pptx`}>
          Export .pptx
        </a>
        <ConnectClaude me={me.name} />
      </header>
      {connection ? (
        <Editor
          connection={connection}
          revision={revision}
          peers={peers}
          me={me}
        />
      ) : (
        <p className="loading">Connecting…</p>
      )}
    </div>
  );
}

function Editor({
  connection,
  revision,
  peers,
  me,
}: {
  connection: Connection;
  revision: number;
  peers: ReturnType<typeof useDeck>["peers"];
  me: Person;
}) {
  const { doc, provider } = connection;
  // Only worked out again when the document changes, not on every pointer
  // move from someone's presence.
  const { deck, proposals, versions, issues, thumbnails } = useMemo(() => {
    const deck = readDeck(doc);
    return {
      deck,
      proposals: listProposals(doc),
      versions: listVersions(doc),
      issues: lintDeck(deck),
      thumbnails: deck.slides.map((s) => renderSlideSvg(s)),
    };
    // `revision` stands in for the document's contents.
  }, [doc, revision]);
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const slide =
    deck.slides.find((s) => s.id === slideId) ?? deck.slides[0] ?? null;
  const selected = slide?.elements.find((el) => el.id === selectedId) ?? null;
  const slideIndex = slide ? deck.slides.indexOf(slide) : -1;

  useEffect(() => {
    provider.setAwarenessField("user", me);
    provider.setAwarenessField("slideId", slide?.id);
    provider.setAwarenessField("selectedId", selected?.id ?? null);
  }, [provider, me, slide?.id, selected?.id]);

  // Made in an effect, not useMemo, so it's never one that a cleanup already
  // destroyed (React runs cleanups an extra time in development).
  const [undo, setUndo] = useState<Y.UndoManager | null>(null);
  useEffect(() => {
    const manager = createUndoManager(doc);
    setUndo(manager);
    return () => manager.destroy();
  }, [doc]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Inputs and text boxes keep their own keys, including their own undo.
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
        e.preventDefault();
        if (key === "y" || e.shiftKey) undo?.redo();
        else undo?.undo();
        return;
      }
      if (e.key === "Escape") setSelectedId(null);
      const box = selectedId ? getElement(doc, selectedId) : null;
      if (!box) return;
      if ((e.ctrlKey || e.metaKey) && key === "d") {
        e.preventDefault();
        setSelectedId(duplicateElement(doc, box.id));
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        deleteElement(doc, box.id);
        setSelectedId(null);
      }
      const step = e.shiftKey ? 10 : 1;
      const nudge: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      if (nudge[e.key]) {
        e.preventDefault();
        const [dx, dy] = nudge[e.key];
        updateElement(doc, box.id, { x: box.x + dx, y: box.y + dy });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, undo, selectedId]);

  const pending = proposals.filter((p) => p.status === "pending");
  // Once decided, a proposal's card goes away without a mouseleave, so only
  // preview it while it's still pending.
  const previewing = pending.find((p) => p.id === previewId) ?? null;
  const highlights: Record<string, string> = {};
  for (const issue of issues) highlights[issue.elementId] = LINT_COLOR;
  for (const p of pending) {
    const id = targetId(p.op);
    if (id) highlights[id] = p.agent.color;
  }
  const preview =
    previewing && slide ? previewSlide(slide, previewing.op) : null;
  const previewHighlights =
    previewing && targetId(previewing.op)
      ? { [targetId(previewing.op)!]: previewing.agent.color }
      : highlights;

  const add = (type: ElementType) => {
    if (!slide) return;
    setSelectedId(addElement(doc, slide.id, { type }));
  };

  return (
    <div className="editor">
      <aside className="slides">
        {deck.slides.map((s, i) => {
          const waiting = pending.filter((p) => slideOf(deck, p.op) === s.id);
          const flagged = issues.filter((issue) => issue.slideId === s.id);
          return (
            <div
              key={s.id}
              className={`thumb${s.id === slide?.id ? " current" : ""}`}
              onClick={() => setSlideId(s.id)}
            >
              <span className="number">{i + 1}</span>
              <div dangerouslySetInnerHTML={{ __html: thumbnails[i] }} />
              {flagged.length > 0 && (
                <span
                  className="flag"
                  title={flagged.map((x) => x.message).join("\n")}
                >
                  !
                </span>
              )}
              {waiting.length > 0 && (
                <span
                  className="badge"
                  style={{ background: waiting[0].agent.color }}
                  title="Suggestions waiting"
                >
                  {waiting.length}
                </span>
              )}
              {peers
                .filter((p) => p.slideId === s.id)
                .map((p) => (
                  <span
                    key={p.clientId}
                    className="here"
                    style={{ background: p.user?.color }}
                    title={p.user?.name}
                  />
                ))}
            </div>
          );
        })}
        <button
          className="add-slide"
          onClick={() =>
            setSlideId(
              addSlide(doc, {
                index: slide ? slideIndex + 1 : undefined,
              }),
            )
          }
        >
          + Slide
        </button>
      </aside>

      <main>
        <div className="toolbar">
          <button onClick={() => add("text")}>Text</button>
          <button onClick={() => add("rect")}>Rectangle</button>
          <button onClick={() => add("ellipse")}>Ellipse</button>
          <span className="divider" />
          <button
            onClick={() => undo?.undo()}
            disabled={!undo?.canUndo()}
            title="Undo your last change (Ctrl+Z)"
          >
            Undo
          </button>
          <button
            onClick={() => undo?.redo()}
            disabled={!undo?.canRedo()}
            title="Redo (Ctrl+Shift+Z)"
          >
            Redo
          </button>
          <span className="spacer" />
          {slide && (
            <>
              <span className="group-label">Slide</span>
              <button
                onClick={() => {
                  moveSlide(doc, slide.id, slideIndex - 1);
                  setSlideId(slide.id);
                }}
                disabled={slideIndex === 0}
                title="Move this slide up"
              >
                Move up
              </button>
              <button
                onClick={() => {
                  moveSlide(doc, slide.id, slideIndex + 1);
                  setSlideId(slide.id);
                }}
                disabled={slideIndex === deck.slides.length - 1}
                title="Move this slide down"
              >
                Move down
              </button>
              <button
                onClick={() => setSlideId(duplicateSlide(doc, slide.id))}
                title="Duplicate this slide"
              >
                Duplicate
              </button>
            </>
          )}
          {slide && deck.slides.length > 1 && (
            <button
              className="danger"
              onClick={() => {
                deleteSlide(doc, slide.id);
                setSlideId(null);
              }}
              title="Delete this slide"
            >
              Delete
            </button>
          )}
        </div>
        {slide ? (
          <SlideCanvas
            doc={doc}
            slide={slide}
            preview={preview}
            highlights={previewing ? previewHighlights : highlights}
            peers={peers}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onPointer={(point) => provider.setAwarenessField("pointer", point)}
          />
        ) : (
          <p className="hint">This deck has no slides yet.</p>
        )}
        {previewing && (
          <p className="preview-note" style={{ color: previewing.agent.color }}>
            Previewing {previewing.agent.name}'s suggestion
          </p>
        )}
      </main>

      <aside className="side">
        {selected && (
          <Inspector
            doc={doc}
            el={selected}
            tables={deck.tables}
            onSelect={setSelectedId}
          />
        )}
        <ReviewPanel
          doc={doc}
          deck={deck}
          proposals={proposals}
          me={me.name}
          onPreview={(p) => setPreviewId(p?.id ?? null)}
          onShow={(p) => {
            const id = slideOf(deck, p.op);
            if (id) setSlideId(id);
          }}
        />
        <LintPanel
          doc={doc}
          issues={issues}
          onShow={(issue) => {
            setSlideId(issue.slideId);
            setSelectedId(issue.elementId);
          }}
        />
        <TablesPanel doc={doc} tables={deck.tables} />
        <VersionsPanel doc={doc} deck={deck} versions={versions} me={me.name} />
      </aside>
    </div>
  );
}
