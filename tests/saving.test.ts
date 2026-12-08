import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { writeFileAtomically } from "../src/server/files";
import { createSync } from "../src/server/sync";
import { readDeck, setBackground } from "../src/shared/deck";
import { until } from "./helpers";

// Renaming fails with these codes, one per rename, until they run out. On
// Windows, antivirus and the search indexer hold files like this for a
// moment; a full disk fails the same way for longer.
const failures = vi.hoisted(() => ({ codes: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      const code = failures.codes.shift();
      if (code) throw Object.assign(new Error(code), { code });
      fs.renameSync(from, to);
    },
  };
});

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  failures.codes = [];
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "redline-saving-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function savedBackground(dir: string, slideId: string) {
  const saved = new Y.Doc();
  Y.applyUpdate(saved, readFileSync(join(dir, "decks", "kept.ydoc")));
  return readDeck(saved).slides.find((s) => s.id === slideId)?.background;
}

describe("saving files", () => {
  it("tries the rename again while another program holds the file", () => {
    const dir = tempDir();
    const file = join(dir, "deck.ydoc");
    writeFileAtomically(file, "old");
    failures.codes = ["EPERM", "EBUSY"];
    writeFileAtomically(file, "new");
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["deck.ydoc"]);
  });

  it("gives up after a while, leaving the old file and no half-written one", () => {
    const dir = tempDir();
    const file = join(dir, "deck.ydoc");
    writeFileAtomically(file, "old");
    failures.codes = Array(20).fill("EPERM");
    expect(() => writeFileAtomically(file, "new")).toThrow("EPERM");
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(readdirSync(dir)).toEqual(["deck.ydoc"]);
    // Anything but a file held for a moment fails at once.
    failures.codes = ["ENOSPC", "ENOSPC"];
    expect(() => writeFileAtomically(file, "new")).toThrow("ENOSPC");
    expect(failures.codes).toEqual(["ENOSPC"]);
  });

  it("keeps a deck it couldn't save unsaved, tries again, and keeps it loaded until then", async () => {
    const dir = tempDir();
    vi.spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => vi.restoreAllMocks());
    const sync = createSync(dir, undefined, 50);
    cleanups.push(() => sync.hocuspocus.closeConnections());
    // Opening a new deck makes it, and saves it once let go.
    await (await sync.hocuspocus.openDirectConnection("kept")).disconnect();
    await until(() => sync.hocuspocus.getDocumentsCount() === 0);
    const slideId = await sync.decks.withDeck(
      "kept",
      (doc) => readDeck(doc).slides[0].id,
    );

    failures.codes = Array(1000).fill("ENOSPC");
    await sync.decks.withDeck("kept", (doc) =>
      setBackground(doc, slideId, "#123456"),
    );
    sync.hocuspocus.flushPendingStores();
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Not let go, or the edit would be gone with it.
    expect(sync.hocuspocus.getDocumentsCount()).toBe(1);
    expect(savedBackground(dir, slideId)).not.toBe("#123456");

    // Once the disk has room, a retry saves it and lets it go.
    failures.codes = [];
    await until(() => sync.hocuspocus.getDocumentsCount() === 0);
    expect(savedBackground(dir, slideId)).toBe("#123456");
  });

  it("saves the other decks when one can't be saved at shutdown", async () => {
    const dir = tempDir();
    vi.spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => vi.restoreAllMocks());
    const sync = createSync(dir);
    cleanups.push(() => sync.hocuspocus.closeConnections());
    const ids: string[] = [];
    for (const name of ["first", "kept"]) {
      const open = await sync.hocuspocus.openDirectConnection(name);
      cleanups.push(() => open.disconnect());
      ids.push(
        await sync.decks.withDeck(name, (doc) => {
          const id = readDeck(doc).slides[0].id;
          setBackground(doc, id, "#123456");
          return id;
        }),
      );
    }
    failures.codes = Array(6).fill("EPERM");
    sync.saveAll();
    expect(savedBackground(dir, ids[1])).toBe("#123456");
    expect(readdirSync(join(dir, "decks"))).toEqual(["kept.ydoc"]);
    // The one that failed is still unsaved, so the next try writes it.
    sync.saveAll();
    expect(readdirSync(join(dir, "decks")).sort()).toEqual([
      "first.ydoc",
      "kept.ydoc",
    ]);
  });
});
