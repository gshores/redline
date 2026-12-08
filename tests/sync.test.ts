import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { elementVersion, readDeck, updateElement } from "../src/shared/deck";
import {
  acceptProposal,
  addProposal,
  getProposal,
  listProposals,
} from "../src/shared/proposals";
import { listDecks } from "../src/server/mcp";
import { createSync } from "../src/server/sync";
import { CLAUDE, connectAgent, startMcpOnly, until } from "./helpers";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startSync(dataDir: string) {
  const sync = createSync(dataDir);
  const server = createServer();
  sync.attach(server);
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    sync.hocuspocus.closeConnections();
    sync.hocuspocus.flushPendingStores();
    // Saving and unloading finish on timers after the flush; wait for them so
    // none outlive the test.
    await until(() => sync.hocuspocus.getDocumentsCount() === 0);
    await new Promise((resolve) => server.close(resolve));
  };
  cleanups.push(stop);
  return { sync, url: `ws://127.0.0.1:${port}/collab`, stop };
}

async function openEditor(url: string, deck = "demo") {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url, name: deck, document: doc });
  cleanups.push(() => provider.destroy());
  await new Promise<void>((resolve) => provider.on("synced", () => resolve()));
  return { doc, provider };
}

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "redline-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("live sync", () => {
  it("shows one editor's change in another", async () => {
    const { url } = await startSync(tempDir());
    const { doc: a } = await openEditor(url);
    const { doc: b } = await openEditor(url);
    const title = readDeck(a).slides[0].elements[0];
    expect(readDeck(b).slides[0].elements[0].text).toBe(title.text);

    updateElement(a, title.id, { text: "Changed in A" });
    await until(
      () => readDeck(b).slides[0].elements[0].text === "Changed in A",
    );
  });

  it("delivers an agent's proposal to open editors without changing the deck", async () => {
    const { sync, url } = await startSync(tempDir());
    const { doc: editor } = await openEditor(url);
    const before = JSON.stringify(readDeck(editor));

    await sync.decks.withDeck("demo", (doc) =>
      addProposal(doc, { name: "Claude", color: "#f97316" }, "Add slide", {
        kind: "addSlide",
      }),
    );
    await until(() => listProposals(editor).length === 1);
    expect(JSON.stringify(readDeck(editor))).toBe(before);
  });

  it("holds the later of two accepts of the same box made at once", async () => {
    const { sync, url } = await startSync(tempDir());
    const { doc: a } = await openEditor(url);
    const { doc: b } = await openEditor(url);
    const [p, q] = await sync.decks.withDeck("demo", (doc) => {
      const box = readDeck(doc).slides[0].elements[0];
      const edit = (changes: { text: string; color?: string }) =>
        addProposal(doc, { name: "Claude", color: "#f97316" }, changes.text, {
          kind: "updateElement",
          elementId: box.id,
          baseVersion: elementVersion(box),
          changes,
        }).id;
      return [edit({ text: "(A)" }), edit({ text: "(B)", color: "#b91c1c" })];
    });
    await until(() => listProposals(b).length === 2);
    // Both in the same tick, so neither sees the other's before deciding.
    expect(acceptProposal(a, p, "Alex").ok).toBe(true);
    expect(acceptProposal(b, q, "Jordan").ok).toBe(true);
    const state = (doc: Y.Doc) =>
      JSON.stringify([
        getProposal(doc, p)?.status,
        getProposal(doc, q)?.status,
        readDeck(doc),
      ]);
    await until(() => state(a) === state(b));
    expect(
      [getProposal(a, p)?.status, getProposal(a, q)?.status].sort(),
    ).toEqual(["accepted", "pending"]);
    const box = readDeck(a).slides[0].elements[0];
    const won = getProposal(a, p)?.status === "accepted" ? "(A)" : "(B)";
    expect(box.text).toBe(won);
    expect(box.color === "#b91c1c").toBe(won === "(B)");
  });

  it("keeps a deck after the server restarts", async () => {
    const dir = tempDir();
    const first = await startSync(dir);
    const { doc: editor, provider } = await openEditor(first.url);
    const title = readDeck(editor).slides[0].elements[0];
    updateElement(editor, title.id, { text: "Saved" });
    await until(() => !provider.hasUnsyncedChanges);
    provider.destroy();
    await first.stop();
    // The store hook is async, so wait for the file itself before reading it.
    const file = join(dir, "decks", "demo.ydoc");
    await until(() => {
      if (!existsSync(file)) return false;
      const saved = new Y.Doc();
      Y.applyUpdate(saved, readFileSync(file));
      return readDeck(saved).slides[0].elements[0].text === "Saved";
    });

    const second = await startSync(dir);
    const text = await second.sync.decks.withDeck(
      "demo",
      (doc) => readDeck(doc).slides[0].elements[0].text,
    );
    expect(text).toBe("Saved");
  });

  it("saves a deck an agent changes, and leaves one it only reads alone", async () => {
    const dir = tempDir();
    const { sync, url } = await startSync(dir);
    const file = join(dir, "decks", "demo.ydoc");
    const { doc: editor, provider } = await openEditor(url);
    updateElement(editor, readDeck(editor).slides[0].elements[0].id, {
      text: "Saved",
    });
    await until(() => !provider.hasUnsyncedChanges);
    provider.destroy();
    await until(() => existsSync(file));
    const long = new Date("2020-01-01");
    utimesSync(file, long, long);

    await sync.decks.withDeck("demo", (doc) => readDeck(doc));
    await sync.decks.withDeck("demo", (doc) => readDeck(doc));
    expect(statSync(file).mtimeMs).toBe(long.getTime());

    await sync.decks.withDeck("demo", (doc) =>
      addProposal(doc, CLAUDE, "Hi", { kind: "addSlide" }),
    );
    await until(() => statSync(file).mtimeMs !== long.getTime());
    const saved = new Y.Doc();
    Y.applyUpdate(saved, readFileSync(file));
    expect(listProposals(saved)).toHaveLength(1);
  });

  it("refuses deck names that aren't plain ids", async () => {
    const { sync } = await startSync(tempDir());
    await expect(sync.decks.withDeck("../evil", () => null)).rejects.toThrow();
  });
});

