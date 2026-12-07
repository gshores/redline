import express from "express";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createServer as createVite } from "vite";
import { readDeck } from "../shared/deck";
import { exportPptx } from "./export";
import { mcpAddCommand, passcodeGate, publicOrigin } from "./hosting";
import { createImages } from "./images";
import { mcpRouter } from "./mcp";
import { createSync, DECK_ID } from "./sync";
import { addToken, readTokens, tokenRouter } from "./tokens";

const PORT = Number(process.env.PORT ?? 4321);
const DATA_DIR = process.env.REDLINE_DATA ?? join(process.cwd(), "data");
const TOKENS_FILE = join(DATA_DIR, "tokens.json");
const origin = publicOrigin(process.env.PUBLIC_URL, PORT);
const PASSCODE = process.env.REDLINE_PASSCODE;
// `npm start` serves the built editor; `npm run dev` serves the source.
const PRODUCTION = process.argv.includes("--production");
const DIST = join(process.cwd(), "dist");
if (PRODUCTION && !existsSync(join(DIST, "index.html")))
  throw new Error(
    "There's no built editor in dist/. Run `npm start`, which builds it first.",
  );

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
app.use(tokenRouter(TOKENS_FILE, origin));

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

if (PRODUCTION) {
  // Only the built editor, never the project folder, which holds data/.
  app.use(express.static(DIST));
} else {
  const vite = await createVite({
    server: {
      middlewareMode: true,
      hmr: { server: httpServer },
      // Vite only answers to localhost unless told the public name.
      allowedHosts: process.env.PUBLIC_URL ? [new URL(origin).hostname] : [],
      // Vite serves files from the project folder, which holds data/ unless
      // REDLINE_DATA moves it.
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          `${DATA_DIR.replaceAll("\\", "/")}/**`,
        ],
      },
    },
    appType: "spa",
  });
  app.use(vite.middlewares);
}

httpServer.listen(PORT, () => {
  console.log(`Redline is running at ${origin}`);
  // Tokens are only shown when they're made, so only a first run prints one.
  const added =
    readTokens(TOKENS_FILE).length === 0
      ? addToken(TOKENS_FILE, "Claude")
      : null;
  if (added)
    console.log(
      `Connect Claude Code:\n  ${mcpAddCommand(origin, added.token)}`,
    );
  else console.log("Connect more agents with Connect Claude in the editor.");
  if (!gate)
    console.log(
      "No REDLINE_PASSCODE is set, so anyone who can reach this server can edit.",
    );
});
