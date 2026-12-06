import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addToken, findAgent, readTokens } from "../src/server/tokens";
import { CLAUDE, SAM } from "./helpers";

// Never the real data/ folder: it holds real tokens.
const dir = mkdtempSync(join(tmpdir(), "redline-tokens-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("agent tokens", () => {
  it("reads no tokens from a file that isn't there", () => {
    expect(readTokens(join(dir, "missing.json"))).toEqual([]);
  });

  it("adds tokens with fresh secrets and colors that cycle", () => {
    const file = join(dir, "new", "tokens.json");
    const added = Array.from({ length: 6 }, (_, i) =>
      addToken(file, `Agent ${i}`),
    );
    expect(readTokens(file)).toEqual(added);
    expect(added.map((t) => t.name)).toEqual([
      "Agent 0",
      "Agent 1",
      "Agent 2",
      "Agent 3",
      "Agent 4",
      "Agent 5",
    ]);
    for (const { token } of added) expect(token).toMatch(/^rl_[\w-]{32}$/);
    expect(new Set(added.map((t) => t.token)).size).toBe(6);
    expect(new Set(added.slice(0, 5).map((t) => t.color)).size).toBe(5);
    expect(added[5].color).toBe(added[0].color);
  });

  it("finds the agent only for an exact bearer token", () => {
    const tokens = [CLAUDE, SAM];
    const claude = { name: CLAUDE.name, color: CLAUDE.color };
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}`)).toEqual(claude);
    expect(findAgent(tokens, `Bearer ${SAM.token}`)?.name).toBe(SAM.name);
    // Header values can carry trailing whitespace; the token itself can't.
    expect(findAgent(tokens, `Bearer ${CLAUDE.token}  `)).toEqual(claude);

    expect(findAgent(tokens, `bearer ${CLAUDE.token}`)).toBeNull();
    expect(findAgent(tokens, `Bearer ${CLAUDE.token.slice(0, -1)}`)).toBeNull();
    expect(findAgent(tokens, CLAUDE.token)).toBeNull();
    expect(findAgent(tokens, "Bearer ")).toBeNull();
    expect(findAgent(tokens, undefined)).toBeNull();
    expect(findAgent([], `Bearer ${CLAUDE.token}`)).toBeNull();
  });
});
