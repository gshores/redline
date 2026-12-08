import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  agentRows,
  agentsSummary,
  lastActive,
} from "../src/client/AgentsPanel";
import {
  type Arrival,
  arrivalNotes,
  initial,
  inkOn,
  newArrivals,
} from "../src/client/LiveActivity";
import {
  askChoices,
  requestStatus,
  whoHears,
} from "../src/client/RequestsPanel";
import { workingAgents } from "../src/client/sideTabs";
import { type Presence, presenceLabel } from "../src/client/useDeck";
import { elementVersion, readDeck } from "../src/shared/deck";
import type { AgentRequest } from "../src/shared/requests";
import { seedDemoDeck } from "../src/shared/seed";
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
      "Claude · listening for asks",
    );
    expect(
      presenceLabel(
        agentHere("Claude", { activity: "proposing", request: ask }),
      ),
    ).toBe("Claude · proposing · on Gabe's ask");
    // Where the slide isn't plain to see, as in the header, it's named.
    const reading = agentHere("Claude", { activity: "reading" });
    expect(presenceLabel(reading, 3)).toBe("Claude · reading slide 3");
    expect(
      presenceLabel(
        agentHere("Claude", { activity: "proposing", request: ask }),
        5,
      ),
    ).toBe("Claude · proposing on slide 5 · on Gabe's ask");
    expect(
      presenceLabel(agentHere("Claude", { activity: "listening" }), 2),
    ).toBe("Claude · listening for asks");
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
      ["Listening", "listening", "listening for asks"],
      ["Working", "working", "proposing on slide 2 · on Gabe's ask"],
      ["Idle", "idle", "last active 5 min ago"],
      ["Idle long", "idle", "last active 1 h ago"],
      ["Never", "never", "never used"],
    ]);
    expect(rows[0].slideId).toBeUndefined();
    expect(rows[1]).toMatchObject({ slideId: "s2", ask: "Shorter title" });
  });

  it("tells apart two agents with the same name by their color", () => {
    const red = { ...token("Claude", NOW), id: "red", color: "#dc2626" };
    const blue = {
      ...token("Claude", NOW - 5 * MIN),
      id: "b",
      color: "#2563eb",
    };
    const here = agentHere("Claude", { activity: "reading" });
    const rows = agentRows(
      [red, blue],
      [{ ...here, user: { name: "Claude", color: blue.color } }],
      "demo",
      slideIds,
      [],
      NOW,
    );
    expect(rows.map((r) => [r.color, r.state])).toEqual([
      [blue.color, "working"],
      [red.color, "idle"],
    ]);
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
    const as = (agent: typeof CLAUDE) => ({
      ...token(agent.name, null),
      color: agent.color,
    });
    // Another agent called Claude has suggested nothing.
    const twin = { ...CLAUDE, color: "#123456" };
    const rows = agentRows(
      [as(CLAUDE), as(SAM), as(twin)],
      [],
      "demo",
      slideIds,
      listProposals(doc),
      NOW,
    );
    expect(rows.map((r) => [r.name, r.waiting])).toEqual([
      [CLAUDE.name, 2],
      [SAM.name, 1],
      [CLAUDE.name, 0],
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
        text: "reading slide 3",
        slideId: "s3",
      }),
    ]);
  });
});

describe("names on colors", () => {
  it("writes dark on bright agent colors and white on dark ones", () => {
    for (const bright of ["#eab308", "#14b8a6", "#f97316"])
      expect(inkOn(bright)).toBe("#111827");
    for (const dark of ["#2563eb", "#047857", "#7c3aed", "#374151"])
      expect(inkOn(dark)).toBe("#fff");
  });
});

