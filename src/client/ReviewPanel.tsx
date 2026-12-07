import { useState } from "react";
import type * as Y from "yjs";
import {
  DEFAULT_BACKGROUND,
  type Deck,
  type SlideElement,
} from "../shared/deck";
import {
  acceptProposal,
  canOverride,
  latestVersions,
  opsOf,
  type Proposal,
  type ProposalOp,
  proposalChain,
  rejectProposal,
  staleReason,
} from "../shared/proposals";
import type { AgentRequest } from "../shared/requests";
import { slideOfOp, type Touched, touchedSlides } from "../shared/preview";
import {
  filterSuggestions,
  SHOW_ALL,
  type SuggestionFilter,
  whoseCounts,
} from "./suggestionFilter";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  proposals: Proposal[];
  requests: AgentRequest[];
  me: string;
  mine: string[];
  // The slide that's open, for the "this slide" filter.
  slideId: string | null;
  filter: SuggestionFilter;
  onFilter: (filter: SuggestionFilter) => void;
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
    case "setBackground": {
      const where = touched.find((t) => t.id === op.slideId);
      const before = deck.slides.find((s) => s.id === op.slideId)?.background;
      return [
        `${slideName(where)} background: ${JSON.stringify(before ?? DEFAULT_BACKGROUND)} → ${JSON.stringify(op.color)}`,
      ];
    }
  }
}

// Reject asks for an optional reason, so the agent can send a better version.
function RejectButton({ onReject }: { onReject: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  if (!open) return <button onClick={() => setOpen(true)}>Reject</button>;
  return (
    <span className="reject-note">
      <input
        autoFocus
        value={note}
        placeholder="Why? (optional)"
        aria-label="Why reject it? Optional, the agent reads it"
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onReject(note);
          if (e.key === "Escape") setOpen(false);
        }}
      />
      <button onClick={() => onReject(note)}>Reject</button>
    </span>
  );
}

function outcome(p: Proposal): string {
  if (p.status === "superseded") return "Replaced before review";
  const how = `${p.status[0].toUpperCase()}${p.status.slice(1)} by ${p.decidedBy}`;
  return p.note ? `${how}: “${p.note}”` : how;
}

// The versions before the newest, newest first, folded away by default.
function EarlierVersions({ chain }: { chain: Proposal[] }) {
  const earlier = chain.slice(0, -1).reverse();
  if (earlier.length === 0) return null;
  return (
    <details className="earlier" onClick={(e) => e.stopPropagation()}>
      <summary>Earlier versions ({earlier.length})</summary>
      <ol>
        {earlier.map((p) => (
          <li key={p.id}>
            <span className="version-tag">v{chain.indexOf(p) + 1}</span>{" "}
            {p.summary}
            <div className="outcome">{outcome(p)}</div>
          </li>
        ))}
      </ol>
    </details>
  );
}

// What led to this version: the note on the one it replaced.
function RevisedAfter({ chain }: { chain: Proposal[] }) {
  const before = chain.at(-2);
  if (!before?.note) return null;
  return (
    <div className="revised-after">
      Revised after {before.decidedBy}: “{before.note}”
    </div>
  );
}

function VersionTag({ chain }: { chain: Proposal[] }) {
  if (chain.length < 2) return null;
  return <span className="version-tag">v{chain.length}</span>;
}

// Whose suggestions to show, and only the open slide's, with how many each
// choice shows.
function FilterRow(props: {
  counts: ReturnType<typeof whoseCounts>;
  filter: SuggestionFilter;
  onFilter: (filter: SuggestionFilter) => void;
}) {
  const { counts, filter, onFilter } = props;
  const { whose } = filter;
  const agents = [...counts.agents];
  // An agent picked earlier stays a choice after its suggestions are gone.
  if (typeof whose === "object" && !agents.some(([a]) => a === whose.agent))
    agents.push([whose.agent, 0]);
  return (
    <div className="suggestion-filter">
      <select
        aria-label="Whose suggestions"
        value={typeof whose === "object" ? `agent:${whose.agent}` : whose}
        onChange={(e) => {
          const v = e.target.value;
          onFilter({
            ...filter,
            whose:
              v === "all" || v === "mine"
                ? v
                : { agent: v.slice("agent:".length) },
          });
        }}
      >
        <option value="all">All ({counts.all})</option>
        <option value="mine">Mine ({counts.mine})</option>
        {agents.map(([name, n]) => (
          <option key={name} value={`agent:${name}`}>
            {name} ({n})
          </option>
        ))}
      </select>
      <label className="this-slide">
        <input
          type="checkbox"
          checked={filter.thisSlide}
          onChange={(e) => onFilter({ ...filter, thisSlide: e.target.checked })}
        />
        This slide
      </label>
    </div>
  );
}

export function ReviewPanel(props: Props) {
  const { doc, deck, proposals, requests, me, mine, slideId, filter } = props;
  // Each chain of revisions shows once, as its newest version, and
  // suggestions that answer the same request sit together.
  const latest = latestVersions(proposals);
  const groups = [...new Set(latest.map((p) => p.requestId))];
  const pending = latest
    .filter((p) => p.status === "pending")
    .sort((a, b) => groups.indexOf(a.requestId) - groups.indexOf(b.requestId));
  const decided = latest.filter((p) => p.status !== "pending").reverse();
  const boxes = boxesById(deck);
  const shown = filterSuggestions(deck, pending, filter, mine, slideId);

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
      {pending.length > 0 && (
        <FilterRow
          counts={whoseCounts(deck, pending, filter, mine, slideId)}
          filter={filter}
          onFilter={props.onFilter}
        />
      )}
      {shown.length < pending.length && (
        <p className="filter-note">
          {shown.length} of {pending.length} shown ·{" "}
          <button className="link" onClick={() => props.onFilter(SHOW_ALL)}>
            Show all
          </button>
        </p>
      )}
      {shown.map((p) => {
        const stale = staleReason(doc, p.op);
        const chain = proposalChain(proposals, p.id);
        const request = requests.find((r) => r.id === p.requestId);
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
              {p.agent.name} <VersionTag chain={chain} />
            </div>
            {request && (
              <div className="for-request">
                For {request.askedBy}: “{request.text}”
              </div>
            )}
            <div className="summary">{p.summary}</div>
            <RevisedAfter chain={chain} />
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
              <RejectButton
                onReject={(note) => rejectProposal(doc, p.id, me, note)}
              />
            </div>
            <EarlierVersions chain={chain} />
          </div>
        );
      })}
      {decided.length > 0 && (
        <details>
          <summary>History ({decided.length})</summary>
          {decided.map((p) => {
            const chain = proposalChain(proposals, p.id);
            return (
              <div key={p.id} className="decided">
                <span style={{ color: p.agent.color }}>{p.agent.name}</span>{" "}
                <VersionTag chain={chain} /> {p.summary}
                {p.op.kind === "changeSet" && ` (${p.op.ops.length} edits)`}
                <div className="outcome">{outcome(p)}</div>
                <EarlierVersions chain={chain} />
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}
