import { useState } from "react";
import type * as Y from "yjs";
import type { Deck } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import {
  deleteVersion,
  restoreVersion,
  saveVersion,
  type Version,
  versionDifferences,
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
  versions: Version[];
  proposals: Proposal[];
  me: string;
  // The slide being edited, from 1, if there is one.
  slideNumber: number | null;
  onSlideHistory: () => void;
}) {
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string | null>(null);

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
          versions={versions}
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
          const diff = versionDifferences(v.deck, deck);
          return (
            <div key={v.id} className={`version${v.auto ? " auto" : ""}`}>
              <div
                className="version-head"
                onClick={() => setOpenId(open ? null : v.id)}
              >
                <div className="version-name">{v.name}</div>
                <div className="version-meta">
                  {v.savedBy} · {when(v.createdAt)} · {diff.summary}
                </div>
              </div>
              {open && (
                <>
                  <div className="version-slides">
                    {v.deck.slides.map((s, i) => (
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
                      onClick={() => deleteVersion(doc, v.id)}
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
