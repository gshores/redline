import { useEffect, useMemo, useState } from "react";
import type * as Y from "yjs";
import type { Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import {
  deleteVersion,
  listVersions,
  readVersion,
  restoreVersion,
  saveVersion,
  versionDifferences,
  type VersionFields,
} from "../shared/versions";
import { Icon } from "./Icon";
import { CompareView, NOW, when } from "./CompareView";

export function VersionsPanel({
  doc,
  deckId,
  deck,
  versions,
  proposals,
  me,
  slideNumber,
  onSlideHistory,
}: {
  doc: Y.Doc;
  deckId: string;
  deck: Deck;
  versions: VersionFields[];
  proposals: Proposal[];
  me: string;
  // The slide being edited, from 1, if there is one.
  slideNumber: number | null;
  onSlideHistory: () => void;
}) {
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);
  // Unpacking every saved version at once froze a big deck for seconds, so
  // the list shows straight away and each version's summary comes in as it's
  // unpacked, one at a time, between whatever else is going on.
  const [unpacked, setUnpacked] = useState<ReadonlySet<string>>(new Set());
  const nextId = versions.find((v) => !unpacked.has(v.id))?.id;
  useEffect(() => {
    if (!nextId) return;
    const timer = setTimeout(() =>
      setUnpacked((ids) => new Set(ids).add(nextId)),
    );
    return () => clearTimeout(timer);
  }, [nextId]);
  const compared = useMemo(
    () => (comparing ? listVersions(doc) : []),
    // `versions` is new on every edit, but unpacked versions are cached, so
    // listing them again is cheap.
    [doc, comparing, versions],
  );

  const save = () => {
    saveVersion(doc, name.trim() || "Saved version", me);
    setName("");
  };

  return (
    <section className="panel versions">
      <h3>
        Versions <span className="count">{versions.length}</span>
      </h3>
      {versions.length > 0 && (
        <div className="version-tools">
          <button
            onClick={() =>
              setComparing((versions.find((v) => !v.auto) ?? versions[0]).id)
            }
          >
            Compare versions
          </button>
          {slideNumber !== null && (
            <button onClick={onSlideHistory}>
              <Icon name="history" /> History of slide {slideNumber}
            </button>
          )}
        </div>
      )}
      {comparing && (
        <CompareView
          deckId={deckId}
          deck={deck}
          versions={compared}
          proposals={proposals}
          initialFrom={comparing}
          initialTo={NOW}
          onClose={() => setComparing(null)}
        />
      )}
      <form
        className="save-version"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input
          placeholder="Name this version"
          aria-label="Version name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit">Save</button>
      </form>
      {versions.length === 0 && (
        <p className="hint">
          Save a version to come back to it later. One is also saved before each
          accepted suggestion and each restore.
        </p>
      )}
      <div className="version-list">
        {versions.map((v) => {
          const open = v.id === openId;
          const ready = open || unpacked.has(v.id);
          const version = ready ? readVersion(doc, v.id) : null;
          // Its deck won't unpack, which only a hand-made client could cause.
          if (ready && !version) return null;
          const diff = version && versionDifferences(version.deck, deck);
          return (
            <div key={v.id} className={`version${v.auto ? " auto" : ""}`}>
              <button
                className="version-head"
                aria-expanded={open}
                onClick={() => setOpenId(open ? null : v.id)}
              >
                <span className="version-name">{v.name}</span>
                <span className="version-meta">
                  {v.savedBy} · {when(v.createdAt)}
                  {diff && ` · ${diff.summary}`}
                </span>
              </button>
              {open && version && diff && (
                <>
                  <div className="version-slides">
                    {version.deck.slides.map((s, i) => (
                      <div
                        key={s.id}
                        className={`mini${diff.changed.has(s.id) ? " changed" : ""}`}
                        title={
                          diff.changed.has(s.id)
                            ? `Slide ${i + 1} differs from now`
                            : `Slide ${i + 1}`
                        }
                        dangerouslySetInnerHTML={{ __html: renderSlideSvg(s) }}
                      />
                    ))}
                  </div>
                  <div className="actions">
                    <button
                      className="accept"
                      onClick={() => {
                        restoreVersion(doc, v.id, me);
                        setOpenId(null);
                      }}
                    >
                      Restore
                    </button>
                    <button onClick={() => setComparing(v.id)}>
                      Compare with now
                    </button>
                    <button
                      className="danger"
                      onClick={() =>
                        // Undo doesn't bring a version back, and it's gone
                        // for everyone.
                        confirm(
                          `Delete "${v.name}" for everyone? This can't be undone.`,
                        ) && deleteVersion(doc, v.id)
                      }
                    >
                      Delete
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
