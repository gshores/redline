import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import type * as Y from "yjs";
import { z } from "zod";
import { elementVersion, LINES, readDeck, SHAPES } from "../shared/deck";
import { lintDeck } from "../shared/lint";
import {
  addProposal,
  type Agent,
  listProposals,
  proposalChain,
  type ProposalOp,
  reviseProposal,
  staleReason,
} from "../shared/proposals";
import { renderSlideSvg } from "../shared/render";
import { type AgentToken, findAgent } from "./tokens";

export interface DeckSource {
  withDeck<T>(deckId: string, fn: (doc: Y.Doc) => T): Promise<T>;
}

const deckId = z
  .string()
  .regex(/^[a-z0-9-]{1,64}$/)
  .default("demo")
  .describe('Deck id, from the editor URL (?deck=...). Defaults to "demo".');

const summaryField = z
  .string()
  .min(1)
  .describe("One line telling the reviewer what this edit does and why.");

const revisesField = z
  .string()
  .optional()
  .describe(
    "When this is a revised version of one of your proposals, its id. Use it after a person rejects a proposal with a note (list_proposals with needsRevision), so the reviewer sees the versions as one chain. Revising a proposal that's still pending replaces it.",
  );

const boxFields = {
  text: z.string().optional(),
  x: z.number().optional().describe("Left edge in px; slide is 960 wide."),
  y: z.number().optional().describe("Top edge in px; slide is 540 tall."),
  w: z
    .number()
    .min(0)
    .optional()
    .describe("Width in px. Only lines can be 0 wide or tall."),
  h: z.number().min(0).optional(),
  fill: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6}|none)$/)
    .optional()
    .describe('Hex color like "#4f7cff", or "none".'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional()
    .describe('Text color, hex like "#1f2937".'),
  fontSize: z.number().positive().optional(),
  font: z
    .string()
    .min(1)
    .max(60)
    .optional()
    .describe('Font name, like "Arial" or "Georgia".'),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  align: z.enum(["left", "center", "right"]).optional(),
  valign: z
    .enum(["top", "middle", "bottom"])
    .optional()
    .describe("Where the text sits in the box, top to bottom."),
  stroke: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6}|none)$/)
    .optional()
    .describe('Border color, hex like "#111827", or "none".'),
  strokeWidth: z.number().min(0).optional().describe("Border width in px."),
  radius: z
    .number()
    .min(0)
    .optional()
    .describe("Corner radius in px, for rectangles."),
  underline: z.boolean().optional(),
  strike: z.boolean().optional().describe("Strikethrough."),
  list: z
    .enum(["none", "bullet", "number"])
    .optional()
    .describe(
      "Bullets or numbers before each paragraph (each line of `text`). Start a paragraph with tabs to put it that many levels in.",
    ),
  lineSpacing: z
    .number()
    .min(0.5)
    .max(5)
    .optional()
    .describe("1 is single spacing, 1.5 and 2 are wider."),
  rotation: z.number().min(0).lt(360).optional().describe("Degrees clockwise."),
  flipH: z.boolean().optional(),
  flipV: z
    .boolean()
    .optional()
    .describe(
      "Mirror the shape. A line runs from the top left to the bottom right of its box; flips change which way.",
    ),
  opacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("How solid the fill or picture is, 0 to 1."),
};

function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

