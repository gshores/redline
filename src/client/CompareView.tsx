import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  currentVersion,
  decisionsBetween,
  describeChange,
  describeElement,
  DIFF_COLORS,
  diffDecks,
  diffHighlights,
  inTimeOrder,
  type SlideDiff,
  slideChanged,
  slidePosition,
  slideTitle,
  suggestionsByTarget,
} from "../shared/compare";
import { cellName, type Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import type { Version } from "../shared/versions";
import { useModal } from "./modal";

export const NOW = "now";

export function when(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function status(slide: SlideDiff): string {
  if (slide.kind === "unchanged") return slide.moved ? "moved" : "same";
  return slide.moved ? `${slide.kind}, moved` : slide.kind;
}

export function Svg({ svg, className }: { svg: string; className?: string }) {
  return (
    <div className={className} dangerouslySetInnerHTML={{ __html: svg }} />
  );
}

function Suggestions({ list }: { list: Proposal[] | undefined }) {
  return (list ?? []).map((p) => (
    <div key={p.id} className="compare-by">
      Suggested by <b style={{ color: p.agent.color }}>{p.agent.name}</b>: “
      {p.summary}” · {p.status} by {p.decidedBy}
      {p.decidedAt ? `, ${when(p.decidedAt)}` : ""}
    </div>
  ));
}

// What changed on one slide, box by box, with the suggestions behind it.
export function SlideChanges({
  slide,
  byTarget,
}: {
  slide: SlideDiff;
  byTarget: Map<string, Proposal[]>;
}) {
  return (
    <>
      <div className="compare-legend">
        {Object.entries(DIFF_COLORS).map(([kind, color]) => (
          <span key={kind}>
            <i style={{ borderColor: color }} /> {kind}
          </span>
        ))}
      </div>
      <Suggestions list={byTarget.get(slide.id)} />
      <ul className="compare-changes">
        {slide.kind === "added" && <li>This slide was added.</li>}
        {slide.kind === "removed" && <li>This slide was removed.</li>}
        {slide.kind === "unchanged" && (
          <li>
            {slide.moved
              ? "Only its place in the deck changed."
              : "Nothing changed on this slide."}
          </li>
        )}
        {slide.changes.map((c) => (
          <li key={c.key}>Slide {describeChange(c)}</li>
        ))}
        {slide.kind === "changed" &&
          slide.elements.map((el) => (
            <li key={el.id} className={el.kind}>
              <b>
                {describeElement(el.kind === "added" ? el.after : el.before)}
              </b>{" "}
              {el.kind}
              {el.kind === "changed" && (
                <ul>
                  {el.changes.map((c) => (
                    <li key={c.key}>{describeChange(c)}</li>
                  ))}
                </ul>
              )}
              <Suggestions list={byTarget.get(el.id)} />
            </li>
          ))}
      </ul>
    </>
  );
}

// Two versions of the deck, slide by slide: the same slide from each, drawn
// by the one renderer, with added, removed and changed boxes outlined.
export function CompareView({
  deckId,
  deck,
  versions,
  proposals,
  initialFrom,
  initialTo,
  onClose,
}: {
  deckId: string;
  deck: Deck;
  versions: Version[];
  proposals: Proposal[];
  initialFrom: string;
  initialTo: string;
  onClose: () => void;
}) {
  const [fromId, setFromId] = useState(initialFrom);
  const [toId, setToId] = useState(initialTo);
  const [sideBySide, setSideBySide] = useState(true);
  const [showAfter, setShowAfter] = useState(true);
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [slideId, setSlideId] = useState<string | null>(null);

  const choices = useMemo(
    () => [currentVersion(deck), ...versions],
    [deck, versions],
  );
  const pick = (id: string) => choices.find((v) => v.id === id) ?? choices[0];
  const [older, newer] = inTimeOrder(pick(fromId), pick(toId));

  const { slides, tables, decided, byTarget } = useMemo(() => {
    const diff = diffDecks(older.deck, newer.deck);
    const decided = decisionsBetween(proposals, older, newer);
    return {
      slides: diff.slides,
      tables: diff.tables,
      decided,
      byTarget: suggestionsByTarget(decided),
    };
  }, [older, newer, proposals]);

  const shown = onlyChanged ? slides.filter(slideChanged) : slides;
  const index = Math.max(
    0,
    shown.findIndex((s) => s.id === slideId),
  );
  const slide = shown[index] as SlideDiff | undefined;
  const step = (by: number) => {
    const next = shown[index + by];
    if (next) setSlideId(next.id);
  };

  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The editor's keys (nudge, delete, undo) listen on the window, and
      // shouldn't change the deck hidden behind the comparison.
      e.stopPropagation();
      if (e.target instanceof HTMLSelectElement) return;
      // Space on a button or checkbox presses it.
      const onControl = (e.target as Element).closest("button, a, input");
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") step(1);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") step(-1);
      else if (e.key === " " && !sideBySide && !onControl)
        setShowAfter(!showAfter);
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const count = (kind: SlideDiff["kind"]) =>
    slides.filter((s) => s.kind === kind).length;
  const accepted = decided.filter((p) => p.status === "accepted").length;
  const label = (v: Version) =>
    v.id === NOW ? "Current deck" : `${v.name} · ${when(v.createdAt)}`;
  const reportHref = `/api/decks/${encodeURIComponent(deckId)}/report.html?from=${encodeURIComponent(older.id)}&to=${encodeURIComponent(newer.id)}`;
  const highlights = slide ? diffHighlights(slide) : null;

  const side = (which: "before" | "after") => {
    const shownSlide = slide?.[which];
    return (
      <figure className={`compare-side ${which}`}>
        <figcaption>
          {which === "before" ? "Before" : "After"} ·{" "}
          {label(which === "before" ? older : newer)}
        </figcaption>
        {shownSlide ? (
          <Svg
            className="compare-slide"
            svg={renderSlideSvg(shownSlide, {
              highlights: highlights![which],
            })}
          />
        ) : (
          <div className="compare-slide missing">
            {which === "before" ? "Not in this version" : "Removed"}
          </div>
        )}
      </figure>
    );
  };

  return createPortal(
    <div
      ref={dialog}
      className="compare"
      role="dialog"
      aria-modal="true"
      aria-label="Compare versions"
      tabIndex={-1}
    >
      <header className="compare-bar">
        <label>
          From
          <select value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {choices.map((v) => (
              <option key={v.id} value={v.id}>
                {label(v)}
              </option>
            ))}
          </select>
        </label>
        <label>
          To
          <select value={toId} onChange={(e) => setToId(e.target.value)}>
            {choices.map((v) => (
              <option key={v.id} value={v.id}>
                {label(v)}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented">
          <button aria-pressed={sideBySide} onClick={() => setSideBySide(true)}>
            Side by side
          </button>
          <button
            aria-pressed={!sideBySide}
            onClick={() => setSideBySide(false)}
          >
            Before / after
          </button>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={onlyChanged}
            onChange={(e) => setOnlyChanged(e.target.checked)}
          />
          Only changed slides
        </label>
        <span className="spacer" />
        <a className="button" href={reportHref} download>
          Download report
        </a>
        <button onClick={onClose}>Close</button>
      </header>
      <p className="compare-summary">
        {count("changed")} changed · {count("added")} added · {count("removed")}{" "}
        removed · {slides.filter((s) => s.moved).length} moved ·{" "}
        {count("unchanged")} unchanged
        {tables.length > 0 &&
          ` · ${tables.length} source table${tables.length === 1 ? "" : "s"} changed`}{" "}
        · {accepted} suggestion{accepted === 1 ? "" : "s"} accepted,{" "}
        {decided.length - accepted} rejected
      </p>
      {tables.length > 0 && (
        <details className="compare-tables">
          <summary>Source table changes</summary>
          <ul>
            {tables.map((t) => (
              <li key={t.id}>
                <b>{t.name}</b> {t.kind}
                {t.renamedFrom && ` (was “${t.renamedFrom}”)`}
                {t.cells.map((c) => (
                  <span key={`${c.row}:${c.col}`}>
                    {" "}
                    · {cellName(c.row, c.col)}: {JSON.stringify(c.before)} →{" "}
                    {JSON.stringify(c.after)}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="compare-body">
        <nav className="compare-list" aria-label="Slides">
          {shown.map((s) => (
            <button
              key={s.id}
              className={`compare-thumb ${s.kind}${s.moved ? " moved" : ""}${s === slide ? " current" : ""}`}
              onClick={() => setSlideId(s.id)}
            >
              <Svg
                svg={renderSlideSvg((s.after ?? s.before)!)}
                className="compare-mini"
              />
              <span>
                {slidePosition(s)} · {status(s)}
              </span>
            </button>
          ))}
        </nav>
        <main className="compare-main">
          {fromId === toId ? (
            <p className="hint">Pick two different versions to compare.</p>
          ) : !slide ? (
            <p className="hint">No slide changed between these versions.</p>
          ) : (
            <>
              <div className="compare-step">
                <button disabled={index === 0} onClick={() => step(-1)}>
                  ‹ Previous
                </button>
                <span>
                  <b>{slidePosition(slide)}</b> · {status(slide)}
                  {slideTitle(slide.after ?? slide.before) &&
                    ` · ${slideTitle(slide.after ?? slide.before)}`}{" "}
                  <span className="muted">
                    ({index + 1} of {shown.length}
                    {onlyChanged ? " changed" : ""})
                  </span>
                </span>
                <button
                  disabled={index === shown.length - 1}
                  onClick={() => step(1)}
                >
                  Next ›
                </button>
              </div>
              {sideBySide ? (
                <div className="compare-stage">
                  {side("before")}
                  {side("after")}
                </div>
              ) : (
                <div className="compare-stage single">
                  <div className="segmented">
                    <button
                      aria-pressed={!showAfter}
                      onClick={() => setShowAfter(false)}
                    >
                      Before
                    </button>
                    <button
                      aria-pressed={showAfter}
                      onClick={() => setShowAfter(true)}
                    >
                      After
                    </button>
                    <span className="muted">Space flips</span>
                  </div>
                  {side(showAfter ? "after" : "before")}
                </div>
              )}
              <SlideChanges slide={slide} byTarget={byTarget} />
            </>
          )}
        </main>
      </div>
    </div>,
    document.body,
  );
}
