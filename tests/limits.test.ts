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
  MAX_PENDING,
  MAX_SUMMARY,
  MAX_TEXT,
  MAX_WAITS,
} from "../src/server/mcp";
import { createSync, MAX_MESSAGE_BYTES } from "../src/server/sync";
import { readDeck } from "../src/shared/deck";
import {
  callJson,
  connectAgent,
  memoryDecks,
  SAM,
  startMcpOnly,
} from "./helpers";

// One person in the editor shouldn't be able to fill the server's disk or
// memory for everyone else.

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
    return { claude, sam, slideId };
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
});

describe("saving files", () => {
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
