import express from "express";
import { createServer } from "node:http";
import { join } from "node:path";
import { createServer as createVite } from "vite";
import { currentVersion } from "../shared/compare";
import { readDeck } from "../shared/deck";
import { listProposals } from "../shared/proposals";
import { reviewReport } from "../shared/report";
import { listVersions } from "../shared/versions";
import { exportPptx } from "./export";
import { createImages } from "./images";
import { mcpRouter } from "./mcp";
import { createSync, DECK_ID } from "./sync";
import { addToken, readTokens } from "./tokens";

const PORT = Number(process.env.PORT ?? 4321);
const DATA_DIR = process.env.REDLINE_DATA ?? join(process.cwd(), "data");
const TOKENS_FILE = join(DATA_DIR, "tokens.json");
const origin = `http://localhost:${PORT}`;

const app = express();
const httpServer = createServer(app);
const sync = createSync(DATA_DIR);
const images = createImages(DATA_DIR);

app.use(mcpRouter(() => readTokens(TOKENS_FILE), sync.decks));
app.use(images.router);

// Lets someone in the editor make a token for their own Claude.
app.post("/api/tokens", express.json(), (req, res) => {
  const name =
    String(req.body?.name ?? "")
      .trim()
      .slice(0, 40) || "Claude";
  const { token } = addToken(TOKENS_FILE, name);
  res.json({ name, command: mcpAddCommand(token) });
});

app.get("/api/decks/:deck/export.pptx", async (req, res) => {
  const deckId = req.params.deck;
  if (!DECK_ID.test(deckId)) {
    res.status(400).send("Bad deck id");
    return;
  }
  const deck = await sync.decks.withDeck(deckId, readDeck).catch(() => null);
  if (!deck) {
    res.status(404).send("No such deck");
    return;
  }
  res
    .type(
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    )
    .attachment(`${deckId}.pptx`)
    .send(await exportPptx(deck, images.read));
});

// ?from= and ?to= are version ids, or "now" for the current deck.
app.get("/api/decks/:deck/report.html", async (req, res) => {
  const deckId = req.params.deck;
  if (!DECK_ID.test(deckId)) {
    res.status(400).send("Bad deck id");
    return;
  }
  const html = await sync.decks
    .withDeck(deckId, (doc) => {
      const now = currentVersion(readDeck(doc));
      const versions = [now, ...listVersions(doc)];
      const from = versions.find((v) => v.id === req.query.from);
      const to = versions.find((v) => v.id === (req.query.to ?? "now"));
      if (!from || !to) return null;
      return reviewReport({
        deckName: deckId,
        from,
        to,
        proposals: listProposals(doc),
        inlineImage: (src) => {
          const data = images.read(src);
          return data ? `data:${data}` : null;
        },
      });
    })
    .catch(() => null);
  if (!html) {
    res.status(404).send("No such deck or version");
    return;
  }
  res.type("html").attachment(`${deckId}-review.html`).send(html);
});

function mcpAddCommand(token: string) {
  return `claude mcp add --transport http redline ${origin}/mcp --header "Authorization: Bearer ${token}"`;
}

sync.attach(httpServer);

const vite = await createVite({
  server: { middlewareMode: true, hmr: { server: httpServer } },
  appType: "spa",
});
app.use(vite.middlewares);

httpServer.listen(PORT, () => {
  console.log(`Redline is running at ${origin}`);
  const tokens = readTokens(TOKENS_FILE);
  const token = tokens[0] ?? addToken(TOKENS_FILE, "Claude");
  console.log(`Connect Claude Code:\n  ${mcpAddCommand(token.token)}`);
});