describe("suggestions arriving", () => {
  const arrival = (id: string, name: string): Arrival => ({
    id,
    name,
    color: "#000000",
    summary: id,
    slides: [],
    revision: false,
  });

  it("shows each agent's newest note, two at most, and counts the rest", () => {
    const arrivals = [
      arrival("a1", "Scout"),
      arrival("b1", "Copy"),
      arrival("a2", "Scout"),
      arrival("c1", "Layout"),
    ];
    const { shown, more } = arrivalNotes(arrivals);
    expect(shown.map((a) => a.id)).toEqual(["a2", "c1"]);
    expect(more).toBe(2);
    expect(arrivalNotes(arrivals.slice(0, 2))).toEqual({
      shown: arrivals.slice(0, 2),
      more: 0,
    });
  });

  it("says which slide each new one landed on, once", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const deck = readDeck(doc);
    const before = addProposal(doc, CLAUDE, "Old", { kind: "addSlide" });
    const seen = new Set([before.id]);
    const box = deck.slides[1].elements[0];
    const added = addProposal(doc, SAM, "Shorter title", {
      kind: "updateElement",
      elementId: box.id,
      baseVersion: elementVersion(box),
      changes: { text: "Short" },
    });
    const decided = addProposal(doc, CLAUDE, "Gone", { kind: "addSlide" });
    rejectProposal(doc, decided.id, "Gabe");

    expect(newArrivals(seen, listProposals(doc), deck)).toEqual([
      {
        id: added.id,
        name: SAM.name,
        color: SAM.color,
        summary: "Shorter title",
        slides: [{ id: deck.slides[1].id, number: 2, isNew: false }],
        revision: false,
      },
    ]);
    expect(newArrivals(seen, listProposals(doc), deck)).toEqual([]);
  });

  it("marks people and agents by their initial", () => {
    expect(initial(" sam's Claude")).toBe("S");
    expect(initial(undefined)).toBe("");
  });
});

describe("whether anyone will hear an ask", () => {
  const open = (forAgent?: string): AgentRequest => ({
    id: "r1",
    text: "Make it punchier",
    scope: {},
    askedBy: "Gabe",
    status: "open",
    createdAt: NOW,
    ...(forAgent ? { forAgent } : {}),
  });

  const hearing = (listening: string[], busy: string[] = []) => ({
    listening,
    busy,
    here: [...listening, ...busy],
  });

  it("counts the agents waiting for asks, and those busy on one", () => {
    const peers: Presence[] = [
      agentHere("Claude", { activity: "listening" }, 1),
      agentHere("Sam's Claude", { activity: "proposing" }, 2),
      // The same agent through two connections.
      agentHere("Claude", { activity: "listening" }, 3),
      agentHere("Riley's Claude", { activity: "reading", request: ask }, 5),
      { clientId: 4, user: { name: "Gabe", color: "#000000" } },
    ];
    expect(whoHears(peers)).toEqual({
      listening: ["Claude"],
      busy: ["Riley's Claude"],
      here: ["Claude", "Sam's Claude", "Riley's Claude"],
    });
  });

  it("doesn't count agents only listening for asks as working", () => {
    const peers: Presence[] = [
      agentHere("Helper", { activity: "listening" }, 1),
      agentHere("Scout", { activity: "proposing" }, 2),
      agentHere("Scout", { activity: "reading" }, 3),
      { clientId: 4, user: { name: "Gabe", color: "#000000" } },
    ];
    expect(workingAgents(peers)).toEqual(["Scout"]);
  });

  it("warns when nobody is listening for an ask to any agent", () => {
    expect(requestStatus(open(), hearing([]))).toEqual({
      text: "Waiting · no agent is listening",
      unheard: true,
    });
    expect(requestStatus(open(), hearing(["Claude"]))).toEqual({
      text: "Waiting · Claude listening",
      unheard: false,
    });
  });

  it("doesn't warn while the agent is busy on another ask", () => {
    // Between wait_for_request calls its loop is working on the last ask.
    expect(requestStatus(open(), hearing([], ["Claude"]))).toEqual({
      text: "Waiting · Claude on another ask",
      unheard: false,
    });
    expect(requestStatus(open("Claude"), hearing([], ["Claude"]))).toEqual({
      text: "Waiting for Claude, who's on another ask",
      unheard: false,
    });
  });

  it("warns when the agent asked for isn't the one listening", () => {
    expect(requestStatus(open("Sam's Claude"), hearing(["Claude"]))).toEqual({
      text: "Waiting for Sam's Claude, who isn't listening",
      unheard: true,
    });
    expect(requestStatus(open("Claude"), hearing(["Claude"])).unheard).toBe(
      false,
    );
  });

  it("stops warning once an agent has it, and says if it left", () => {
    const claimed: AgentRequest = {
      ...open(),
      status: "claimed",
      claimedBy: { name: "Claude", color: "#000000" },
    };
    expect(requestStatus(claimed, hearing([], ["Claude"]))).toEqual({
      text: "Claude is on it",
      unheard: false,
    });
    expect(requestStatus(claimed, hearing([]))).toEqual({
      text: "Claude took it, but isn't active here now",
      unheard: false,
    });
  });

  it("doesn't call a done ask done while its answer is held", () => {
    const done: AgentRequest = {
      ...open(),
      status: "done",
      claimedBy: { name: "Writer", color: "#000000" },
    };
    expect(requestStatus(done, hearing([])).text).toBe("Done");
    expect(requestStatus(done, hearing([]), true)).toEqual({
      text: "Its answer is held: the deck changed after it was made",
      unheard: true,
    });
  });
});

