import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import express from "express";

// What it takes to run Redline somewhere other people can reach: the address
// they reach it at, and a shared passcode to keep everyone else out.

export function publicOrigin(publicUrl: string | undefined, port: number) {
  if (!publicUrl) return `http://localhost:${port}`;
  try {
    return new URL(publicUrl).origin;
  } catch {
    throw new Error(
      `PUBLIC_URL should be a full address, like https://redline.example.com, not "${publicUrl}".`,
    );
  }
}

export function mcpAddCommand(origin: string, token: string) {
  return `claude mcp add --transport http redline ${origin}/mcp --header "Authorization: Bearer ${token}"`;
}

const COOKIE = "redline_passcode";
const THIRTY_DAYS = 30 * 24 * 60 * 60;
const WRONG_PASSCODE_DELAY_MS = 1000;

// The cookie holds a hash rather than the passcode, and changing the passcode
// signs everyone out.
function hash(passcode: string) {
  return createHmac("sha256", passcode).update("redline").digest("base64url");
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function readCookie(header: string | undefined, name: string) {
  for (const part of header?.split(";") ?? []) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}

// Only paths on this site, so the form can't send people elsewhere.
function safeNext(next: unknown) {
  return typeof next === "string" && /^\/(?![/\\])/.test(next) ? next : "/";
}

// Agents sign in with their own tokens, and apps reach the OAuth endpoints
// from their own servers, so none of these can sit behind the passcode. Exact
// paths only: anything looser, like a prefix, lets "/.well-known/../" reach
// the editor's files.
const FOR_AGENTS = new Set([
  "/mcp",
  "/token",
  "/register",
  "/revoke",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-protected-resource/mcp",
]);

export function passcodeGate(passcode: string, secure: boolean) {
  const expected = hash(passcode);
  const signedIn = (req: IncomingMessage) =>
    same(readCookie(req.headers.cookie, COOKIE), expected);

  const router = express.Router();
  router.get("/login", (req, res) => {
    res.type("html").send(loginPage(safeNext(req.query.next), false));
  });
  router.post(
    "/login",
    express.urlencoded({ extended: false }),
    async (req, res) => {
      const next = safeNext(req.body?.next);
      if (!same(hash(String(req.body?.passcode ?? "")), expected)) {
        // Slows down anyone guessing.
        await new Promise((resolve) =>
          setTimeout(resolve, WRONG_PASSCODE_DELAY_MS),
        );
        res.status(401).type("html").send(loginPage(next, true));
        return;
      }
      res.cookie(COOKIE, expected, {
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: THIRTY_DAYS * 1000,
      });
      res.redirect(303, next);
    },
  );
  router.use((req, res, next) => {
    if (FOR_AGENTS.has(req.path) || signedIn(req)) return next();
    if (req.method === "GET" && req.headers.accept?.includes("text/html"))
      res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
    else res.status(401).json({ error: "Sign in with the passcode first." });
  });
  return { router, signedIn };
}

export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// A small page with one form on it, for the pages Redline serves itself
// rather than through the editor: signing in, and allowing an app.
export function formPage(form: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Redline</title>
<style>
  body { font-family: system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #0f172a; }
  form { background: white; padding: 2rem; border-radius: 12px; box-shadow: 0 1px 3px rgb(0 0 0 / 0.1); display: grid; gap: 0.75rem; width: min(360px, 90vw); }
  h1 { margin: 0; font-size: 1.25rem; }
  p { margin: 0; }
  input, button { font: inherit; padding: 0.5rem 0.75rem; border-radius: 6px; }
  input { border: 1px solid #cbd5e1; }
  button { border: 0; background: #dc2626; color: white; cursor: pointer; }
  button.secondary { background: #e2e8f0; color: #0f172a; }
  .wrong { color: #dc2626; }
</style>
</head>
<body>
${form}
</body>
</html>`;
}

function loginPage(next: string, wrong: boolean) {
  return formPage(`<form method="post" action="/login">
  <h1>Redline</h1>
  <label for="passcode">Passcode</label>
  <input id="passcode" name="passcode" type="password" autocomplete="current-password" autofocus required>
  <input type="hidden" name="next" value="${escapeHtml(next)}">
  ${wrong ? `<p class="wrong">That passcode isn't right.</p>` : ""}
  <button type="submit">Open the editor</button>
</form>`);
}
