import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { Deck, Slide, SlideElement } from "../shared/deck";
import type { Proposal } from "../shared/proposals";
import {
  type AgentRequest,
  askAgent,
  closeRequest,
  type RequestScope,
} from "../shared/requests";
import type { Presence } from "./useDeck";

interface Props {
  doc: Y.Doc;
  deck: Deck;
  requests: AgentRequest[];
  proposals: Proposal[];
  me: string;
  // The agents this browser marked as mine, listed first.
  mine: string[];
  slide: Slide | null;
  selected: SlideElement | null;
  // Who's on this deck now, to tell whether any agent will hear an ask.
  peers: Presence[];
  onShow: (request: AgentRequest) => void;
}

type ScopeChoice = "deck" | "slide" | "box";

// Which agent the last request was for; empty for any agent.
const ASK_FOR_KEY = "redline-ask-for";

function where(deck: Deck, scope: RequestScope): string {
  if (!scope.slideId) return "Whole deck";
  const number = deck.slides.findIndex((s) => s.id === scope.slideId) + 1;
  const slide = number ? `Slide ${number}` : "A deleted slide";
  const boxes = scope.boxIds?.length ?? 0;
  return boxes ? `${slide}, ${boxes} box${boxes === 1 ? "" : "es"}` : slide;
}

// The agents in wait_for_request on this deck, the only ones that pick up
// an ask without someone telling them to.
export function listeningAgents(peers: Presence[]): string[] {
  const names = peers
    .filter((p) => p.agent && p.activity === "listening")
    .map((p) => p.user?.name ?? "An agent");
  return [...new Set(names)];
}

// Agents answering an ask right now. They stopped listening only for that,
// so an ask made meanwhile is heard once they're done.
export function answeringAgents(peers: Presence[]): string[] {
  const names = peers
    .filter((p) => p.agent && p.request && p.activity !== "listening")
    .map((p) => p.user?.name ?? "An agent");
  return [...new Set(names)];
}

// An open ask says whether anyone will hear it, so nobody waits on an agent
// that isn't listening.
export function requestStatus(
  request: AgentRequest,
  listening: string[],
  answering: string[] = [],
): { text: string; unheard: boolean } {
  if (request.status === "claimed")
    return {
      text: `${request.claimedBy?.name ?? "Claude"} is on it`,
      unheard: false,
    };
  if (request.status === "done") return { text: "Done", unheard: false };
  const forAgent = request.forAgent;
  if (forAgent) {
    if (listening.includes(forAgent))
      return {
        text: `${forAgent} is listening, picking it up`,
        unheard: false,
      };
    if (answering.includes(forAgent))
      return {
        text: `Waiting for ${forAgent}, who is on another ask`,
        unheard: false,
      };
    return {
      text: `Waiting for ${forAgent}, who isn't listening`,
      unheard: true,
    };
  }
  if (listening.length)
    return {
      text: `Waiting · ${listening.join(", ")} listening`,
      unheard: false,
    };
  if (answering.length)
    return {
      text: `Waiting · ${answering.join(", ")} on another ask`,
      unheard: false,
    };
  return { text: "Waiting · no agent is listening", unheard: true };
}

// Lets a person ask a connected agent for something. The agent picks it up
// over MCP and answers with suggestions, which show under the request.
export function RequestsPanel(props: Props) {
  const { doc, deck, requests, proposals, me, mine, slide, selected } = props;
  const listening = listeningAgents(props.peers);
  const answering = answeringAgents(props.peers);
  const [text, setText] = useState("");
  const [agents, setAgents] = useState<string[]>([]);
  const [askFor, setAskFor] = useState(
    () => localStorage.getItem(ASK_FOR_KEY) ?? "",
  );
  // A remembered agent that's gone, revoked or renamed, means any agent.
  const forAgent = agents.includes(askFor) ? askFor : "";

  // Agents get connected while the editor is open, so the list is read
  // again whenever someone goes to open the choice.
  const loadAgents = async () => {
    const res = await fetch("/api/tokens");
    if (!res.ok) return;
    const names = ((await res.json()) as { name: string }[]).map((a) => a.name);
    setAgents([...new Set(names)]);
  };
  useEffect(() => void loadAgents(), []);
  const ordered = [
    ...agents.filter((a) => mine.includes(a)),
    ...agents.filter((a) => !mine.includes(a)),
  ];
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
    askAgent(doc, text.trim(), scope, me, forAgent || undefined);
    setText("");
  };

  const active = requests.filter((r) => r.status !== "done").reverse();
  const done = requests.filter((r) => r.status === "done").reverse();

  const card = (r: AgentRequest) => {
    const answers = proposals.filter((p) => p.requestId === r.id);
    const status = requestStatus(r, listening, answering);
    return (
      <div
        key={r.id}
        className={`request ${r.status}${status.unheard ? " unheard" : ""}`}
        style={{ borderLeftColor: r.claimedBy?.color }}
        onClick={() => props.onShow(r)}
      >
        <div className="request-text">{r.text}</div>
        <div className="request-meta">
          <span className="request-status">{status.text}</span> ·{" "}
          {where(deck, r.scope)} · asked by {r.askedBy}
          {r.forAgent && r.status !== "open" && ` for ${r.forAgent}`}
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
      {listening.length > 0 ? (
        <p className="ask-listening on">
          <span className="ask-listening-dot" />
          {listening.join(", ")} {listening.length === 1 ? "is" : "are"}{" "}
          listening for asks
        </p>
      ) : answering.length > 0 ? (
        <p className="ask-listening busy">
          <span className="ask-listening-dot" />
          {answering.join(", ")} {answering.length === 1 ? "is" : "are"} on an
          ask, and will hear a new one when done
        </p>
      ) : (
        <p className="ask-listening off">
          <span className="ask-listening-dot" />
          No agent is listening, so an ask waits. Tell your Claude to “wait for
          asks in Redline”, or connect one with Connect Claude.
        </p>
      )}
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
            aria-label="Who to ask"
            value={forAgent}
            onPointerEnter={() => void loadAgents()}
            onFocus={() => void loadAgents()}
            onChange={(e) => {
              setAskFor(e.target.value);
              localStorage.setItem(ASK_FOR_KEY, e.target.value);
            }}
          >
            <option value="">Any agent</option>
            {ordered.map((name) => (
              <option key={name} value={name}>
                {mine.includes(name) ? `★ ${name}` : name}
                {listening.includes(name) ? " · listening" : ""}
              </option>
            ))}
          </select>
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
