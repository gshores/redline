import express from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createServer as createVite } from "vite";
import { createApp } from "./app";
import { mcpAddCommand, publicOrigin, SHORT_PASSCODE } from "./hosting";
import { addToken, readTokens } from "./tokens";

const PORT = Number(process.env.PORT ?? 4321);
const DATA_DIR = process.env.REDLINE_DATA ?? join(process.cwd(), "data");
const origin = publicOrigin(process.env.PUBLIC_URL, PORT);
// `npm start` serves the built editor; `npm run dev` serves the source.
const PRODUCTION = process.argv.includes("--production");
const DIST = join(process.cwd(), "dist");
if (PRODUCTION && !existsSync(join(DIST, "index.html")))
  throw new Error(
    "There's no built editor in dist/. Run `npm start`, which builds it first.",
  );

const { app, httpServer, sync, tokensFile, gated, signIn } = createApp({
  dataDir: DATA_DIR,
  origin,
  passcode: process.env.REDLINE_PASSCODE,
});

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

// Saved on every way out Node lets us see, a crash included. On Windows,
// closing the window sends SIGHUP and Ctrl+Break sends SIGBREAK. A restart
// by `tsx watch` there is a hard kill nothing can catch, so it loses edits
// not saved yet: the last half second's, or up to 5 s of nonstop editing.
process.on("exit", () => sync.saveAll());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] as const)
  process.on(signal, () => process.exit(0));

httpServer.listen(PORT, () => {
  console.log(`Redline is running at ${origin}`);
  // Tokens are only shown when they're made, so only a first run prints one.
  const added =
    readTokens(tokensFile).length === 0 ? addToken(tokensFile, "Claude") : null;
  if (added)
    console.log(
      `Connect Claude Code:\n  ${mcpAddCommand(origin, added.token)}`,
    );
  else console.log("Connect more agents with Connect Claude in the editor.");
  if (!signIn)
    console.log(
      "PUBLIC_URL isn't https, so apps like Claude and ChatGPT can't sign in; tokens still work.",
    );
  if (!gated)
    console.log(
      "No REDLINE_PASSCODE is set, so anyone who can reach this server can edit.",
    );
  else if ((process.env.REDLINE_PASSCODE ?? "").length < SHORT_PASSCODE)
    console.log(
      `REDLINE_PASSCODE is shorter than ${SHORT_PASSCODE} characters, so it could be guessed. Use a longer one.`,
    );
});
