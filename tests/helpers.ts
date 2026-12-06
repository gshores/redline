import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import express from "express";
import type { AddressInfo } from "node:net";
import * as Y from "yjs";
import { type DeckSource, mcpRouter } from "../src/server/mcp";
import type { AgentToken } from "../src/server/tokens";
import type { AgentLook } from "../src/shared/presence";
import { seedDemoDeck } from "../src/shared/seed";

export const CLAUDE: AgentToken = {
  token: "rl_test_claude",
  name: "Claude",
  color: "#f97316",
};

export const SAM: AgentToken = {
  token: "rl_test_sam",
  name: "Claude (Sam)",
  color: "#a855f7",
};

export interface Shown {
  deckId: string;
  agent: string;
  look: AgentLook;
}

export function memoryDecks(): DeckSource & {
  docs: Map<string, Y.Doc>;
  shown: Shown[];
} {
  const docs = new Map<string, Y.Doc>();
  const shown: Shown[] = [];
  return {
    docs,
    shown,
    showAgent(deckId, agent, look) {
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
export async function startMcpOnly(decks: DeckSource) {
  const app = express();
  app.use(mcpRouter(() => [CLAUDE, SAM], decks));
  const server = app.listen(0);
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
