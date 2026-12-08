import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";
import {
  AGENT_IDLE_MS,
  type AgentLook,
  type AgentPresence,
  fadeMs,
} from "../shared/presence";
import type { Agent } from "../shared/proposals";

// Under Yjs awareness's 30 s, after which a state not renewed is dropped.
const RENEW_MS = AGENT_IDLE_MS;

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

  const hide = (deck: Awareness, tokenId: string) => {
    const agents = shown.get(deck);
    const entry = agents?.get(tokenId);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.own.setLocalState(null);
    send(deck, entry.own);
    entry.own.destroy();
    agents!.delete(tokenId);
  };

  const show = (
    deck: Awareness,
    tokenId: string,
    agent: Agent,
    look: AgentLook,
  ) => {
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
    const until = Date.now() + fadeMs(look);
    const next = () => setTimeout(tick, Math.min(RENEW_MS, until - Date.now()));
    const tick = () => {
      if (Date.now() >= until) return hide(deck, tokenId);
      // An agent revising stays longer than awareness keeps a state. The
      // same state again, so its `at` and pulse don't change.
      own.setLocalState(own.getLocalState());
      send(deck, own);
      agents.set(tokenId, { own, timer: next() });
    };
    agents.set(tokenId, { own, timer: next() });
  };

  return { show, hide };
}
