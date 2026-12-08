import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type * as Y from "yjs";
import {
  decisionsBetween,
  diffHighlights,
  diffSlide,
  type SlideHistoryEntry,
  slideHistory,
  slideTitle,
  suggestionsByTarget,
} from "../shared/compare";
import type { Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import { restoreSlide, type Version } from "../shared/versions";
import { NOW, SlideChanges, Svg, when } from "./CompareView";
import { useModal } from "./modal";

const KIND_TEXT: Record<SlideHistoryEntry["kind"], string> = {
  first: "Oldest version with this slide",
  added: "Slide added",
  changed: "Changed",
  same: "No change since the version below",
};

function name(entry: SlideHistoryEntry): string {
  return entry.version.id === NOW ? "Now" : entry.version.name;
}

// One slide through the saved versions: only the versions where it looks
// different, newest first. Tick one to compare it with now, or two to compare
// them, side by side, and restore just this slide from any version.
export function SlideHistory({
  doc,
  deck,
  versions,
  proposals,
  slideId,
  me,
  onClose,
}: {
  doc: Y.Doc;
  deck: Deck;
  versions: Version[];
  proposals: Proposal[];
  slideId: string;
  me: string;
  onClose: () => void;
}) {
  const entries = useMemo(
    () => slideHistory(slideId, deck, versions, proposals),
    [slideId, deck, versions, proposals],
  );
  // The newest version where the slide looked different, compared with now.
  const [picked, setPicked] = useState<string[]>(() =>
    entries.length > 1 ? [entries[1].version.id] : [],
  );

  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The editor's keys listen on the window, and shouldn't change the
      // deck hidden behind the history.
      e.stopPropagation();
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Ticking a third drops the one ticked first.
  const toggle = (id: string) =>
    setPicked(
      picked.includes(id)
        ? picked.filter((p) => p !== id)
        : [...picked, id].slice(-2),
    );

  // Newest first, like the list, so the newer one is at the lower index.
  const chosen = entries.filter((e) => picked.includes(e.version.id));
  if (chosen.length === 1 && chosen[0].version.id !== NOW)
    chosen.unshift(entries[0]);
  const [newer, older] = chosen.length === 2 ? chosen : [undefined, undefined];

  const compared = useMemo(() => {
    if (!newer || !older) return null;
    const slide = diffSlide(older.slide, newer.slide);
    return {
      slide,
      highlights: diffHighlights(slide),
      byTarget: suggestionsByTarget(
        decisionsBetween(proposals, older.version, newer.version),
      ),
    };
  }, [newer, older, proposals]);

  const current = entries[0]?.version.id === NOW ? entries[0] : null;
  const number = current ? current.index + 1 : null;
  const title = slideTitle(entries[0]?.slide ?? null);

  const side = (entry: SlideHistoryEntry, which: "before" | "after") => (
    <figure className={`compare-side ${which}`}>
      <figcaption>
        {name(entry)}
        {entry.version.id !== NOW &&
          ` · ${entry.version.savedBy} · ${when(entry.version.createdAt)}`}
      </figcaption>
      <Svg
        className="compare-slide"
        svg={renderSlideSvg(entry.slide, {
          highlights: compared!.highlights[which],
        })}
      />
      {entry.version.id !== NOW && (
        <button
          className="restore-slide"
          title={`Put this slide back the way it was in “${entry.version.name}”. The rest of the deck stays as it is.`}
          onClick={() => restoreSlide(doc, entry.version.id, slideId, me)}
        >
          Restore this slide
        </button>
      )}
    </figure>
  );

  return createPortal(
    <div
      ref={dialog}
      className="compare slide-history"
      role="dialog"
      aria-modal="true"
      aria-label="Slide history"
      tabIndex={-1}
    >
      <header className="compare-bar">
        <b>
          History of {number ? `slide ${number}` : "this slide"}
          {title && ` · ${title}`}
        </b>
        <span className="muted">
          Tick one version to compare with now, or two to compare them.
        </span>
        <span className="spacer" />
        <button onClick={onClose}>Close</button>
      </header>
      <div className="compare-body">
        <nav className="compare-list history-list" aria-label="Versions">
          {entries.map((entry) => {
            const id = entry.version.id;
            return (
              <label
                key={id}
                className={`history-entry ${entry.kind}${picked.includes(id) ? " current" : ""}`}
              >
                <span className="history-name">
                  <input
                    type="checkbox"
                    checked={picked.includes(id)}
                    onChange={() => toggle(id)}
                  />
                  <b>{name(entry)}</b>
                </span>
                <Svg
                  svg={renderSlideSvg(entry.slide)}
                  className="compare-mini"
                />
                {id !== NOW && (
                  <span className="muted">
                    {entry.version.savedBy} · {when(entry.version.createdAt)}
                  </span>
                )}
                <span className="muted">{KIND_TEXT[entry.kind]}</span>
                {entry.suggestions.map((p) => (
                  <span key={p.id} className="compare-by">
                    <b style={{ color: p.agent.color }}>{p.agent.name}</b>: “
                    {p.summary}”, accepted by {p.decidedBy}
                  </span>
                ))}
              </label>
            );
          })}
        </nav>
        <main className="compare-main">
          {entries.length < 2 ? (
            <p className="hint">
              No saved version shows this slide looking any different.
            </p>
          ) : !compared || !newer || !older ? (
            <p className="hint">
              Tick a version to compare this slide with now, or two versions to
              compare them.
            </p>
          ) : (
            <>
              <div className="compare-stage">
                {side(older, "before")}
                {side(newer, "after")}
              </div>
              <SlideChanges
                slide={compared.slide}
                byTarget={compared.byTarget}
              />
            </>
          )}
        </main>
      </div>
    </div>,
    document.body,
  );
}
