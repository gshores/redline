import express from "express";
import { createServer } from "node:http";
import { join } from "node:path";
import { currentVersion } from "../shared/compare";
import { readDeck } from "../shared/deck";
import { listProposals } from "../shared/proposals";
import { reviewReport } from "../shared/report";
import { releaseAbandoned } from "../shared/requests";
import { listVersions } from "../shared/versions";
import { exportPptx } from "./export";
import { knownHost, passcodeGate, sameSite } from "./hosting";
import { createImages } from "./images";
import { listDecks, mcpRouter } from "./mcp";
import { oauthRouter, resourceMetadataUrl } from "./oauth";
import { createSync, DECK_ID } from "./sync";
import { createLastUsed, readTokens, tokenRouter } from "./tokens";

interface AppOptions {
  dataDir: string;
  // The address people and apps reach the server at.
  origin: string;
  passcode?: string;
}

// How often to look for claims an agent abandoned.
const CLAIM_CHECK_MS = 60_000;

// OAuth needs https, except on this machine, where testing happens.
export function appsCanSignIn(origin: string) {
  const { protocol, hostname } = new URL(origin);
  return (
    protocol === "https:" ||
    hostname === "localhost" ||
    hostname === "127.0.0.1"
  );
}

// Everything but the editor's own files, which index.ts adds, so tests can
// run the real server.
export function createApp({ dataDir, origin, passcode }: AppOptions) {
  const tokensFile = join(dataDir, "tokens.json");
  const app = express();
  // Behind a tunnel or proxy on this machine, so rate limits see who's asking.
  app.set("trust proxy", "loopback");
  const httpServer = createServer(app);
  // Node closes idle connections after 5 s, but tunnels and agents reuse them
  // for longer, so a request can land on a socket that's just closing.
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  const sync = createSync(dataDir);
  const images = createImages(dataDir);
  const gate = passcode
    ? passcodeGate(passcode, origin.startsWith("https:"))
    : null;
  const signIn = appsCanSignIn(origin);
  const lastUsed = createLastUsed(tokensFile);
  const forUs = knownHost(origin);
  const fromUs = sameSite(origin);

  // So no other site can frame the editor, the passcode page or the page
  // that allows an app, and trick someone into clicking.
  app.use((_req, res, next) => {
    res.set("X-Frame-Options", "DENY");
    next();
  });
  app.use((req, res, next) => {
    if (forUs(req)) return next();
    res.status(403).send("Redline doesn't answer to that address.");
  });
  // Without a passcode, any page the person visits could otherwise make
  // tokens or fill the disk with pictures.
  app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || fromUs(req))
      return next();
    res.status(403).json({ error: "Only Redline's own pages can do that." });
  });
  if (gate) app.use(gate.router);
  if (signIn)
    app.use(
      oauthRouter(
        origin,
        tokensFile,
        join(dataDir, "oauth-clients.json"),
        sync.forgetAgent,
      ),
    );
  app.use(
    mcpRouter(
      () => readTokens(tokensFile),
      sync.decks,
      signIn ? resourceMetadataUrl(origin) : undefined,
      lastUsed.note,
    ),
  );
  // The address to give the Claude app or ChatGPT. They reach the server
  // from their own, so only a public https one will do.
  app.get("/api/apps", (_req, res) => {
    res.json({
      address: origin.startsWith("https:") ? `${origin}/mcp` : null,
    });
  });
  app.use(images.router);
  app.use(tokenRouter(tokensFile, origin, lastUsed, sync.forgetAgent));

  // Claims of agents that went quiet go back in the queue. Only decks open
  // now are checked; one opened later is within the minute.
  const lastActive = (name: string) => {
    const token = readTokens(tokensFile).find((t) => t.name === name);
    return token ? lastUsed.info(token).lastUsedAt : null;
  };
  setInterval(() => {
    for (const deckId of sync.hocuspocus.documents.keys())
      sync.decks
        .withDeck(deckId, (doc) => releaseAbandoned(doc, lastActive))
        .catch(() => {});
  }, CLAIM_CHECK_MS).unref();

  app.get("/api/decks", async (_req, res) => {
    res.json(await listDecks(sync.decks));
  });
  app.post("/api/decks", express.json(), (req, res) => {
    const title: unknown = req.body?.title;
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "Give the deck a name." });
      return;
    }
    const id = sync.createDeck(title);
    if (!id) {
      res.status(507).json({ error: "There's no room for more decks." });
      return;
    }
    res.json({ id });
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

  // Express's own error page shows a stack trace with this machine's paths
  // unless NODE_ENV is production, which `npm start` doesn't set.
  app.use(
    (
      err: { status?: unknown },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) return next(err);
      const status = typeof err?.status === "number" ? err.status : 500;
      res.status(status).json({
        error:
          status < 500
            ? "Redline couldn't read that request."
            : "Something went wrong in Redline.",
      });
    },
  );

  sync.attach(
    httpServer,
    (req) => forUs(req) && fromUs(req) && (gate?.signedIn(req) ?? true),
  );
  return { app, httpServer, sync, tokensFile, gated: gate !== null, signIn };
}
