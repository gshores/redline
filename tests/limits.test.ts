import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createImages } from "../src/server/images";
import { createSync, MAX_MESSAGE_BYTES } from "../src/server/sync";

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
