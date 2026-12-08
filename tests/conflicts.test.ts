import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { LEFT_OUT } from "../src/server/mcp";
import {
  getElement,
  readDeck,
  type SlideElement,
  updateElement,
} from "../src/shared/deck";
import {
  acceptProposal,
  listProposals,
  staleReason,
} from "../src/shared/proposals";
import {
  callJson,
  CLAUDE,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";
import { type Rng, rng } from "./random";

const ROUNDS = 400;

type Box = SlideElement & { version: string };
interface ReadDeck {
  slides: { boxes: Box[] }[];
}

// Docs that pass updates to each other through queues we flush at random, so
// people sometimes act on a view that's a little behind.
function network(docs: Y.Doc[]) {
  // Start everyone from the same state, as a first sync would.
  for (const from of docs)
    for (const to of docs)
      if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from));
  const queues = docs.map(() => docs.map(() => [] as Uint8Array[]));
  docs.forEach((doc, i) =>
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      // Relay everything, so updates reach people through the server too.
      docs.forEach((_, j) => {
        if (j !== i && origin !== j) queues[i][j].push(update);
      });
    }),
  );
  const flush = (from: number, to: number) => {
    const updates = queues[from][to].splice(0);
    if (updates.length) Y.applyUpdate(docs[to], Y.mergeUpdates(updates), from);
  };
  return {
    flush,
    flushAll() {
      for (let round = 0; round < 3; round++)
        docs.forEach((_, i) => docs.forEach((_, j) => i !== j && flush(i, j)));
    },
    randomFlush(r: Rng) {
      const from = r.int(docs.length);
      const to = r.int(docs.length);
      if (from !== to) flush(from, to);
    },
  };
}

// What a person would see of a box, minus the agent-only version field.
function boxState(box: SlideElement | null) {
  if (!box) return null;
  const { id, type, x, y, w, h, text, fill, color, fontSize, links } = box;
  return JSON.stringify({
    id,
    type,
    x,
    y,
    w,
    h,
    text,
    fill,
    color,
    fontSize,
    links,
  });
}

describe("conflicts", () => {
  const decks = memoryDecks();
  let mcp: Awaited<ReturnType<typeof startMcpOnly>>;
  let agents: Client[];

  beforeAll(async () => {
    mcp = await startMcpOnly(decks);
    agents = [
      await connectAgent(mcp.url, CLAUDE.token),
      await connectAgent(mcp.url, SAM.token),
    ];
  });
  afterAll(async () => {
    for (const agent of agents) await agent.close();
    await mcp.close();
  });

  it(`never overwrites a person's change silently in ${ROUNDS} rounds`, async () => {
    const r = rng(42);
    await decks.withDeck("demo", () => null);
    const server = decks.docs.get("demo")!;
    const people = [new Y.Doc(), new Y.Doc()];
    // Yjs settles concurrent edits by client id, which is random, so fixed
    // ones let a run be replayed from its seed.
    [server, ...people].forEach((doc, i) => (doc.clientID = i + 1));
    const net = network([server, ...people]);
    net.flushAll();

    // What each agent last read, and the box each proposal was based on.
    const lastRead = new Map<Client, ReadDeck>();
    const basedOn = new Map<string, string | null>();

    let applied = 0;
    let heldAtPropose = 0;
    let heldAtAccept = 0;
    let silentOverwrites = 0;

    for (let round = 0; round < ROUNDS; round++) {
      const agent = r.pick(agents);
      if (!lastRead.has(agent) || r.chance(0.3)) {
        lastRead.set(agent, await callJson<ReadDeck>(agent, "read_deck"));
      } else {
        const boxes = lastRead.get(agent)!.slides.flatMap((s) => s.boxes);
        const box = r.pick(boxes);
        const result = await agent.callTool({
          name: "propose_update_box",
          arguments: {
            summary: `round ${round}`,
            boxId: box.id,
            baseVersion: box.version,
            changes: { text: `agent ${round}` },
          },
        });
        if (result.isError) heldAtPropose++;
        else {
          const { proposalId } = JSON.parse(
            (result.content as { text: string }[])[0].text,
          ) as { proposalId: string };
          // read_deck leaves out fields at their usual values.
          basedOn.set(proposalId, boxState({ ...LEFT_OUT, ...box }));
        }
      }

      // People edit while proposals wait.
      for (const person of people) {
        if (!r.chance(0.15)) continue;
        const boxes = readDeck(person).slides.flatMap((s) => s.elements);
        if (boxes.length === 0) continue;
        const box = r.pick(boxes);
        updateElement(
          person,
          box.id,
          r.chance(0.5)
            ? { text: `person ${round}` }
            : { x: r.int(600), y: r.int(400) },
        );
      }

      // Someone decides a waiting proposal on their own screen.
      const person = r.pick(people);
      // By summary, which is unique, not by time and random id as listed,
      // so a run can be replayed from its seed.
      const pending = listProposals(person)
        .filter((p) => p.status === "pending")
        .sort((a, b) => a.summary.localeCompare(b.summary));
      const p = pending.length && r.chance(0.5) ? r.pick(pending) : null;
      if (p?.op.kind === "updateElement") {
        const before = boxState(getElement(person, p.op.elementId));
        const result = acceptProposal(person, p.id, "person");
        if (!result.ok) {
          heldAtAccept++;
          expect(staleReason(person, p.op)).not.toBeNull();
        } else {
          applied++;
          if (before !== basedOn.get(p.id)) silentOverwrites++;
        }
      }

      for (let k = r.int(4); k > 0; k--) net.randomFlush(r);
    }

    net.flushAll();
    console.log(
      `conflicts: ${applied} applied, ${heldAtPropose} held when proposed, ${heldAtAccept} held at accept, ${silentOverwrites} silent overwrites`,
    );
    expect(silentOverwrites).toBe(0);
    // Both paths ran: some edits applied, some held.
    expect(applied).toBeGreaterThan(10);
    expect(heldAtPropose + heldAtAccept).toBeGreaterThan(10);
    expect(heldAtAccept).toBeGreaterThan(0);
    // And everyone ends up with the same deck.
    const states = [server, ...people].map((d) => JSON.stringify(readDeck(d)));
    expect(new Set(states).size).toBe(1);
  }, 20_000);
});