describe("agents waiting for people to decide", () => {
  const waiting = (name: string, n: number, clientId = 1) =>
    agentHere(name, { activity: "waiting", waitingOn: n }, clientId);

  it("shows them in the header, apart from those working", () => {
    expect(presenceLabel(waiting("Analyst", 3))).toBe(
      "Analyst · waiting for your decision on 3 suggestions",
    );
    const reading = agentHere("A", { activity: "reading" });
    const listening = agentHere("B", { activity: "listening" });
    expect(agentsSummary([waiting("C", 2), waiting("D", 1)])).toBe(
      "2 agents waiting for review",
    );
    expect(agentsSummary([reading, listening, waiting("C", 2)])).toBe(
      "1 working, 1 listening, 1 waiting",
    );
    expect(workingAgents([reading, waiting("C", 2)])).toEqual(["A"]);
  });

  it("lists them in the Agents panel as waiting, not idle", () => {
    const rows = agentRows(
      [token("Analyst", NOW - 30_000)],
      [waiting("Analyst", 3)],
      "demo",
      [],
      [],
      NOW,
    );
    expect(rows[0]).toMatchObject({
      state: "waiting",
      text: "waiting for your decision on 3 suggestions",
    });
    // Waiting in another deck, it fades as soon as a listening one does.
    const elsewhere = (ago: number) =>
      agentRows(
        [
          token("Analyst", NOW - ago, {
            deckId: "other",
            look: { activity: "waiting", waitingOn: 2 },
          }),
        ],
        [],
        "demo",
        [],
        [],
        NOW,
      )[0].state;
    expect(elsewhere(5_000)).toBe("waiting");
    expect(elsewhere(AGENT_IDLE_MS - 1)).toBe("idle");
  });
});

describe("who to ask", () => {
  it("lists every agent on the deck before the choice is opened", () => {
    const peers: Presence[] = [
      agentHere("Writer", { activity: "listening" }, 1),
      agentHere("Claude", { activity: "listening" }, 2),
      { clientId: 3, user: { name: "Gabe", color: "#000000" } },
    ];
    // Tokens read before the Writer connected.
    expect(askChoices(["Claude", "Analyst"], peers, "", ["Analyst"])).toEqual([
      "Analyst",
      "Claude",
      "Writer",
    ]);
    // Before any tokens are read, the one remembered still counts.
    expect(askChoices(null, [], "Designer", [])).toEqual(["Designer"]);
  });
});
