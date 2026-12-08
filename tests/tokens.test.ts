import express from "express";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  addToken,
  createLastUsed,
  findAgent,
  hashToken,
  LAST_USED_SAVE_MS,
  MAX_TOKENS,
  readTokens,
  removeToken,
  tokenRouter,
} from "../src/server/tokens";
import { CLAUDE, SAM, saved } from "./helpers";

// Never the real data/ folder: it holds real tokens.
const dir = mkdtempSync(join(tmpdir(), "redline-tokens-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let files = 0;
const newFile = () => join(dir, `${++files}`, "tokens.json");

describe("agent tokens", () => {
  it("reads no tokens from a file that isn't there", () => {
    expect(readTokens(join(dir, "missing.json"))).toEqual([]);
  });

  it("adds tokens with fresh secrets and colors that cycle", () => {
    const file = newFile();
    const added = Array.from({ length: 6 }, (_, i) =>
      addToken(file, `Agent ${i}`),
    ).map((a) => a!);
    expect(readTokens(file)).toEqual(added.map((a) => a.saved));
    for (const { token } of added) expect(token).toMatch(/^rl_[\w-]{32}$/);
    expect(new Set(added.map((a) => a.token)).size).toBe(6);
    const colors = added.map((a) => a.saved.color);
    expect(new Set(colors.slice(0, 5)).size).toBe(5);
    expect(colors[5]).toBe(colors[0]);
  });

  it("gives a new token a color no other token has, when one is free", () => {
    const file = newFile();
    const added = Array.from({ length: 5 }, (_, i) =>
      addToken(file, `Agent ${i}`),
    ).map((a) => a!.saved);
    removeToken(file, added[1].id);
    expect(addToken(file, "Next")!.saved.color).toBe(added[1].color);
  });

  it("keeps only a hash of each token on disk", () => {
    const file = newFile();
    const { token, saved } = addToken(file, "Claude")!;
    const onDisk = readFileSync(file, "utf8");
    expect(onDisk).not.toContain(token);
    expect(saved.hash).toBe(hashToken(token));
    expect(findAgent(readTokens(file), `Bearer ${token}`)?.agent.name).toBe(
      "Claude",
    );
    // Written whole and renamed into place, with nothing left beside it.
    expect(readdirSync(dirname(file))).toEqual(["tokens.json"]);
  });

  it("hashes the tokens in a file from before they were hashed", () => {
    const file = newFile();
    addToken(file, "x");
    writeFileSync(
      file,
      JSON.stringify([{ token: CLAUDE.token, name: "Claude", color: "#000" }]),
    );
    const tokens = readTokens(file);
    expect(readFileSync(file, "utf8")).not.toContain(CLAUDE.token);
    expect(tokens).toHaveLength(1);
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}`)?.agent).toEqual({
      name: "Claude",
      color: "#000",
    });
    expect(readTokens(file)).toEqual(tokens);
  });

  it("stops making tokens at the limit until one is revoked", () => {
    const file = newFile();
    const added = Array.from({ length: MAX_TOKENS }, (_, i) =>
      addToken(file, `Agent ${i}`),
    );
    expect(added.every(Boolean)).toBe(true);
    expect(addToken(file, "One too many")).toBeNull();
    expect(removeToken(file, added[0]!.saved.id)).toBe(true);
    expect(addToken(file, "Now there's room")).not.toBeNull();
  });

  it("signs nobody in with a revoked token", () => {
    const file = newFile();
    const a = addToken(file, "A")!;
    const b = addToken(file, "B")!;
    expect(removeToken(file, a.saved.id)).toBe(true);
    expect(removeToken(file, a.saved.id)).toBe(false);
    expect(findAgent(readTokens(file), `Bearer ${a.token}`)).toBeNull();
    expect(findAgent(readTokens(file), `Bearer ${b.token}`)?.agent.name).toBe(
      "B",
    );
  });

  it("gives two tokens with one name different names", () => {
    // Saved before names were kept apart: both "Claude".
    const file = newFile();
    const [a, b] = saved(CLAUDE, { ...SAM, name: CLAUDE.name });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([a, b]));
    expect(readTokens(file).map((t) => t.name)).toEqual(["Claude", "Claude 2"]);
    expect(findAgent(readTokens(file), `Bearer ${SAM.token}`)?.agent.name).toBe(
      "Claude 2",
    );
    // New ones get a free name too, and the first keeps its own.
    expect(addToken(file, "Claude")!.saved.name).toBe("Claude 3");
    expect(addToken(file, "Sam")!.saved.name).toBe("Sam");
    expect(
      findAgent(readTokens(file), `Bearer ${CLAUDE.token}`)?.agent.name,
    ).toBe("Claude");
  });

  it("never gives a revoked token's name to a new one", () => {
    const file = newFile();
    const sam = addToken(file, "Sam")!;
    const claude = addToken(file, "Claude")!;
    const second = addToken(file, "Claude")!;
    expect(second.saved.name).toBe("Claude 2");
    removeToken(file, sam.saved.id);
    removeToken(file, second.saved.id);
    // Its proposals still go by that name, so a new token would own them.
    expect(addToken(file, "Sam")).toBeNull();
    expect(addToken(file, "Claude 2")).toBeNull();
    // A taken name gets the next number that was never used.
    expect(addToken(file, "Claude")!.saved.name).toBe("Claude 3");
    expect(addToken(file, "Sam's Claude")!.saved.name).toBe("Sam's Claude");
    expect(readTokens(file).map((t) => t.name)).toEqual([
      "Claude",
      "Claude 3",
      "Sam's Claude",
    ]);
    expect(claude.saved.name).toBe("Claude");
  });

  it("finds the agent only for its exact token", () => {
    const tokens = saved(CLAUDE, SAM);
    const claude = {
      tokenId: tokens[0].id,
      agent: { name: CLAUDE.name, color: CLAUDE.color },
    };
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}`)).toEqual(claude);
    expect(findAgent(tokens, `Bearer ${SAM.token}`)?.agent.name).toBe(SAM.name);
    // Header values can carry trailing whitespace; the token itself can't.
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}  `)).toEqual(claude);
    // The scheme's case doesn't matter in HTTP; some apps send "bearer".
    expect(findAgent(tokens, `bearer ${CLAUDE.token}`)).toEqual(claude);

    expect(findAgent(tokens, `Bearer ${CLAUDE.token.slice(0, -1)}`)).toBeNull();
    expect(findAgent(tokens, CLAUDE.token)).toBeNull();
    // The hash is no good as a token.
    expect(findAgent(tokens, `Bearer ${tokens[0].hash}`)).toBeNull();
    expect(findAgent(tokens, "Bearer ")).toBeNull();
    expect(findAgent(tokens, undefined)).toBeNull();
    expect(findAgent([], `Bearer ${CLAUDE.token}`)).toBeNull();
  });
});

describe("when each token was last used", () => {
  afterEach(() => vi.useRealTimers());

  it("remembers every use, and saves the time at most once a minute", () => {
    vi.useFakeTimers();
    const file = newFile();
    const { saved } = addToken(file, "Claude")!;
    const unused = addToken(file, "Unused")!.saved;
    const lastUsed = createLastUsed(file);
    const saves = () => readTokens(file).find((t) => t.id === saved.id);
    expect(lastUsed.info(readTokens(file)[0])).toEqual({
      id: saved.id,
      name: "Claude",
      color: saved.color,
      createdAt: saved.createdAt,
      lastUsedAt: null,
      deckId: null,
      look: null,
    });

    const first = Date.now();
    lastUsed.note(saved.id);
    expect(saves()?.lastUsedAt).toBe(first);

    vi.advanceTimersByTime(LAST_USED_SAVE_MS - 1);
    lastUsed.note(saved.id, "trip", { activity: "reading", slideId: "s2" });
    // Known at once, but not written yet.
    expect(saves()?.lastUsedAt).toBe(first);
    expect(lastUsed.info(saves()!)).toMatchObject({
      lastUsedAt: Date.now(),
      deckId: "trip",
      look: { activity: "reading", slideId: "s2" },
    });

    // A use outside a deck keeps where it last looked.
    vi.advanceTimersByTime(1);
    lastUsed.note(saved.id);
    expect(saves()?.lastUsedAt).toBe(Date.now());
    expect(lastUsed.info(saves()!)).toMatchObject({
      lastUsedAt: Date.now(),
      deckId: "trip",
    });

    // Others are untouched, and a restart still knows the saved time.
    expect(readTokens(file).find((t) => t.id === unused.id)).toEqual(unused);
    expect(createLastUsed(file).info(saves()!)).toMatchObject({
      lastUsedAt: Date.now(),
      deckId: null,
      look: null,
    });
  });

  it("doesn't bring back a token revoked while it was in use", () => {
    const file = newFile();
    const { saved } = addToken(file, "Claude")!;
    const lastUsed = createLastUsed(file);
    removeToken(file, saved.id);
    lastUsed.note(saved.id);
    expect(readTokens(file)).toEqual([]);
  });
});

describe("the token API in the editor", () => {
  async function start(file = newFile(), lastUsed = createLastUsed(file)) {
    const app = express();
    app.use(tokenRouter(file, "https://redline.example.com", lastUsed));
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { file, base, close: () => server.close() };
  }

  it("lists when each agent was last used and what it was doing", async () => {
    const file = newFile();
    const used = addToken(file, "Used")!.saved;
    const never = addToken(file, "Never")!.saved;
    const lastUsed = createLastUsed(file);
    lastUsed.note(used.id, "trip", { activity: "listening" });
    const { base, close } = await start(file, lastUsed);
    try {
      const listed = await (await fetch(`${base}/api/tokens`)).json();
      expect(listed).toEqual([
        {
          id: used.id,
          name: "Used",
          color: used.color,
          createdAt: used.createdAt,
          lastUsedAt: expect.any(Number),
          deckId: "trip",
          look: { activity: "listening" },
        },
        {
          id: never.id,
          name: "Never",
          color: never.color,
          createdAt: never.createdAt,
          lastUsedAt: null,
          deckId: null,
          look: null,
        },
      ]);
    } finally {
      close();
    }
  });

  it("makes, lists and revokes tokens without ever listing a secret", async () => {
    const { file, base, close } = await start();
    try {
      const made = await fetch(`${base}/api/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Jordan's Claude" }),
      });
      const { command } = (await made.json()) as { command: string };
      expect(command).toMatch(
        /^claude mcp add --transport http redline https:\/\/redline\.example\.com\/mcp --header "Authorization: Bearer rl_/,
      );
      const token = command.match(/Bearer (rl_[\w-]+)/)![1];

      const listed = await (await fetch(`${base}/api/tokens`)).text();
      expect(listed).not.toContain(token);
      expect(listed).not.toContain(hashToken(token));
      const [entry] = JSON.parse(listed) as { id: string; name: string }[];
      expect(entry.name).toBe("Jordan's Claude");

      const revoked = await fetch(`${base}/api/tokens/${entry.id}`, {
        method: "DELETE",
      });
      expect(revoked.status).toBe(204);
      expect(findAgent(readTokens(file), `Bearer ${token}`)).toBeNull();
      const again = await fetch(`${base}/api/tokens/${entry.id}`, {
        method: "DELETE",
      });
      expect(again.status).toBe(404);

      const reused = await fetch(`${base}/api/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Jordan's Claude" }),
      });
      expect(reused.status).toBe(409);
      expect(await reused.json()).toEqual({
        error: `"Jordan's Claude" was the name of a token that was revoked, and its suggestions in decks still go by it. Pick another name.`,
      });
    } finally {
      close();
    }
  });

  it("says so when there are too many tokens", async () => {
    const { file, base, close } = await start();
    try {
      for (let i = 0; i < MAX_TOKENS; i++) addToken(file, `Agent ${i}`);
      const res = await fetch(`${base}/api/tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: `There are already ${MAX_TOKENS} tokens. Revoke one first.`,
      });
    } finally {
      close();
    }
  });
});
