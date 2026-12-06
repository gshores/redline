import type * as Y from "yjs";
import type { Deck, SlideElement } from "../shared/deck";
import {
  acceptProposal,
  canOverride,
  opsOf,
  type Proposal,
  type ProposalOp,
  rejectProposal,
  staleReason,
} from "../shared/proposals";
import { slideOfOp, type Touched, touchedSlides } from "./preview";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  proposals: Proposal[];
  me: string;
  // The proposal being previewed and which of its slides the canvas shows.
  shown: { proposalId: string; slideId: string } | null;
  onPreview: (proposal: Proposal | null) => void;
  onShow: (proposal: Proposal, slideId?: string) => void;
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

const slideName = (t: Touched | undefined) =>
  t ? `${t.isNew ? "new " : ""}slide ${t.number}` : "slide ?";

function describe(
  boxes: Map<string, SlideElement>,
  deck: Deck,
  p: Proposal,
  touched: Touched[],
): string[] {
  const ops = opsOf(p.op);
  if (ops.length === 1) return describeOp(boxes, ops[0], touched, 0, deck);
  // A change set: one line per edit, numbered as stale notes number them.
  return ops.map((op, i) => {
    const where = touched.find((t) => t.id === slideOfOp(deck, op, i));
    const lines = describeOp(boxes, op, touched, i, deck).join(", ");
    return op.kind === "updateElement" || op.kind === "deleteElement"
      ? `${i + 1}. ${slideName(where)}: ${lines}`
      : `${i + 1}. ${lines}`;
  });
}

function describeOp(
  boxes: Map<string, SlideElement>,
  op: ProposalOp,
  touched: Touched[],
  i: number,
  deck: Deck,
): string[] {
  switch (op.kind) {
    case "updateElement": {
      const before = boxes.get(op.elementId);
      return Object.entries(op.changes).map(([key, value]) => {
        const old = before?.[key as keyof typeof before];
        return `${key}: ${JSON.stringify(old)} → ${JSON.stringify(value)}`;
      });
    }
    case "addElement": {
      const where = touched.find((t) => t.id === op.slideId);
      const text = op.element.text ? `: "${op.element.text}"` : "";
      return [`Add a ${op.element.type} to ${slideName(where)}${text}`];
    }
    case "deleteElement": {
      const text = boxes.get(op.elementId)?.text;
      return [`Delete the box${text ? ` "${text}"` : ""}`];
    }
    case "addSlide": {
      const where = touched.find((t) => t.id === slideOfOp(deck, op, i));
      return [`Add a slide at position ${where?.number ?? "?"}`];
    }
  }
}

export function ReviewPanel(props: Props) {
  const { doc, deck, proposals, me } = props;
  const pending = proposals.filter((p) => p.status === "pending");
  const decided = proposals.filter((p) => p.status !== "pending").reverse();
  const boxes = boxesById(deck);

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
        const touched = touchedSlides(deck, p.op);
        const isSet = p.op.kind === "changeSet";
        return (
          <div
            key={p.id}
            className={`proposal${stale ? " stale" : ""}`}
            style={{ borderLeftColor: p.agent.color }}
            onMouseEnter={() => props.onPreview(p)}
            onMouseLeave={() => props.onPreview(null)}
            onClick={() => props.onShow(p)}
          >
            <div className="who" style={{ color: p.agent.color }}>
              {p.agent.name}
            </div>
            <div className="summary">{p.summary}</div>
            {isSet && (
              <div className="set-slides">
                {opsOf(p.op).length} edits on
                {touched.map((t) => (
                  <button
                    key={t.id}
                    className={
                      p.id === props.shown?.proposalId &&
                      t.id === props.shown.slideId
                        ? "set-slide shown"
                        : "set-slide"
                    }
                    title={`Preview ${slideName(t)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onShow(p, t.id);
                    }}
                  >
                    {t.isNew ? `New ${t.number}` : t.number}
                  </button>
                ))}
              </div>
            )}
            <ul className={isSet ? "changes numbered" : "changes"}>
              {describe(boxes, deck, p, touched).map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            {stale && <div className="stale-note">Held: {stale}</div>}
            <div className="actions">
              {!stale && (
                <button
                  className="accept"
                  onClick={() => acceptProposal(doc, p.id, me)}
                >
                  Accept
                </button>
              )}
              {stale && canOverride(doc, p.op) && (
                <button
                  onClick={() =>
                    acceptProposal(doc, p.id, me, { overrideStale: true })
                  }
                >
                  Apply anyway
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
          {decided.map((p) => (
            <div key={p.id} className="decided">
              <span style={{ color: p.agent.color }}>{p.agent.name}</span>{" "}
              {p.summary}
              {p.op.kind === "changeSet" &&
                ` (${p.op.ops.length} edits)`} — {p.status} by {p.decidedBy}
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
