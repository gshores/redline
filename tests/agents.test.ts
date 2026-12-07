import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  agentRows,
  agentsSummary,
  lastActive,
} from "../src/client/AgentsPanel";
import { type Presence, presenceLabel } from "../src/client/useDeck";
import {
  AGENT_IDLE_MS,
  type AgentInfo,
  type AgentLook,
} from "../src/shared/presence";
import {
  addProposal,
  listProposals,
  rejectProposal,
} from "../src/shared/proposals";
import { CLAUDE, SAM } from "./helpers";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function token(
  name: string,
  lastUsedAt: number | null,
  where: { deckId: string; look: AgentLook } | null = null,
): AgentInfo {
  return {
    id: name,
    name,
    color: "#000000",
    createdAt: 0,
    lastUsedAt,
    deckId: where?.deckId ?? null,
    look: where?.look ?? null,
  };
}

function agentHere(name: string, look: AgentLook, clientId = 1): Presence {
  return {
    clientId,
    user: { name, color: "#000000" },
    agent: true,
    at: NOW,
    ...look,
  };
}

const ask = { id: "r1", askedBy: "Gabe", text: "Shorter title" };

describe("what people read about an agent", () => {
  it("says what it's doing, and whose ask it's on", () => {
    expect(presenceLabel(agentHere("Claude", { activity: "listening" }))).toBe(
      "Claude · waiting for asks",
    );
    expect(
      presenceLabel(
        agentHere("Claude", { activity: "proposing", request: ask }),
      ),
    ).toBe("Claude · proposing · on Gabe's ask");
    expect(
      presenceLabel({ clientId: 2, user: { name: "Gabe", color: "" } }),
    ).toBe("Gabe");
  });

  it("says when it was last active", () => {
    expect(lastActive(null, NOW)).toBe("never used");
    expect(lastActive(NOW - 59_000, NOW)).toBe("active just now");
    expect(lastActive(NOW - 5 * MIN, NOW)).toBe("last active 5 min ago");
    expect(lastActive(NOW - 3 * 60 * MIN, NOW)).toBe("last active 3 h ago");
    expect(lastActive(NOW - 72 * 60 * MIN, NOW)).toBe("last active 3 days ago");
  });

  it("sums up the agents here in one header chip", () => {
    const reading = agentHere("A", { activity: "reading" });
    const listening = agentHere("B", { activity: "listening" });
    expect(agentsSummary([reading])).toBe("1 agent working");
    expect(agentsSummary([reading, reading, reading])).toBe("3 agents working");
    expect(agentsSummary([listening, listening])).toBe("2 agents listening");
    expect(agentsSummary([reading, listening, listening])).toBe(
      "1 working, 2 listening",
    );
  });
});

describe("the Agents panel's rows", () => {
  const slideIds = ["s1", "s2", "s3"];

  it("puts agents at work first, in a steady order, then by last use", () => {
    const rows = agentRows(
      [
        token("Never", null),
        token("Idle long", NOW - 90 * MIN),
        token("Idle", NOW - 5 * MIN),
        token("Listening", NOW, {
          deckId: "demo",
          look: { activity: "listening" },
        }),
        token("Working", NOW),
      ],
      [
        agentHere("Listening", { activity: "listening" }, 1),
        agentHere(
          "Working",
          { activity: "proposing", slideId: "s2", request: ask },
          2,
        ),
      ],
      "demo",
      slideIds,
      [],
      NOW,
    );
    // Listening and working keep the tokens' own order.
    expect(rows.map((r) => [r.name, r.state, r.text])).toEqual([
      ["Listening", "listening", "waiting for asks"],
      ["Working", "working", "slide 2 · proposing · on Gabe's ask"],
      ["Idle", "idle", "last active 5 min ago"],
      ["Idle long", "idle", "last active 1 h ago"],
      ["Never", "never", "never used"],
    ]);
    expect(rows[0].slideId).toBeUndefined();
    expect(rows[1]).toMatchObject({ slideId: "s2", ask: "Shorter title" });
  });

  it("shows an agent busy in another deck until it goes quiet", () => {
    const elsewhere = {
      deckId: "sales",
      look: { activity: "reading" as const, request: ask },
    };
    const [busy] = agentRows(
      [token("Claude", NOW - 1000, elsewhere)],
      [],
      "demo",
      slideIds,
      [],
      NOW,
    );
    expect(busy).toMatchObject({
      state: "working",
      text: "reading · on Gabe's ask · in sales",
      deckId: "sales",
      ask: "Shorter title",
    });
    expect(busy.slideId).toBeUndefined();

    const [quiet] = agentRows(
      [token("Claude", NOW - AGENT_IDLE_MS, elsewhere)],
      [],
      "demo",
      slideIds,
      [],
      NOW,
    );
    expect(quiet).toMatchObject({ state: "idle", text: "active just now" });
  });

  it("counts each agent's suggestions still waiting on this deck", () => {
    const doc = new Y.Doc();
    const add = (agent: typeof CLAUDE) =>
      addProposal(doc, agent, "Edit", {
        kind: "addSlide",
      });
    add(CLAUDE);
    add(CLAUDE);
    add(SAM);
    rejectProposal(doc, add(CLAUDE).id, "Gabe");
    const rows = agentRows(
      [token(CLAUDE.name, null), token(SAM.name, null)],
      [],
      "demo",
      slideIds,
      listProposals(doc),
      NOW,
    );
    expect(rows.map((r) => [r.name, r.waiting])).toEqual([
      [CLAUDE.name, 2],
      [SAM.name, 1],
    ]);
  });

  it("lists an agent here before the token list has caught up", () => {
    const rows = agentRows(
      [],
      [agentHere("New", { activity: "reading", slideId: "s3" })],
      "demo",
      slideIds,
      [],
      NOW,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        name: "New",
        state: "working",
        text: "slide 3 · reading",
        slideId: "s3",
      }),
    ]);
  });
});
