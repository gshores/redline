import { useState } from "react";
import type * as Y from "yjs";
import type { Deck } from "../shared/deck";
import { renderSlideSvg } from "../shared/render";
import {
  deleteVersion,
  restoreVersion,
  saveVersion,
  type Version,
} from "../shared/versions";

function when(time: number): string {
  return new Date(time).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// What a restore would change, so people can tell versions apart at a glance.
function differences(version: Deck, now: Deck) {
  const current = new Map(now.slides.map((s) => [s.id, JSON.stringify(s)]));
  const changed = new Set(
    version.slides
      .filter((s) => current.get(s.id) !== JSON.stringify(s))
      .map((s) => s.id),
  );
  const slideCountDiffers = version.slides.length !== now.slides.length;
  const tablesDiffer =
    JSON.stringify(version.tables) !== JSON.stringify(now.tables);
  const parts: string[] = [];
  if (changed.size > 0)
    parts.push(
      changed.size === 1 ? "1 slide differs" : `${changed.size} slides differ`,
    );
  if (slideCountDiffers)
    parts.push(`${version.slides.length} slides vs ${now.slides.length} now`);
  if (tablesDiffer) parts.push("source tables differ");
  return {
    changed,
    summary: parts.length ? parts.join(", ") : "Same as now",
  };
}

export function VersionsPanel({
  doc,
  deck,
  versions,
  me,
}: {
  doc: Y.Doc;
  deck: Deck;
  versions: Version[];
  me: string;
}) {
  const [name, setName] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);

  const save = () => {
    saveVersion(doc, name.trim() || "Saved version", me);
    setName("");
  };

  return (
    <section className="panel versions">
      <h3>
        Versions <span className="count">{versions.length}</span>
      </h3>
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
          const diff = differences(v.deck, deck);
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
