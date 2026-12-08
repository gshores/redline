import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import * as Y from "yjs";
import { type DeckSource, mcpRouter } from "../src/server/mcp";
import { type AgentToken, hashToken } from "../src/server/tokens";
import type { AgentLook } from "../src/shared/presence";
import { seedDemoDeck } from "../src/shared/seed";

// Agents as their tokens; the server only keeps a hash of each (see saved).
export const CLAUDE = {
  token: "rl_test_claude",
  name: "Claude",
  color: "#f97316",
};

export const SAM = {
  token: "rl_test_sam",
  name: "Claude (Sam)",
  color: "#a855f7",
};

export function saved(...agents: (typeof CLAUDE)[]): AgentToken[] {
  return agents.map(({ token, name, color }) => ({
    id: name,
    name,
    color,
    hash: hashToken(token),
    createdAt: 0,
  }));
}

interface Shown {
  deckId: string;
  agent: string;
  look: AgentLook;
}

// Decks in memory, starting with "demo", which a person has open, so tools
// that leave out `deck` use it. `open` says who has each deck open. Unlike
// real ones, any deck with a plain id can be opened, and is made then.
export function memoryDecks(): DeckSource & {
  docs: Map<string, Y.Doc>;
  shown: Shown[];
  open: Map<string, string[]>;
} {
  const demo = new Y.Doc();
  seedDemoDeck(demo);
  const docs = new Map([["demo", demo]]);
  const shown: Shown[] = [];
  const open = new Map([["demo", ["Pat"]]]);
  return {
    docs,
    shown,
    open,
    deckIds() {
      return [...docs.keys()].sort();
    },
    has(deckId) {
      return /^[a-z0-9-]{1,64}$/.test(deckId);
    },
    people(deckId) {
      return open.get(deckId) ?? [];
    },
    changedAt() {
      return 0;
    },
    showAgent(deckId, _tokenId, agent, look) {
      shown.push({ deckId, agent: agent.name, look });
    },
    async withDeck(deckId, fn) {
      let doc = docs.get(deckId);
      if (!doc) {
        doc = new Y.Doc();
        seedDemoDeck(doc);
        docs.set(deckId, doc);
      }
      return fn(doc);
    },
  };
}

// Just the MCP endpoint on a random port, with no sync server or editor.
export async function startMcpOnly(
  decks: DeckSource,
  tokens = () => saved(CLAUDE, SAM),
) {
  const app = express();
  app.use(mcpRouter(tokens, decks));
  const server = app.listen(0);
  // Like the real server, so a slow test doesn't drop an agent's connection.
  server.keepAliveTimeout = 65_000;
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  return { url, close: () => new Promise((r) => server.close(r)) };
}

export async function connectAgent(url: string, token = CLAUDE.token) {
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

export async function callJson<T = unknown>(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  if (result.isError) throw new Error(content[0]?.text);
  return JSON.parse(content[0].text) as T;
}

// Waits up to 10 s for something that arrives over the network.
export async function until(check: () => boolean) {
  for (let i = 0; i < 1000 && !check(); i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
}
