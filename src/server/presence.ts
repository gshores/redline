import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import {
  AGENT_IDLE_MS,
  AGENT_LISTEN_MS,
  type AgentLook,
  type AgentPresence,
} from "../shared/presence";
import type { Agent } from "../shared/proposals";

interface Shown {
  own: Awareness;
  timer: ReturnType<typeof setTimeout>;
}

// Shows agents in a deck's awareness. Each agent gets its own awareness
// client id, so several agents on one deck show up apart, and editors treat
// them like any other collaborator. Nothing here touches the deck itself.
// Agents are told apart by token, not name: two people may both call theirs
// "Claude".
export function createAgentPresence() {
  // Keyed by the deck's awareness, which is new each time a deck is loaded.
  const shown = new WeakMap<Awareness, Map<string, Shown>>();

  const send = (deck: Awareness, own: Awareness) =>
    applyAwarenessUpdate(
      deck,
      encodeAwarenessUpdate(own, [own.clientID]),
      "agent",
    );

  return function showAgent(
    deck: Awareness,
    tokenId: string,
    agent: Agent,
    look: AgentLook,
  ) {
    let agents = shown.get(deck);
    if (!agents) shown.set(deck, (agents = new Map()));
    const entry = agents.get(tokenId);
    if (entry) clearTimeout(entry.timer);
    const own = entry?.own ?? new Awareness(new Y.Doc());
    // Only ever sent from, so it needs no timeout checks of its own.
    clearInterval(own._checkInterval);
    const state: AgentPresence = {
      user: { name: agent.name, color: agent.color },
      agent: true,
      ...look,
      at: Date.now(),
    };
    own.setLocalState(state);
    send(deck, own);
    const fadeMs =
      look.activity === "listening" ? AGENT_LISTEN_MS : AGENT_IDLE_MS;
    const timer = setTimeout(() => {
      own.setLocalState(null);
      send(deck, own);
      own.destroy();
      agents.delete(tokenId);
    }, fadeMs);
    agents.set(tokenId, { own, timer });
  };
}
