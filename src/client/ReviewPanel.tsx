import type * as Y from "yjs";
import type { Deck, SlideElement } from "../shared/deck";
import {
  acceptProposal,
  canOverride,
  type Proposal,
  rejectProposal,
  staleReason,
} from "../shared/proposals";
import type { AgentRequest } from "../shared/requests";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  proposals: Proposal[];
  requests: AgentRequest[];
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

function describe(
  boxes: Map<string, SlideElement>,
  deck: Deck,
  p: Proposal,
): string[] {
  const op = p.op;
  switch (op.kind) {
    case "updateElement": {
      const before = boxes.get(op.elementId);
      return Object.entries(op.changes).map(([key, value]) => {
        const old = before?.[key as keyof typeof before];
        return `${key}: ${JSON.stringify(old)} → ${JSON.stringify(value)}`;
      });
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
  const { doc, deck, proposals, requests, me } = props;
  // Suggestions that answer the same request sit together.
  const groups = [...new Set(proposals.map((p) => p.requestId))];
  const pending = proposals
    .filter((p) => p.status === "pending")
    .sort((a, b) => groups.indexOf(a.requestId) - groups.indexOf(b.requestId));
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
        const request = requests.find((r) => r.id === p.requestId);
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
            {request && (
              <div className="for-request">
                For {request.askedBy}: “{request.text}”
              </div>
            )}
            <div className="summary">{p.summary}</div>
            <ul className="changes">
              {describe(boxes, deck, p).map((line) => (
                <li key={line}>{line}</li>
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
              {p.summary} — {p.status} by {p.decidedBy}
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
