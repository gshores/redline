import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Agent } from "../shared/proposals";

export interface AgentToken extends Agent {
  token: string;
}

const AGENT_COLORS = ["#f97316", "#a855f7", "#14b8a6", "#ec4899", "#eab308"];

export function readTokens(file: string): AgentToken[] {
  if (!existsSync(file)) return [];
  return JSON.parse(readFileSync(file, "utf8")) as AgentToken[];
}

export function addToken(file: string, name: string): AgentToken {
  const tokens = readTokens(file);
  const token: AgentToken = {
    token: `rl_${randomBytes(24).toString("base64url")}`,
    name,
    color: AGENT_COLORS[tokens.length % AGENT_COLORS.length],
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([...tokens, token], null, 2));
  return token;
}

export function findAgent(
  tokens: AgentToken[],
  authorization: string | undefined,
): Agent | null {
  const given = Buffer.from(
    authorization?.match(/^Bearer (.+)$/)?.[1]?.trim() ?? "",
  );
  for (const { token, name, color } of tokens) {
    const expected = Buffer.from(token);
    if (given.length === expected.length && timingSafeEqual(given, expected))
      return { name, color };
  }
  return null;
}
