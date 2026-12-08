import type { Agent } from "./proposals";

// Long enough to bridge the pause while an agent thinks between two tool
// calls, short enough that its outline is gone soon after it stops. It must
// stay under Yjs awareness's own 30 s timeout, which would drop it sooner.
export const AGENT_IDLE_MS = 20_000;

// An agent in wait_for_request or wait_for_decision is shown again this
// often, and fades this soon after its wait ends, so people don't see it
// waiting once it stopped.
export const LISTEN_REFRESH_MS = 4_000;
export const AGENT_LISTEN_MS = 10_000;

// An agent told the note a person rejected its suggestion with shows as
// revising it until it sends the revision, starts waiting again, or does
// nothing for this long: it can think over a note for a minute or more
// without a call.
export const REVISE_MS = 150_000;

// The request from the editor an agent is working on.
export interface OnRequest {
  id: string;
  askedBy: string;
  text: string;
}

// One of an agent's suggestions, enough to recognize it by.
export interface AboutProposal {
  id: string;
  summary: string;
}

// Where an agent is looking. No slide means the whole deck. "listening" is
// waiting for an ask, and "waiting" is waiting for people to decide on
// `waitingOn` of its suggestions, named in `about` when it's one.
// "revising" is working from the notes people rejected those in `about`
// with.
export interface AgentLook {
  activity:
    "reading" | "checking" | "proposing" | "listening" | "waiting" | "revising";
  slideId?: string;
  elementIds?: string[];
  request?: OnRequest;
  waitingOn?: number;
  about?: AboutProposal[];
}

// Both waits can last minutes, so they're told apart from work.
export function isWaiting(look: Pick<AgentLook, "activity">): boolean {
  return look.activity === "listening" || look.activity === "waiting";
}

// How long an agent stays shown after it last did something.
export function fadeMs(look: Pick<AgentLook, "activity">): number {
  if (look.activity === "revising") return REVISE_MS;
  return isWaiting(look) ? AGENT_LISTEN_MS : AGENT_IDLE_MS;
}

// What the server puts in a deck's awareness for an agent, beside the
// editors' own states, so editors see it like another collaborator.
export interface AgentPresence extends AgentLook {
  user: Agent;
  agent: true;
  // When the agent last did something, so editors can restart its fade.
  at: number;
}

// What GET /api/tokens says about each agent with a token.
export interface AgentInfo extends Agent {
  id: string;
  createdAt: number;
  lastUsedAt: number | null;
  // Where it last looked and what it was doing, since the server started.
  deckId: string | null;
  look: AgentLook | null;
}

// "proposing on slide 5 · on Gabe's ask", for people to read. Leave out the
// slide number where the slide is plain to see, as on the canvas.
export function agentDoing(look: AgentLook, slideNumber = 0): string {
  const on =
    look.activity === "proposing" || look.activity === "revising" ? " on" : "";
  const where = slideNumber ? `${on} slide ${slideNumber}` : "";
  const n = look.waitingOn ?? 0;
  const about = look.about ?? [];
  const doing =
    look.activity === "listening"
      ? "listening for asks"
      : look.activity === "waiting"
        ? `waiting for your decision on ${
            n === 1 && about.length === 1
              ? quoted(about[0].summary)
              : `${n} suggestion${n === 1 ? "" : "s"}`
          }`
        : look.activity === "revising"
          ? about.length === 1
            ? `got your note · revising ${quoted(about[0].summary)}${where}`
            : `got ${about.length} notes · revising${where}`
          : look.activity + where;
  return look.request ? `${doing} · on ${look.request.askedBy}'s ask` : doing;
}

// A summary in quotes, cut short enough for a chip.
function quoted(summary: string): string {
  const cut =
    summary.length > 40 ? `${summary.slice(0, 39).trimEnd()}…` : summary;
  return `“${cut}”`;
}
