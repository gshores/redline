import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import express from "express";
import type { Agent } from "../shared/proposals";
import { mcpAddCommand } from "./hosting";

// Only a hash of each token is kept, so the file alone can't sign anyone in.
// The token itself is shown once, when it's made.
export interface AgentToken extends Agent {
  id: string;
  hash: string;
  createdAt: number;
}

// Enough for a class or a team, and a stop to anyone making them by the
// thousand.
export const MAX_TOKENS = 50;

const AGENT_COLORS = ["#f97316", "#a855f7", "#14b8a6", "#ec4899", "#eab308"];

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readTokens(file: string): AgentToken[] {
  if (!existsSync(file)) return [];
  const saved = JSON.parse(readFileSync(file, "utf8")) as (AgentToken & {
    token?: string;
  })[];
  // Files from before tokens were hashed hold the tokens themselves.
  if (!saved.some((t) => t.token !== undefined)) return saved;
  const tokens = saved.map(({ token, ...t }) =>
    token === undefined
      ? t
      : { ...t, id: newTokenId(), hash: hashToken(token), createdAt: 0 },
  );
  writeTokens(file, tokens);
  return tokens;
}

function writeTokens(file: string, tokens: AgentToken[]) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(tokens, null, 2));
}

function newTokenId() {
  return randomBytes(6).toString("hex");
}

// Returns the token itself alongside what's saved, or null when there are
// already MAX_TOKENS.
// The name an agent's suggestions show under, from whatever a person typed.
export function agentName(typed: unknown, fallback: string) {
  return (
    String(typed ?? "")
      .trim()
      .slice(0, 40) || fallback
  );
}

export function addToken(
  file: string,
  name: string,
): { token: string; saved: AgentToken } | null {
  const tokens = readTokens(file);
  if (tokens.length >= MAX_TOKENS) return null;
  const token = `rl_${randomBytes(24).toString("base64url")}`;
  const saved: AgentToken = {
    id: newTokenId(),
    name,
    color: AGENT_COLORS[tokens.length % AGENT_COLORS.length],
    hash: hashToken(token),
    createdAt: Date.now(),
  };
  writeTokens(file, [...tokens, saved]);
  return { token, saved };
}

export function removeToken(file: string, id: string): boolean {
  const tokens = readTokens(file);
  const kept = tokens.filter((t) => t.id !== id);
  if (kept.length === tokens.length) return false;
  writeTokens(file, kept);
  return true;
}

export function findAgent(
  tokens: AgentToken[],
  authorization: string | undefined,
): Agent | null {
  const given = authorization?.match(/^Bearer (.+)$/i)?.[1]?.trim();
  if (!given) return null;
  const hash = Buffer.from(hashToken(given));
  for (const { hash: expected, name, color } of tokens) {
    const saved = Buffer.from(expected);
    if (saved.length === hash.length && timingSafeEqual(saved, hash))
      return { name, color };
  }
  return null;
}

// For people in the editor: make a token for their own Claude, see who has
// one, and revoke one. Revoking takes effect on the agent's next request.
export function tokenRouter(file: string, origin: string): express.Router {
  const router = express.Router();
  router.get("/api/tokens", (_req, res) => {
    res.json(
      readTokens(file).map(({ id, name, color, createdAt }) => ({
        id,
        name,
        color,
        createdAt,
      })),
    );
  });
  router.post("/api/tokens", express.json(), (req, res) => {
    const name = agentName(req.body?.name, "Claude");
    const added = addToken(file, name);
    if (!added) {
      res.status(409).json({
        error: `There are already ${MAX_TOKENS} tokens. Revoke one first.`,
      });
      return;
    }
    res.json({ name, command: mcpAddCommand(origin, added.token) });
  });
  router.delete("/api/tokens/:id", (req, res) => {
    res.status(removeToken(file, req.params.id) ? 204 : 404).end();
  });
  return router;
}
