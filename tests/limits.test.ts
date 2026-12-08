import express from "express";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { writeFileAtomically } from "../src/server/files";
import { createImages } from "../src/server/images";
import {
  agentBytes,
  MAX_AGENT_PROPOSALS,
  MAX_DRAWN_TEXT,
  MAX_PENDING,
  MAX_SUMMARY,
  MAX_TEXT,
  MAX_VERSIONS,
  MAX_WAITS,
  waitingBytes,
} from "../src/server/mcp";
import { createSync, MAX_MESSAGE_BYTES } from "../src/server/sync";
import * as Y from "yjs";
import { readDeck, setBackground } from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  listProposals,
  reviseProposal,
  withdrawProposal,
} from "../src/shared/proposals";
import { seedDemoDeck } from "../src/shared/seed";
import {
  CLAUDE,
  callJson,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

// One person in the editor shouldn't be able to fill the server's disk or
// memory for everyone else.

// The agents behind the test tokens, as they go into a deck.
const asClaude = { name: CLAUDE.name, color: CLAUDE.color };
const asSam = { name: SAM.name, color: SAM.color };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "redline-limits-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return (server.address() as AddressInfo).port;
}

const png = (n: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);

describe("limits", () => {
  it("stops storing pictures when storage is full, but still finds ones it has", async () => {
    const images = createImages(tempDir(), png(0).length * 2);
    const port = await listen(createServer(express().use(images.router)));
    const post = (body: Uint8Array) =>
      fetch(`http://localhost:${port}/api/images`, {
        method: "POST",
        body: new Blob([body as BlobPart]),
      });
    expect((await post(png(1))).status).toBe(200);
    expect((await post(png(2))).status).toBe(200);
    const full = await post(png(3));
    expect(full.status).toBe(507);
    expect(await full.json()).toEqual({
      error: "There's no room left for pictures.",
    });
    // A picture that's already stored takes no more room.
    expect((await post(png(1))).status).toBe(200);
  });

  it("counts pictures already on disk toward storage", async () => {
    const dir = tempDir();
    createImages(dir, 100);
    const first = createImages(dir, png(0).length * 2);
    const port = await listen(createServer(express().use(first.router)));
    const post = (body: Uint8Array) =>
      fetch(`http://localhost:${port}/api/images`, {
        method: "POST",
        body: new Blob([body as BlobPart]),
      });
    await post(png(1));
    await post(png(2));
    const again = createImages(dir, png(0).length * 2);
    const port2 = await listen(createServer(express().use(again.router)));
    const res = await fetch(`http://localhost:${port2}/api/images`, {
      method: "POST",
      body: new Blob([png(3) as BlobPart]),
    });
    expect(res.status).toBe(507);
  });

  it("makes no more new decks past the limit, but opens the ones it has", async () => {
    const dir = tempDir();
    const sync = createSync(dir, 2);
    cleanups.push(() => sync.hocuspocus.closeConnections());
    for (const name of ["a", "b"]) {
      const connection = await sync.hocuspocus.openDirectConnection(name);
      await connection.disconnect();
    }
    await expect(sync.hocuspocus.openDirectConnection("c")).rejects.toThrow(
      /already 2 decks/,
    );
    const again = await sync.hocuspocus.openDirectConnection("a");
    await again.disconnect();
  });

  it("closes a live-sync connection that sends a message too big to take", async () => {
    const sync = createSync(tempDir());
    const server = createServer();
    sync.attach(server);
    const port = await listen(server);
    cleanups.push(() => sync.hocuspocus.closeConnections());
    const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`);
    await new Promise((resolve) => ws.once("open", resolve));
    const closed = new Promise<number>((resolve) =>
      ws.once("close", (code) => resolve(code)),
    );
    ws.on("error", () => {});
    ws.send(new Uint8Array(MAX_MESSAGE_BYTES + 1));
    expect(await closed).toBe(1009);
  });
});

// Each proposal stays in the deck file for good, and every editor loads it,
// so one agent shouldn't be able to make a deck too big to open.
describe("agent limits", () => {
  async function startAgent() {
    const decks = memoryDecks();
    const { url, close } = await startMcpOnly(decks);
    const claude = await connectAgent(url);
    const sam = await connectAgent(url, SAM.token);
    cleanups.push(
      async () => {
        await close();
      },
      () => claude.close(),
      () => sam.close(),
    );
    const slideId = await decks.withDeck(
      "demo",
      (doc) => readDeck(doc).slides[0].id,
    );
    const doc = decks.docs.get("demo")!;
    return { claude, sam, slideId, doc };
  }

  it("refuses a summary or box text too long to keep", async () => {
    const { claude, slideId } = await startAgent();
    const box = { slideId, type: "text", x: 0, y: 0, w: 100, h: 50 };
    await expect(
      callJson(claude, "propose_add_box", {
        ...box,
        summary: "x".repeat(MAX_SUMMARY + 1),
        text: "Hi",
      }),
    ).rejects.toThrow(/Too big/);
    await expect(
      callJson(claude, "propose_add_box", {
        ...box,
        summary: "Add text",
        text: "x".repeat(MAX_TEXT + 1),
      }),
    ).rejects.toThrow(/Too big/);
    await callJson(claude, "propose_add_box", {
      ...box,
      summary: "x".repeat(MAX_SUMMARY),
      text: "x".repeat(MAX_TEXT),
    });
  });

  it("holds back an agent with too many proposals waiting", async () => {
    const { claude, sam, slideId } = await startAgent();
    const background = { slideId, color: "#ffffff" };
    let last = { proposalId: "" };
    for (let i = 0; i < MAX_PENDING; i++)
      last = await callJson(claude, "propose_slide_background", {
        ...background,
        summary: `Background ${i}`,
      });
    await expect(
      callJson(claude, "propose_slide_background", {
        ...background,
        summary: "One more",
      }),
    ).rejects.toThrow(/proposals waiting/);
    // Revising one replaces it, and other agents have their own count.
    await callJson(claude, "propose_slide_background", {
      ...background,
      summary: "Revised",
      revises: last.proposalId,
    });
    await callJson(sam, "propose_slide_background", {
      ...background,
      summary: "Sam's",
    });
  });

  it("doesn't let revising a withdrawn proposal get past the waiting limit", async () => {
    const { claude, slideId, doc } = await startAgent();
    const op = { kind: "setBackground" as const, slideId, color: "#ffffff" };
    const withdrawn = addProposal(doc, asClaude, "Withdrawn", op);
    withdrawProposal(doc, withdrawn.id, asClaude);
    for (let i = 0; i < MAX_PENDING; i++)
      addProposal(doc, asClaude, `Background ${i}`, op);
    // It would add a waiting proposal without replacing one.
    await expect(
      callJson(claude, "propose_slide_background", {
        slideId,
        color: "#000000",
        summary: "Revived",
        revises: withdrawn.id,
      }),
    ).rejects.toThrow(/proposals waiting/);
  });

  it("counts withdrawn and decided proposals toward what an agent may leave in a deck", async () => {
    const { claude, sam, slideId, doc } = await startAgent();
    const op = { kind: "setBackground" as const, slideId, color: "#ffffff" };
    doc.transact(() => {
      for (let i = 0; i < MAX_AGENT_PROPOSALS; i++) {
        const p = addProposal(doc, asClaude, `Background ${i}`, op);
        withdrawProposal(doc, p.id, asClaude);
      }
    });
    const background = { slideId, color: "#ffffff", summary: "One more" };
    await expect(
      callJson(claude, "propose_slide_background", background),
    ).rejects.toThrow(/made 5000 proposals in this deck/);
    // Other agents have their own.
    await callJson(sam, "propose_slide_background", background);
  });

  it("measures every proposal an agent made, whatever became of it", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const slideId = readDeck(doc).slides[0].id;
    const op = { kind: "setBackground" as const, slideId, color: "#ffffff" };
    const first = addProposal(doc, asClaude, "1", op);
    const size = JSON.stringify(first.op).length;
    withdrawProposal(doc, first.id, asClaude);
    const second = addProposal(doc, asClaude, "2", op);
    acceptProposal(doc, second.id, "Riley");
    addProposal(doc, asClaude, "3", op);
    addProposal(doc, asSam, "Sam's", op);
    expect(agentBytes(listProposals(doc), CLAUDE.name)).toBe(3 * size);
  });

  it("refuses to draw more text than one reply may hold", async () => {
    const { claude, slideId } = await startAgent();
    // A narrow box breaks every letter onto a line of its own.
    const text = "ab ".repeat(600).slice(0, 1800);
    const edits = Array.from({ length: 60 }, () => ({
      kind: "add_box",
      slideId,
      box: { type: "text", text, w: 1, h: 10 },
    }));
    expect(60 * text.length).toBeGreaterThan(MAX_DRAWN_TEXT);
    await expect(
      callJson(claude, "preview_proposal", { edits }),
    ).rejects.toThrow(/more than the 100000 one reply may/);
    await expect(
      callJson(claude, "render_motion_frames", { slide: 1, edits }),
    ).rejects.toThrow(/more than the 100000 one reply may/);
    // Fewer moments of fewer boxes are fine.
    await callJson(claude, "render_motion_frames", {
      slide: 1,
      edits: edits.slice(0, 10),
      at: [0, 100],
    });
  });

  it("refuses box numbers the renderer and the export can't hold", async () => {
    const { claude, slideId } = await startAgent();
    const box = { slideId, type: "rect", summary: "Add a box" };
    for (const wrong of [
      { x: -1e308 },
      { w: 1e308 },
      { fontSize: 1e308 },
      { fontSize: 5e-324 },
      { strokeWidth: 1e308 },
      { font: 'Evil"/><a:hlinkClick r:id=""/>' },
      { font: "x".repeat(61) },
    ])
      await expect(
        callJson(claude, "propose_add_box", { ...box, ...wrong }),
      ).rejects.toThrow(/Too (big|small)|Invalid/);
    await callJson(claude, "propose_add_box", {
      ...box,
      x: -500,
      w: 2000,
      fontSize: 200,
      strokeWidth: 20,
      font: "Segoe UI Semibold",
    });
  });

  it("stops revising a proposal after its last version", async () => {
    const { claude, slideId } = await startAgent();
    const background = { slideId, color: "#ffffff" };
    type Sent = { proposalId: string; version?: number };
    let last = await callJson<Sent>(claude, "propose_slide_background", {
      ...background,
      summary: "Version 1",
    });
    for (let i = 2; i <= MAX_VERSIONS; i++)
      last = await callJson<Sent>(claude, "propose_slide_background", {
        ...background,
        summary: `Version ${i}`,
        revises: last.proposalId,
      });
    expect(last.version).toBe(MAX_VERSIONS);
    await expect(
      callJson(claude, "propose_slide_background", {
        ...background,
        summary: "One more",
        revises: last.proposalId,
      }),
    ).rejects.toThrow(/more than \d+ versions/);
    // A new proposal is still fine.
    await callJson(claude, "propose_slide_background", {
      ...background,
      summary: "Fresh",
    });
  });

  it("counts every version of an agent's waiting proposals toward its space", () => {
    const doc = new Y.Doc();
    seedDemoDeck(doc);
    const slideId = readDeck(doc).slides[0].id;
    const claude = { name: "Claude", color: "#f97316" };
    const op = { kind: "setBackground" as const, slideId, color: "#ffffff" };
    const first = addProposal(doc, claude, "1", op);
    const size = JSON.stringify(first.op).length;
    const revised = reviseProposal(doc, claude, first.id, "2", op);
    expect(revised.ok).toBe(true);
    addProposal(doc, { name: "Sam", color: "#000000" }, "Sam's", op);
    expect(waitingBytes(listProposals(doc), "Claude")).toBe(2 * size);
    // Once a person decides, it no longer counts.
    if (revised.ok) acceptProposal(doc, revised.proposal.id, "Riley");
    expect(waitingBytes(listProposals(doc), "Claude")).toBe(0);
  });

  it("lets a token wait only a few times at once", async () => {
    const { claude, sam } = await startAgent();
    const waits = Array.from({ length: MAX_WAITS }, () =>
      callJson(claude, "wait_for_request", { seconds: 1 }),
    );
    // Give the waits time to start.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(
      callJson(claude, "wait_for_request", { seconds: 0 }),
    ).rejects.toThrow(/already waiting/);
    await expect(
      callJson(claude, "wait_for_decision", { seconds: 0 }),
    ).rejects.toThrow(/already waiting/);
    await callJson(sam, "wait_for_request", { seconds: 0 });
    await Promise.all(waits);
    await callJson(claude, "wait_for_request", { seconds: 0 });
  });

  it("stops a wait the agent cancels, and frees its place", async () => {
    const { claude } = await startAgent();
    const stops = Array.from(
      { length: MAX_WAITS },
      () => new AbortController(),
    );
    const waits = stops.map((stop) =>
      claude
        .callTool(
          { name: "wait_for_deck_change", arguments: { seconds: 40 } },
          undefined,
          { signal: stop.signal },
        )
        .catch(() => "cancelled"),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(
      callJson(claude, "wait_for_request", { seconds: 0 }),
    ).rejects.toThrow(/already waiting/);
    for (const stop of stops) stop.abort();
    expect(await Promise.all(waits)).toEqual(stops.map(() => "cancelled"));
    // Well before the 40 s are up.
    const started = Date.now();
    for (;;) {
      const result = await claude.callTool({
        name: "wait_for_request",
        arguments: { seconds: 0 },
      });
      if (!result.isError) break;
      expect(Date.now() - started).toBeLessThan(3000);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });
});

describe("saving files", () => {
  it("saves every changed deck at once when the server stops", async () => {
    const dir = tempDir();
    const sync = createSync(dir);
    cleanups.push(() => sync.hocuspocus.closeConnections());
    const open = await sync.hocuspocus.openDirectConnection("kept");
    cleanups.push(() => open.disconnect());
    const slideId = await sync.decks.withDeck("kept", (doc) => {
      const id = readDeck(doc).slides[0].id;
      setBackground(doc, id, "#123456");
      return id;
    });
    // Well before the store debounce would write it.
    sync.saveAll();
    const saved = new Y.Doc();
    Y.applyUpdate(saved, readFileSync(join(dir, "decks", "kept.ydoc")));
    expect(
      readDeck(saved).slides.find((s) => s.id === slideId)?.background,
    ).toBe("#123456");
  });

  it("leaves the old file whole when writing the new one fails", () => {
    const dir = tempDir();
    const file = join(dir, "deck.ydoc");
    writeFileAtomically(file, "old");
    writeFileAtomically(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["deck.ydoc"]);
    // Where the new file is written first, so writing it fails.
    mkdirSync(`${file}.${process.pid}.tmp`);
    expect(() => writeFileAtomically(file, "half")).toThrow();
    expect(readFileSync(file, "utf8")).toBe("new");
  });
});