function error(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export function createMcpServer(agent: Agent, decks: DeckSource): McpServer {
  const server = new McpServer({ name: "redline", version: "0.1.0" });

  const propose = (
    deck: string,
    text: string,
    op: ProposalOp,
    revises: string | undefined,
  ) =>
    decks.withDeck(deck, (doc) => {
      const stale = staleReason(doc, op);
      if (stale) return error(`${stale} Read the deck again and retry.`);
      let proposal;
      if (revises) {
        const revised = reviseProposal(doc, agent, revises, text, op);
        if (!revised.ok)
          return error(`Can't revise ${revises}: ${revised.reason}`);
        proposal = revised.proposal;
      } else {
        proposal = addProposal(doc, agent, text, op);
      }
      return json({
        proposalId: proposal.id,
        status: proposal.status,
        ...(revises
          ? {
              revises,
              version: proposalChain(listProposals(doc), proposal.id).length,
            }
          : {}),
        note: "Waiting for a person to accept or reject it. If they reject it with a note, list_proposals with needsRevision shows it.",
      });
    });

  server.registerTool(
    "read_deck",
    {
      description:
        "Read every slide and box in a deck, or just one slide. Each box has a `version`; pass it as `baseVersion` when you propose changing or deleting that box, so edits to a box someone changed since are held instead of overwriting them. Slides are 960x540 px.",
      inputSchema: {
        deck: deckId,
        slide: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "Read only this slide (numbered from 1). Leave out for all.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, slide }) =>
      decks.withDeck(deck, (doc) => {
        const { slides } = readDeck(doc);
        if (slide !== undefined && !slides[slide - 1])
          return error(`There is no slide ${slide}.`);
        return json({
          slideCount: slides.length,
          slides: slides
            .map((s, i) => ({
              number: i + 1,
              id: s.id,
              notes: s.notes,
              boxes: s.elements.map((el) => ({
                ...el,
                version: elementVersion(el),
              })),
            }))
            .filter((s) => slide === undefined || s.number === slide),
        });
      }),
  );

  server.registerTool(
    "read_tables",
    {
      description:
        "Read the deck's source tables. Numbers on slides can be linked to these cells; row 0 is the header row.",
      inputSchema: { deck: deckId },
      annotations: { readOnlyHint: true },
    },
    ({ deck }) => decks.withDeck(deck, (doc) => json(readDeck(doc).tables)),
  );

  server.registerTool(
    "render_slide",
    {
      description: "Render one slide to SVG, exactly as the editor shows it.",
      inputSchema: {
        deck: deckId,
        slide: z.number().int().positive().describe("Slide number, from 1."),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, slide }) =>
      decks.withDeck(deck, (doc) => {
        const found = readDeck(doc).slides[slide - 1];
        if (!found) return error(`There is no slide ${slide}.`);
        return {
          content: [{ type: "text" as const, text: renderSlideSvg(found) }],
        };
      }),
  );

  server.registerTool(
    "lint_deck",
    {
      description:
        "Check the deck for numbers that no longer match their source cell, and for layout problems.",
      inputSchema: { deck: deckId },
      annotations: { readOnlyHint: true },
    },
    ({ deck }) => decks.withDeck(deck, (doc) => json(lintDeck(readDeck(doc)))),
  );

  server.registerTool(
    "list_proposals",
    {
      description:
        'List proposals on a deck and whether people accepted or rejected them. A rejection can carry a `note` saying why ("too wordy", "keep the brand blue"). Check for those with needsRevision, then read the deck again and send a revised proposal with `revises` set to the rejected one\'s id. `version` counts from 1 along each chain of revisions; `revisedBy` is the next version.',
      inputSchema: {
        deck: deckId,
        needsRevision: z
          .boolean()
          .optional()
          .describe(
            "Only your own proposals that were rejected with a note and not yet revised.",
          ),
      },
      annotations: { readOnlyHint: true },
    },
    ({ deck, needsRevision }) =>
      decks.withDeck(deck, (doc) => {
        const all = listProposals(doc);
        const revisedBy = new Map(all.map((p) => [p.revises, p.id]));
        const shown = needsRevision
          ? all.filter(
              (p) =>
                p.agent.name === agent.name &&
                p.status === "rejected" &&
                p.note &&
                !revisedBy.has(p.id),
            )
          : all;
        return json(
          shown.map((p) => ({
            id: p.id,
            agent: p.agent.name,
            summary: p.summary,
            status: p.status,
            decidedBy: p.decidedBy ?? null,
            note: p.note ?? null,
            version: proposalChain(all, p.id).indexOf(p) + 1,
            revises: p.revises ?? null,
            revisedBy: revisedBy.get(p.id) ?? null,
            stale: p.status === "pending" ? staleReason(doc, p.op) : null,
            // So an agent can see exactly what it proposed before revising.
            ...(needsRevision ? { op: p.op } : {}),
          })),
        );
      }),
  );

  server.registerTool(
    "propose_update_box",
    {
      description:
        "Propose changing a box's text, position, size, colors, font, alignment, bullets, spacing, border, corners, rotation or transparency. A person must accept it before it reaches the deck.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        boxId: z.string(),
        baseVersion: z.string().describe("The box's version from read_deck."),
        changes: z.object(boxFields),
        revises: revisesField,
      },
    },
    ({ deck, summary, boxId, baseVersion, changes, revises }) => {
      if (Object.values(changes).every((v) => v === undefined))
        return error("`changes` is empty.");
      return propose(
        deck,
        summary,
        { kind: "updateElement", elementId: boxId, baseVersion, changes },
        revises,
      );
    },
  );

  server.registerTool(
    "propose_add_box",
    {
      description:
        "Propose adding a text box, shape, line or arrow to a slide. A person must accept it before it reaches the deck.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        slideId: z.string(),
        type: z.enum(["text", ...SHAPES, ...LINES]),
        ...boxFields,
        revises: revisesField,
      },
    },
    ({ deck, summary, slideId, revises, ...element }) =>
      propose(deck, summary, { kind: "addElement", slideId, element }, revises),
  );

  server.registerTool(
    "propose_delete_box",
    {
      description:
        "Propose deleting a box. A person must accept it before it reaches the deck.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        boxId: z.string(),
        baseVersion: z.string().describe("The box's version from read_deck."),
        revises: revisesField,
      },
    },
    ({ deck, summary, boxId, baseVersion, revises }) =>
      propose(
        deck,
        summary,
        { kind: "deleteElement", elementId: boxId, baseVersion },
        revises,
      ),
  );

  server.registerTool(
    "propose_add_slide",
    {
      description:
        "Propose adding an empty slide. Once accepted, read the deck again to get its id and propose boxes for it.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        position: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Slide number the new slide gets. Defaults to the end."),
        revises: revisesField,
      },
    },
    ({ deck, summary, position, revises }) =>
      propose(
        deck,
        summary,
        {
          kind: "addSlide",
          index: position === undefined ? undefined : position - 1,
        },
        revises,
      ),
  );

  return server;
}

// Stateless MCP over HTTP: each request gets its own server, signed in by the
// bearer token in its Authorization header.
export function mcpRouter(
  getTokens: () => AgentToken[],
  decks: DeckSource,
): express.Router {
  const router = express.Router();
  router.post("/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const agent = findAgent(getTokens(), req.headers.authorization);
    if (!agent) {
      res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Missing or unknown Redline token." },
        id: null,
      });
      return;
    }
    const server = createMcpServer(agent, decks);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  router.all("/mcp", (_req, res) => {
    res.status(405).set("Allow", "POST").end();
  });
  return router;
}
