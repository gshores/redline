import type { Agent } from "./proposals";

// Long enough to bridge the pause while an agent thinks between two tool
// calls, short enough that its outline is gone soon after it stops. It must
// stay under Yjs awareness's own 30 s timeout, which would drop it sooner.
export const AGENT_IDLE_MS = 20_000;

// Where an agent is looking. No slide means the whole deck.
export interface AgentLook {
  activity: "reading" | "checking" | "proposing";
  slideId?: string;
  elementIds?: string[];
}

// What the server puts in a deck's awareness for an agent, beside the
// editors' own states, so editors see it like another collaborator.
export interface AgentPresence extends AgentLook {
  user: Agent;
  agent: true;
  // When the agent last did something, so editors can restart its fade.
  at: number;
}
