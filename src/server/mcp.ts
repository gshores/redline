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
  type ChangeSet,
  changeSetProblem,
  listProposals,
  type ProposalOp,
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

  const propose = (deck: string, text: string, op: ProposalOp | ChangeSet) =>
    decks.withDeck(deck, (doc) => {
      const problem =
        op.kind === "changeSet" ? changeSetProblem(doc, op.ops) : null;
      if (problem) return error(problem);
      const stale = staleReason(doc, op);
      if (stale) return error(`${stale} Read the deck again and retry.`);
      const proposal = addProposal(doc, agent, text, op);
      return json({
        proposalId: proposal.id,
        status: proposal.status,
        note: "Waiting for a person to accept or reject it.",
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
        "List proposals on a deck and whether people accepted or rejected them. A change set shows how many edits it holds.",
      inputSchema: { deck: deckId },
      annotations: { readOnlyHint: true },
    },
    ({ deck }) =>
      decks.withDeck(deck, (doc) =>
        json(
          listProposals(doc).map((p) => ({
            id: p.id,
            agent: p.agent.name,
            summary: p.summary,
            status: p.status,
            ...(p.op.kind === "changeSet" ? { edits: p.op.ops.length } : {}),
            stale: p.status === "pending" ? staleReason(doc, p.op) : null,
          })),
        ),
      ),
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
      },
    },
    ({ deck, summary, boxId, baseVersion, changes }) => {
      if (Object.values(changes).every((v) => v === undefined))
        return error("`changes` is empty.");
      return propose(deck, summary, {
        kind: "updateElement",
        elementId: boxId,
        baseVersion,
        changes,
      });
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
      },
    },
    ({ deck, summary, slideId, ...element }) =>
      propose(deck, summary, { kind: "addElement", slideId, element }),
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
      },
    },
    ({ deck, summary, boxId, baseVersion }) =>
      propose(deck, summary, {
        kind: "deleteElement",
        elementId: boxId,
        baseVersion,
      }),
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
      },
    },
    ({ deck, summary, position }) =>
      propose(deck, summary, {
        kind: "addSlide",
        index: position === undefined ? undefined : position - 1,
      }),
  );

  server.registerTool(
    "propose_change_set",
    {
      description:
        "Propose several related edits as one change set, like restructuring a section across slides. The person previews every edit together and accepts or rejects them all at once; nothing is applied until they accept, and then all of it is applied in order as one edit. If any box changed since you read it, the whole set is held. To put boxes on a slide the set adds, give that add_slide a `ref` and use the ref as `slideId` in later add_box edits.",
      inputSchema: {
        deck: deckId,
        summary: summaryField,
        edits: z
          .array(
            z.discriminatedUnion("kind", [
              z.object({
                kind: z.literal("update_box"),
                boxId: z.string(),
                baseVersion: z
                  .string()
                  .describe("The box's version from read_deck."),
                changes: z.object(boxFields),
              }),
              z.object({
                kind: z.literal("add_box"),
                slideId: z
                  .string()
                  .describe(
                    "A slide id from read_deck, or the ref of a slide an earlier edit in this set adds.",
                  ),
                box: z.object({
                  type: z.enum(["text", ...SHAPES, ...LINES]),
                  ...boxFields,
                }),
              }),
              z.object({
                kind: z.literal("delete_box"),
                boxId: z.string(),
                baseVersion: z
                  .string()
                  .describe("The box's version from read_deck."),
              }),
              z.object({
                kind: z.literal("add_slide"),
                position: z
                  .number()
                  .int()
                  .positive()
                  .optional()
                  .describe(
                    "Slide number the new slide gets, counting slides earlier edits in this set add. Defaults to the end.",
                  ),
                ref: z
                  .string()
                  .min(1)
                  .max(40)
                  .optional()
                  .describe(
                    'A name for the new slide, like "new-agenda", so later edits in this set can add boxes to it.',
                  ),
              }),
            ]),
          )
          .min(1)
          .max(100)
          .describe("The edits, applied in this order."),
      },
    },
    ({ deck, summary, edits }) => {
      const ops: ProposalOp[] = [];
      for (const [i, edit] of edits.entries()) {
        if (edit.kind === "update_box") {
          if (Object.values(edit.changes).every((v) => v === undefined))
            return error(`Edit ${i + 1}: \`changes\` is empty.`);
          ops.push({
            kind: "updateElement",
            elementId: edit.boxId,
            baseVersion: edit.baseVersion,
            changes: edit.changes,
          });
        } else if (edit.kind === "add_box") {
          ops.push({
            kind: "addElement",
            slideId: edit.slideId,
            element: edit.box,
          });
        } else if (edit.kind === "delete_box") {
          ops.push({
            kind: "deleteElement",
            elementId: edit.boxId,
            baseVersion: edit.baseVersion,
          });
        } else {
          ops.push({
            kind: "addSlide",
            ...(edit.position === undefined
              ? {}
              : { index: edit.position - 1 }),
            ...(edit.ref === undefined ? {} : { ref: edit.ref }),
          });
        }
      }
      return propose(deck, summary, { kind: "changeSet", ops });
    },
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
