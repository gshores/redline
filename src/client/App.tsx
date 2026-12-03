import { useEffect, useState } from "react";
import {
  addElement,
  addSlide,
  deleteElement,
  deleteSlide,
  type ElementType,
  readDeck,
} from "../shared/deck";
import { lintDeck } from "../shared/lint";
import { listProposals } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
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
const PEOPLE_COLORS = ["#2563eb", "#059669", "#dc2626", "#7c3aed", "#0891b2"];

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
  const { connection, peers } = useDeck(deckId);
  const [me, setMe] = useState(loadMe);

  useEffect(
    () => sessionStorage.setItem("redline-me", JSON.stringify(me)),
    [me],
  );

  return (
    <div className="app">
      <header>
        <strong className="logo">Redline</strong>
        <span className="deck-name">{deckId}</span>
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
        <Editor connection={connection} peers={peers} me={me} />
      ) : (
        <p className="loading">Connecting…</p>
      )}
    </div>
  );
}

function Editor({
  connection,
  peers,
  me,
}: {
  connection: Connection;
  peers: ReturnType<typeof useDeck>["peers"];
  me: Person;
}) {
  const { doc, provider } = connection;
  const deck = readDeck(doc);
  const proposals = listProposals(doc);
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const slide =
    deck.slides.find((s) => s.id === slideId) ?? deck.slides[0] ?? null;
  const selected = slide?.elements.find((el) => el.id === selectedId) ?? null;

  useEffect(() => {
    provider.setAwarenessField("user", me);
    provider.setAwarenessField("slideId", slide?.id);
    provider.setAwarenessField("selectedId", selected?.id ?? null);
  }, [provider, me, slide?.id, selected?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, textarea");
      if (typing || !selectedId) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        deleteElement(doc, selectedId);
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doc, selectedId]);

  const pending = proposals.filter((p) => p.status === "pending");
  // Once decided, a proposal's card goes away without a mouseleave, so only
  // preview it while it's still pending.
  const previewing = pending.find((p) => p.id === previewId) ?? null;
  const issues = lintDeck(deck);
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
              <div dangerouslySetInnerHTML={{ __html: renderSlideSvg(s) }} />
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
          onClick={() =>
            setSlideId(
              addSlide(doc, {
                index: slide ? deck.slides.indexOf(slide) + 1 : undefined,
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
          <span className="spacer" />
          {slide && deck.slides.length > 1 && (
            <button
              className="danger"
              onClick={() => {
                deleteSlide(doc, slide.id);
                setSlideId(null);
              }}
            >
              Delete slide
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
        {selected && <Inspector doc={doc} el={selected} tables={deck.tables} />}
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
        <VersionsPanel
          doc={doc}
          deck={deck}
          versions={listVersions(doc)}
          me={me.name}
        />
      </aside>
    </div>
  );
}
