import { useState } from "react";
import type * as Y from "yjs";
import type { Deck, SlideElement } from "../shared/deck";
import {
  acceptProposal,
  canOverride,
  changeGroups,
  partialResult,
  pickChanges,
  type Proposal,
  rejectProposal,
  staleReason,
} from "../shared/proposals";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  proposals: Proposal[];
  me: string;
  onPreview: (proposal: Proposal | null) => void;
  onShow: (proposal: Proposal) => void;
}

// The first box with each id, as getElement finds it, read once per render
// instead of searching the document once per suggestion.
function boxesById(deck: Deck) {
  const boxes = new Map<string, SlideElement>();
  for (const slide of deck.slides)
    for (const el of slide.elements)
      if (!boxes.has(el.id)) boxes.set(el.id, el);
  return boxes;
}

function change(before: SlideElement | undefined, key: string, value: unknown) {
  const old = before?.[key as keyof SlideElement];
  return `${key}: ${JSON.stringify(old)} → ${JSON.stringify(value)}`;
}

// Lines for proposals that are taken whole; updates list their changes with
// checkboxes instead.
function describe(
  boxes: Map<string, SlideElement>,
  deck: Deck,
  p: Proposal,
): string[] {
  const op = p.op;
  switch (op.kind) {
    case "updateElement": {
      const before = boxes.get(op.elementId);
      return Object.entries(op.changes).map(([key, value]) =>
        change(before, key, value),
      );
    }
    case "addElement": {
      const number = deck.slides.findIndex((s) => s.id === op.slideId) + 1;
      const text = op.element.text ? `: "${op.element.text}"` : "";
      return [`Add a ${op.element.type} to slide ${number || "?"}${text}`];
    }
    case "deleteElement": {
      const text = boxes.get(op.elementId)?.text;
      return [`Delete the box${text ? ` "${text}"` : ""}`];
    }
    case "addSlide":
      return [
        `Add a slide at position ${(op.index ?? deck.slides.length) + 1}`,
      ];
  }
}

export function ReviewPanel(props: Props) {
  const { doc, deck, proposals, me } = props;
  const pending = proposals.filter((p) => p.status === "pending");
  const decided = proposals.filter((p) => p.status !== "pending").reverse();
  const boxes = boxesById(deck);
  // Changes a reviewer unticked, by proposal id. Everything starts ticked.
  const [unticked, setUnticked] = useState<Record<string, string[]>>({});

  const groupsOf = (p: Proposal) =>
    p.op.kind === "updateElement" ? changeGroups(p.op.changes) : [];
  // Group names to take, or undefined to take the proposal whole.
  const takeOf = (p: Proposal, skip = unticked[p.id] ?? []) =>
    skip.length > 0
      ? groupsOf(p)
          .map((g) => g.name)
          .filter((name) => !skip.includes(name))
      : undefined;
  // The proposal with only its ticked changes, for the canvas preview.
  const ticked = (p: Proposal, skip = unticked[p.id] ?? []): Proposal => {
    const take = takeOf(p, skip);
    if (p.op.kind !== "updateElement" || !take) return p;
    const fields = groupsOf(p)
      .filter((g) => take.includes(g.name))
      .flatMap((g) => g.fields);
    return {
      ...p,
      op: { ...p.op, changes: pickChanges(p.op.changes, fields) },
    };
  };
  const toggle = (p: Proposal, name: string) => {
    const skip = unticked[p.id] ?? [];
    const next = skip.includes(name)
      ? skip.filter((n) => n !== name)
      : [...skip, name];
    setUnticked({ ...unticked, [p.id]: next });
    props.onPreview(ticked(p, next));
  };

  return (
    <section className="panel review">
      <h3>
        Suggestions <span className="count">{pending.length}</span>
      </h3>
      {pending.length === 0 && (
        <p className="hint">
          Nothing waiting. Suggestions from Claude show up here.
        </p>
      )}
      {pending.map((p) => {
        const stale = staleReason(doc, p.op);
        const groups = groupsOf(p);
        const take = takeOf(p);
        const update = p.op.kind === "updateElement" ? p.op : null;
        const before = update ? boxes.get(update.elementId) : undefined;
        const count = take ? ` ${take.length} of ${groups.length}` : "";
        return (
          <div
            key={p.id}
            className={`proposal${stale ? " stale" : ""}`}
            style={{ borderLeftColor: p.agent.color }}
            onMouseEnter={() => props.onPreview(ticked(p))}
            onMouseLeave={() => props.onPreview(null)}
            onClick={() => props.onShow(p)}
          >
            <div className="who" style={{ color: p.agent.color }}>
              {p.agent.name}
            </div>
            <div className="summary">{p.summary}</div>
            {groups.length > 1 ? (
              <ul className="changes pick">
                {groups.map((g) => (
                  <li key={g.name}>
                    <label onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={!(unticked[p.id] ?? []).includes(g.name)}
                        onChange={() => toggle(p, g.name)}
                      />
                      <span>
                        {g.fields.length > 1 && <b>{g.name} </b>}
                        {g.fields
                          .map((f) => change(before, f, update?.changes[f]))
                          .join(", ")}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="changes">
                {describe(boxes, deck, p).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            {stale && <div className="stale-note">Held: {stale}</div>}
            <div className="actions">
              {!stale && (
                <button
                  className="accept"
                  disabled={take?.length === 0}
                  onClick={() => acceptProposal(doc, p.id, me, { take })}
                >
                  Accept{count}
                </button>
              )}
              {stale && canOverride(doc, p.op) && (
                <button
                  disabled={take?.length === 0}
                  onClick={() =>
                    acceptProposal(doc, p.id, me, {
                      overrideStale: true,
                      take,
                    })
                  }
                >
                  Apply{count} anyway
                </button>
              )}
              <button onClick={() => rejectProposal(doc, p.id, me)}>
                Reject
              </button>
            </div>
          </div>
        );
      })}
      {decided.length > 0 && (
        <details>
          <summary>History ({decided.length})</summary>
          {decided.map((p) => {
            const part = partialResult(p);
            return (
              <div key={p.id} className="decided">
                <span style={{ color: p.agent.color }}>{p.agent.name}</span>{" "}
                {p.summary} — {p.status} by {p.decidedBy}
                {part && (
                  <div>
                    took {Object.keys(part.taken).join(", ")}; left{" "}
                    {Object.keys(part.left).join(", ")}
                  </div>
                )}
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}
