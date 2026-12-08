import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { Deck, Slide, SlideElement } from "../shared/deck";
import { deckFinder, type Proposal, staleReason } from "../shared/proposals";
import {
  type AgentRequest,
  askAgent,
  closeRequest,
  reopenRequest,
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

// Which agents on this deck will hear an ask. Those in wait_for_request
// pick one up now. Those working on an ask go back to waiting when they
// finish it, so they'll get to the next one. `here` is every agent on the
// deck at all.
interface Hearing {
  listening: string[];
  busy: string[];
  here: string[];
}

export function whoHears(peers: Presence[]): Hearing {
  const agents = peers.filter((p) => p.agent);
  const names = (list: Presence[]) => [
    ...new Set(list.map((p) => p.user?.name ?? "An agent")),
  ];
  const listening = names(agents.filter((p) => p.activity === "listening"));
  return {
    listening,
    busy: names(agents.filter((p) => p.request)).filter(
      (name) => !listening.includes(name),
    ),
    here: names(agents),
  };
}

// An open ask says whether anyone will hear it, so nobody waits on an agent
// that isn't listening. A done one whose answer is held isn't done: nothing
// it asked for can be accepted as it is.
export function requestStatus(
  request: AgentRequest,
  { listening, busy, here }: Hearing,
  answerHeld = false,
): { text: string; unheard: boolean } {
  if (request.status === "done" && answerHeld)
    return {
      text: "Its answer is held: the deck changed after it was made",
      unheard: true,
    };
  if (request.status === "claimed") {
    const name = request.claimedBy?.name ?? "Claude";
    return {
      text: here.includes(name)
        ? `${name} is on it`
        : `${name} took it, but isn't active here now`,
      unheard: false,
    };
  }
  if (request.status === "done") return { text: "Done", unheard: false };
  const forAgent = request.forAgent;
  if (forAgent) {
    if (listening.includes(forAgent))
      return {
        text: `${forAgent} is listening, picking it up`,
        unheard: false,
      };
    if (busy.includes(forAgent))
      return {
        text: `Waiting for ${forAgent}, who's on another ask`,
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
  if (busy.length)
    return {
      text: `Waiting · ${busy.join(", ")} on another ask`,
      unheard: false,
    };
  return { text: "Waiting · no agent is listening", unheard: true };
}

// Every agent someone could ask, theirs first: each with a token, and each
// on the deck now, which may have connected since the tokens were read.
export function askChoices(
  tokens: string[] | null,
  peers: Presence[],
  askFor: string,
  mine: string[],
): string[] {
  const here = peers.flatMap((p) => (p.agent && p.user ? [p.user.name] : []));
  const known = [
    ...new Set([...(tokens ?? (askFor ? [askFor] : [])), ...here]),
  ];
  return [
    ...known.filter((a) => mine.includes(a)),
    ...known.filter((a) => !mine.includes(a)),
  ];
}

// Lets a person ask a connected agent for something. The agent picks it up
// over MCP and answers with suggestions, which show under the request.
export function RequestsPanel(props: Props) {
  const { doc, deck, requests, proposals, me, mine, slide, selected } = props;
  const hearing = whoHears(props.peers);
  const { listening, busy } = hearing;
  const [text, setText] = useState("");
  // Null until the list of agents has loaded.
  const [agents, setAgents] = useState<string[] | null>(null);
  const [askFor, setAskFor] = useState(
    () => localStorage.getItem(ASK_FOR_KEY) ?? "",
  );
  const ordered = askChoices(agents, props.peers, askFor, mine);
  // A remembered agent that's gone, revoked or renamed, means any agent. Until
  // the list loads it's kept, so an ask meant for one agent can't go to all.
  const forAgent = !agents || ordered.includes(askFor) ? askFor : "";
  // Looked up again whenever an agent comes or goes here.
  const liveNames = props.peers
    .filter((p) => p.agent)
    .map((p) => p.user?.name)
    .sort()
    .join("\n");

  // Agents get connected while the editor is open, so the list is read
  // again whenever one shows up here and whenever someone goes to open the
  // choice.
  const loadAgents = async () => {
    try {
      const res = await fetch("/api/tokens");
      if (!res.ok) return;
      const names = ((await res.json()) as { name: string }[]).map(
        (a) => a.name,
      );
      setAgents([...new Set(names)]);
    } catch {
      // Offline for now; the list is read again when the choice is opened.
    }
  };
  useEffect(() => void loadAgents(), [liveNames]);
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

  const find = deckFinder(doc);
  const isHeld = (p: Proposal) =>
    p.status === "pending" && staleReason(doc, p.op, undefined, find) !== null;
  const answerHeld = (r: AgentRequest) =>
    r.status === "done" &&
    proposals.some((p) => p.requestId === r.id && isHeld(p));
  const held = new Set(requests.filter(answerHeld).map((r) => r.id));
  const active = requests
    .filter((r) => r.status !== "done" || held.has(r.id))
    .reverse();
  const done = requests
    .filter((r) => r.status === "done" && !held.has(r.id))
    .reverse();

  const card = (r: AgentRequest) => {
    const answers = proposals.filter((p) => p.requestId === r.id);
    const status = requestStatus(r, hearing, held.has(r.id));
    return (
      <div
        key={r.id}
        className={`request ${r.status}${status.unheard ? " unheard" : ""}`}
        style={{ borderLeftColor: r.claimedBy?.color }}
        onClick={() => props.onShow(r)}
      >
        {r.scope.slideId ? (
          // A button so the keyboard reaches it; its click goes on to the
          // card, which shows the slide.
          <button className="row-button request-text">{r.text}</button>
        ) : (
          <div className="request-text">{r.text}</div>
        )}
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
                  {p.status !== "pending"
                    ? p.status
                    : held.has(r.id) && isHeld(p)
                      ? "held"
                      : "waiting"}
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
        {held.has(r.id) && (
          <div className="actions">
            <button
              title="Put it back for an agent to answer again"
              onClick={(e) => {
                e.stopPropagation();
                reopenRequest(doc, r.id, me);
              }}
            >
              Ask again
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
      ) : busy.length > 0 ? (
        <p className="ask-listening busy">
          <span className="ask-listening-dot" />
          {busy.join(", ")} {busy.length === 1 ? "is" : "are"} on an ask, and
          will pick up the next one after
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
