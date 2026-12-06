import express from "express";
import { createServer } from "node:http";
import { join } from "node:path";
import { createServer as createVite } from "vite";
import { readDeck } from "../shared/deck";
import { exportPptx } from "./export";
import { mcpAddCommand, passcodeGate, publicOrigin } from "./hosting";
import { createImages } from "./images";
import { mcpRouter } from "./mcp";
import { createSync, DECK_ID } from "./sync";
import { addToken, readTokens } from "./tokens";

const PORT = Number(process.env.PORT ?? 4321);
const DATA_DIR = process.env.REDLINE_DATA ?? join(process.cwd(), "data");
const TOKENS_FILE = join(DATA_DIR, "tokens.json");
const origin = publicOrigin(process.env.PUBLIC_URL, PORT);
const PASSCODE = process.env.REDLINE_PASSCODE;

const app = express();
const httpServer = createServer(app);
const sync = createSync(DATA_DIR);
const images = createImages(DATA_DIR);
const gate = PASSCODE
  ? passcodeGate(PASSCODE, origin.startsWith("https:"))
  : null;

if (gate) app.use(gate.router);
app.use(mcpRouter(() => readTokens(TOKENS_FILE), sync.decks));
app.use(images.router);

// Lets someone in the editor make a token for their own Claude.
app.post("/api/tokens", express.json(), (req, res) => {
  const name =
    String(req.body?.name ?? "")
      .trim()
      .slice(0, 40) || "Claude";
  const { token } = addToken(TOKENS_FILE, name);
  res.json({ name, command: mcpAddCommand(origin, token) });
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

sync.attach(httpServer, gate?.signedIn);

const vite = await createVite({
  server: {
    middlewareMode: true,
    hmr: { server: httpServer },
    // Vite only answers to localhost unless told the public name.
    allowedHosts: process.env.PUBLIC_URL ? [new URL(origin).hostname] : [],
  },
  appType: "spa",
});
app.use(vite.middlewares);

httpServer.listen(PORT, () => {
  console.log(`Redline is running at ${origin}`);
  const tokens = readTokens(TOKENS_FILE);
  const token = tokens[0] ?? addToken(TOKENS_FILE, "Claude");
  console.log(`Connect Claude Code:\n  ${mcpAddCommand(origin, token.token)}`);
  if (!gate)
    console.log(
      "No REDLINE_PASSCODE is set, so anyone who can reach this server can edit.",
    );
});
