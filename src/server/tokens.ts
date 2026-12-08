import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import express from "express";
import type { AgentInfo, AgentLook } from "../shared/presence";
import type { Agent } from "../shared/proposals";
import { writeFileAtomically } from "./files";
import { mcpAddCommand } from "./hosting";

// Only a hash of each token is kept, so the file alone can't sign anyone in.
// The token itself is shown once, when it's made.
export interface AgentToken extends Agent {
  id: string;
  hash: string;
  createdAt: number;
  // Saved at most once every LAST_USED_SAVE_MS, so it can be that much behind.
  lastUsedAt?: number;
}

// Often enough to tell a token in use from one nobody uses, without writing
// the file on every tool call.
export const LAST_USED_SAVE_MS = 60_000;

// Enough for a class or a team, and a stop to anyone making them by the
// thousand.
export const MAX_TOKENS = 50;

const AGENT_COLORS = ["#f97316", "#a855f7", "#14b8a6", "#ec4899", "#eab308"];

// So agents on a deck at once can be told apart: after a revoke, the next
// token takes the color that's free rather than one still in use.
function leastUsedColor(tokens: AgentToken[]) {
  const uses = (color: string) =>
    tokens.filter((t) => t.color === color).length;
  return AGENT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function readTokens(file: string): AgentToken[] {
  if (!existsSync(file)) return [];
  const saved = JSON.parse(readFileSync(file, "utf8")) as (AgentToken & {
    token?: string;
  })[];
  // Files from before tokens were hashed hold the tokens themselves.
  if (!saved.some((t) => t.token !== undefined)) return uniquelyNamed(saved);
  const tokens = saved.map(({ token, ...t }) =>
    token === undefined
      ? t
      : { ...t, id: newTokenId(), hash: hashToken(token), createdAt: 0 },
  );
  writeTokens(file, tokens);
  return uniquelyNamed(tokens);
}

// Proposals, requests and the Agents panel tell agents apart by name, so two
// tokens both called "Claude" could revise and claim each other's work. A
// later token with a name already taken reads as "Claude 2", and so on.
function uniquelyNamed(tokens: AgentToken[]) {
  const taken = new Set<string>();
  return tokens.map((t) => {
    const name = freeName(t.name, taken);
    taken.add(name);
    return name === t.name ? t : { ...t, name };
  });
}

function freeName(name: string, taken: Set<string>) {
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} ${n}`)) n++;
  return `${name} ${n}`;
}

// Proposals and requests stay in decks after their token is revoked, and
// say whose they are by name alone. So a revoked token's name is never given
// out again: a new token by that name would take over its work.
function retiredFile(tokensFile: string) {
  return join(dirname(tokensFile), "retired-names.json");
}

function retiredNames(tokensFile: string): Set<string> {
  const file = retiredFile(tokensFile);
  return new Set(
    existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as string[])
      : [],
  );
}

export function nameRetired(tokensFile: string, name: string) {
  return retiredNames(tokensFile).has(name);
}

export function retiredMessage(name: string) {
  return `"${name}" was the name of a token that was revoked, and its suggestions in decks still go by it. Pick another name.`;
}

function writeTokens(file: string, tokens: AgentToken[]) {
  mkdirSync(dirname(file), { recursive: true });
  // Written often, to note when each token was last used, and a broken file
  // would lock every agent out.
  writeFileAtomically(file, JSON.stringify(tokens, null, 2));
}

function newTokenId() {
  return randomBytes(6).toString("hex");
}

// The name an agent's suggestions show under, from whatever a person typed.
export function agentName(typed: unknown, fallback: string) {
  return (
    String(typed ?? "")
      .trim()
      .slice(0, 40) || fallback
  );
}

// Returns the token itself alongside what's saved, or null when there are
// already MAX_TOKENS or the name was a revoked token's.
export function addToken(
  file: string,
  name: string,
): { token: string; saved: AgentToken } | null {
  const tokens = readTokens(file);
  const retired = retiredNames(file);
  if (tokens.length >= MAX_TOKENS || retired.has(name)) return null;
  const token = `rl_${randomBytes(24).toString("base64url")}`;
  const saved: AgentToken = {
    id: newTokenId(),
    name: freeName(name, new Set([...tokens.map((t) => t.name), ...retired])),
    color: leastUsedColor(tokens),
    hash: hashToken(token),
    createdAt: Date.now(),
  };
  writeTokens(file, [...tokens, saved]);
  return { token, saved };
}

export function removeToken(file: string, id: string): boolean {
  const tokens = readTokens(file);
  const gone = tokens.find((t) => t.id === id);
  if (!gone) return false;
  // Retired first, so a failed write can't free a name that has work left.
  const retired = retiredNames(file).add(gone.name);
  writeFileAtomically(retiredFile(file), JSON.stringify([...retired]));
  writeTokens(
    file,
    tokens.filter((t) => t !== gone),
  );
  return true;
}

// The agent alone is what goes into the deck with its proposals; the token's
// id stays on the server.
export function findAgent(
  tokens: AgentToken[],
  authorization: string | undefined,
): { tokenId: string; agent: Agent } | null {
  const given = authorization?.match(/^Bearer (.+)$/i)?.[1]?.trim();
  if (!given) return null;
  const hash = Buffer.from(hashToken(given));
  for (const { hash: expected, id, name, color } of tokens) {
    const saved = Buffer.from(expected);
    if (saved.length === hash.length && timingSafeEqual(saved, hash))
      return { tokenId: id, agent: { name, color } };
  }
  return null;
}

// Called on every request an agent makes, and with the deck and what it is
// doing when it looks at one.
export type NoteUse = (
  tokenId: string,
  deckId?: string,
  look?: AgentLook,
) => void;

interface LastSeen {
  at: number;
  deckId?: string;
  look?: AgentLook;
}

// Remembers when each token was last used, and where. Only the time is saved,
// to the tokens file, so a restart still knows which tokens nobody uses.
export function createLastUsed(file: string) {
  const seen = new Map<string, LastSeen>();
  const savedAt = new Map<string, number>();

  const note: NoteUse = (tokenId, deckId, look) => {
    const at = Date.now();
    seen.set(
      tokenId,
      deckId ? { at, deckId, look } : { ...seen.get(tokenId), at },
    );
    if (at - (savedAt.get(tokenId) ?? -Infinity) < LAST_USED_SAVE_MS) return;
    savedAt.set(tokenId, at);
    const tokens = readTokens(file);
    if (tokens.some((t) => t.id === tokenId))
      writeTokens(
        file,
        tokens.map((t) => (t.id === tokenId ? { ...t, lastUsedAt: at } : t)),
      );
  };

  const info = (token: AgentToken): AgentInfo => {
    const last = seen.get(token.id);
    return {
      id: token.id,
      name: token.name,
      color: token.color,
      createdAt: token.createdAt,
      lastUsedAt: last?.at ?? token.lastUsedAt ?? null,
      deckId: last?.deckId ?? null,
      look: last?.look ?? null,
    };
  };

  return { note, info };
}

// For people in the editor: make a token for their own Claude, see who has
// one and when it was last used, and revoke one. Revoking takes effect on the
// agent's next request; onRevoke hears of it at once.
export function tokenRouter(
  file: string,
  origin: string,
  lastUsed = createLastUsed(file),
  onRevoke: (tokenId: string) => void = () => {},
): express.Router {
  const router = express.Router();
  router.get("/api/tokens", (_req, res) => {
    res.json(readTokens(file).map(lastUsed.info));
  });
  router.post("/api/tokens", express.json(), (req, res) => {
    // Another site's page can send a form or plain text without asking
    // first, but not JSON, so this holds even where there's no passcode.
    if (!req.is("application/json")) {
      res.status(415).json({ error: "Send the name as JSON." });
      return;
    }
    const name = agentName(req.body?.name, "Claude");
    if (nameRetired(file, name)) {
      res.status(409).json({ error: retiredMessage(name) });
      return;
    }
    const added = addToken(file, name);
    if (!added) {
      res.status(409).json({
        error: `There are already ${MAX_TOKENS} tokens. Revoke one first.`,
      });
      return;
    }
    res.json({
      name: added.saved.name,
      command: mcpAddCommand(origin, added.token),
    });
  });
  router.delete("/api/tokens/:id", (req, res) => {
    const removed = removeToken(file, req.params.id);
    if (removed) onRevoke(req.params.id);
    res.status(removed ? 204 : 404).end();
  });
  return router;
}
