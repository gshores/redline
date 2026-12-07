import express from "express";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  addToken,
  findAgent,
  hashToken,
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

  it("keeps only a hash of each token on disk", () => {
    const file = newFile();
    const { token, saved } = addToken(file, "Claude")!;
    const onDisk = readFileSync(file, "utf8");
    expect(onDisk).not.toContain(token);
    expect(saved.hash).toBe(hashToken(token));
    expect(findAgent(readTokens(file), `Bearer ${token}`)?.name).toBe("Claude");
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
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}`)).toEqual({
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
    expect(findAgent(readTokens(file), `Bearer ${b.token}`)?.name).toBe("B");
  });

  it("finds the agent only for its exact token", () => {
    const tokens = saved(CLAUDE, SAM);
    const claude = { name: CLAUDE.name, color: CLAUDE.color };
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}`)).toEqual(claude);
    expect(findAgent(tokens, `Bearer ${SAM.token}`)?.name).toBe(SAM.name);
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

describe("the token API in the editor", () => {
  async function start() {
    const file = newFile();
    const app = express();
    app.use(tokenRouter(file, "https://redline.example.com"));
    const server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { file, base, close: () => server.close() };
  }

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