describe("decks agents can reach", () => {
  it("doesn't create a deck for an id nobody has opened", async () => {
    const dir = tempDir();
    const { sync } = await startSync(dir);
    const { url, close } = await startMcpOnly(sync.decks);
    cleanups.push(close);

    const agent = await connectAgent(url);
    cleanups.push(() => agent.close());
    const result = await agent.callTool({
      name: "read_deck",
      arguments: { deck: "ghost" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("no deck called");
    expect(existsSync(join(dir, "decks", "ghost.ydoc"))).toBe(false);
    await expect(sync.decks.withDeck("ghost", () => null)).rejects.toThrow();
  });

  it("makes a named deck, and lists decks with who has each open, the one changed last first", async () => {
    const { sync, url } = await startSync(tempDir());
    const later = () => new Promise((r) => setTimeout(r, 20));
    expect(sync.createDeck("Q3 Review!")).toBe("q3-review");
    await later();
    expect(sync.createDeck("Q3 review")).toBe("q3-review-2");
    const made = await sync.decks.withDeck("q3-review", readDeck);
    expect(made.slides).toHaveLength(1);
    expect(made.slides[0].elements).toEqual([]);

    await later();
    const { provider } = await openEditor(url);
    provider.setAwarenessField("user", { name: "Riley", color: "#2563eb" });
    await until(() => sync.decks.people("demo").length > 0);

    const found = await listDecks(sync.decks);
    expect(found.map((d) => [d.deck, d.title, d.people])).toEqual([
      ["demo", "demo", ["Riley"]],
      ["q3-review-2", "Q3 review", []],
      ["q3-review", "Q3 Review!", []],
    ]);
  });

  it("finds the deck an agent means by id, title or who's in it, and won't guess", async () => {
    const { sync, url } = await startSync(tempDir());
    sync.createDeck("Board Update");
    sync.createDeck("Q3 Review");
    const { provider } = await openEditor(url);
    provider.setAwarenessField("user", { name: "Riley", color: "#2563eb" });
    await until(() => sync.decks.people("demo").length > 0);
    const { url: mcpUrl, close } = await startMcpOnly(sync.decks);
    cleanups.push(close);
    const agent = await connectAgent(mcpUrl);
    cleanups.push(() => agent.close());
    const read = async (args: Record<string, unknown>) => {
      const result = await agent.callTool({
        name: "read_deck",
        arguments: args,
      });
      const text = (result.content as { text: string }[])[0].text;
      return result.isError
        ? text
        : (JSON.parse(text) as { deck: string }).deck;
    };

    expect(await read({ deck: "q3-review" })).toBe("q3-review");
    expect(await read({ deck: " board UPDATE " })).toBe("board-update");
    // Left out, it's the one deck a person has open.
    expect(await read({})).toBe("demo");
    expect(await read({ deck: "q3-reveiw" })).toContain(
      'Did you mean "Q3 Review" (id q3-review)?',
    );
    expect(await read({ deck: "Q3 Reveiw" })).toContain(
      'Did you mean "Q3 Review" (id q3-review)?',
    );

    sync.createDeck("Q3 Review");
    expect(await read({ deck: "q3 review" })).toContain(
      '2 decks are called "q3 review"',
    );

    // With nobody in any deck, there's no one deck to pick.
    provider.destroy();
    await until(() => sync.decks.people("demo").length === 0);
    const refused = await read({});
    expect(refused).toContain("Say which deck");
    expect(refused).toContain('"Board Update" (id board-update)');
  });
});
