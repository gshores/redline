import { useState } from "react";
import type * as Y from "yjs";
import type { Deck, Slide, SlideElement } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import {
  type AgentRequest,
  askAgent,
  closeRequest,
  type RequestScope,
} from "../shared/requests";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  requests: AgentRequest[];
  proposals: Proposal[];
  me: string;
  slide: Slide | null;
  selected: SlideElement | null;
  onShow: (request: AgentRequest) => void;
}

type ScopeChoice = "deck" | "slide" | "box";

function where(deck: Deck, scope: RequestScope): string {
  if (!scope.slideId) return "Whole deck";
  const number = deck.slides.findIndex((s) => s.id === scope.slideId) + 1;
  const slide = number ? `Slide ${number}` : "A deleted slide";
  const boxes = scope.boxIds?.length ?? 0;
  return boxes ? `${slide}, ${boxes} box${boxes === 1 ? "" : "es"}` : slide;
}

function status(request: AgentRequest): string {
  if (request.status === "open") return "Waiting for Claude";
  if (request.status === "claimed")
    return `${request.claimedBy?.name ?? "Claude"} is on it`;
  return "Done";
}

// Lets a person ask a connected agent for something. The agent picks it up
// over MCP and answers with suggestions, which show under the request.
export function RequestsPanel(props: Props) {
  const { doc, deck, requests, proposals, me, slide, selected } = props;
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<ScopeChoice>("deck");
  // A box choice falls back to the slide once nothing is selected.
  const scopeChoice = choice === "box" && !selected ? "slide" : choice;

  const ask = () => {
    if (!text.trim()) return;
    const scope: RequestScope =
      scopeChoice === "deck" || !slide
        ? {}
        : scopeChoice === "box" && selected
          ? { slideId: slide.id, boxIds: [selected.id] }
          : { slideId: slide.id };
    askAgent(doc, text.trim(), scope, me);
    setText("");
  };

  const active = requests.filter((r) => r.status !== "done").reverse();
  const done = requests.filter((r) => r.status === "done").reverse();

  const card = (r: AgentRequest) => {
    const answers = proposals.filter((p) => p.requestId === r.id);
    return (
      <div
        key={r.id}
        className={`request ${r.status}`}
        style={{ borderLeftColor: r.claimedBy?.color }}
        onClick={() => props.onShow(r)}
      >
        <div className="request-text">{r.text}</div>
        <div className="request-meta">
          <span className="request-status">{status(r)}</span> ·{" "}
          {where(deck, r.scope)} · asked by {r.askedBy}
        </div>
        {answers.length > 0 && (
          <ul className="request-answers">
            {answers.map((p) => (
              <li key={p.id}>
                <span className={`answer-status ${p.status}`}>
                  {p.status === "pending" ? "waiting" : p.status}
                </span>{" "}
                {p.summary}
              </li>
            ))}
          </ul>
        )}
        {r.note && <div className="request-note">{r.note}</div>}
        {r.status !== "done" && (
          <div className="actions">
            <button
              onClick={(e) => {
                e.stopPropagation();
                closeRequest(doc, r.id, me);
              }}
            >
              Close
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="panel requests">
      <h3>
        Ask Claude <span className="count">{active.length}</span>
      </h3>
      <form
        className="ask"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <textarea
          aria-label="Ask Claude"
          placeholder="Ask Claude to… e.g. make this slide punchier"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              ask();
            }
          }}
        />
        <div className="ask-row">
          <select
            aria-label="What it's about"
            value={scopeChoice}
            onChange={(e) => setChoice(e.target.value as ScopeChoice)}
          >
            <option value="deck">Whole deck</option>
            {slide && (
              <option value="slide">
                Slide {deck.slides.indexOf(slide) + 1}
              </option>
            )}
            {selected && <option value="box">Selected box</option>}
          </select>
          <button type="submit" className="primary" disabled={!text.trim()}>
            Ask
          </button>
        </div>
      </form>
      {active.length === 0 && done.length === 0 && (
        <p className="hint">
          A connected Claude picks requests up with its wait_for_request tool
          and answers with suggestions.
        </p>
      )}
      {active.map(card)}
      {done.length > 0 && (
        <details>
          <summary>Done ({done.length})</summary>
          {done.map(card)}
        </details>
      )}
    </section>
  );
}
