import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  mcpAddCommand,
  passcodeGate,
  publicOrigin,
} from "../src/server/hosting";
import { createSync } from "../src/server/sync";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// The gate in front of a stand-in app and the real sync server, as createApp
// puts them together.
async function startGated(passcode = "open sesame", secure = false) {
  const dir = mkdtempSync(join(tmpdir(), "redline-hosting-"));
  const gate = passcodeGate(passcode, secure);
  const app = express();
  app.use(gate.router);
  app.post("/mcp", (_req, res) => res.send("mcp"));
  app.get("/api/images/:name", (_req, res) => res.send("image"));
  app.get("/", (_req, res) => res.send("editor"));
  const server = createServer(app);
  const sync = createSync(dir);
  sync.attach(server, gate.signedIn);
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(async () => {
    sync.hocuspocus.closeConnections();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  return `http://127.0.0.1:${port}`;
}

function signIn(base: string, passcode: string, next = "/") {
  return fetch(`${base}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ passcode, next }),
    redirect: "manual",
  });
}

function cookieFrom(res: Response) {
  return res.headers.get("set-cookie")?.split(";")[0] ?? "";
}

// Resolves with the HTTP status the sync server answers an upgrade with.
function openCollab(base: string, cookie?: string) {
  return new Promise<number>((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}/collab`, {
      headers: cookie ? { Cookie: cookie } : {},
    });
    ws.on("open", () => {
      ws.close();
      resolve(101);
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => {});
  });
}

describe("public address", () => {
  it("is localhost unless PUBLIC_URL says otherwise", () => {
    expect(publicOrigin(undefined, 4321)).toBe("http://localhost:4321");
    expect(publicOrigin("", 4321)).toBe("http://localhost:4321");
    expect(publicOrigin("https://redline.example.com/", 4321)).toBe(
      "https://redline.example.com",
    );
    expect(publicOrigin("https://redline.example.com/deck?x=1", 80)).toBe(
      "https://redline.example.com",
    );
    expect(() => publicOrigin("redline.example.com", 4321)).toThrow(
      /full address/,
    );
  });

  it("goes into the command people paste into Claude Code", () => {
    expect(mcpAddCommand("https://redline.example.com", "rl_x")).toBe(
      'claude mcp add --transport http redline https://redline.example.com/mcp --header "Authorization: Bearer rl_x"',
    );
  });
});

describe("passcode gate", () => {
  it("sends people to sign in and keeps the deck they asked for", async () => {
    const base = await startGated();
    const res = await fetch(`${base}/?deck=team`, {
      headers: { Accept: "text/html" },
      redirect: "manual",
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?next=%2F%3Fdeck%3Dteam");

    const page = await (
      await fetch(`${base}/login?next=%2F%3Fdeck%3Dteam`)
    ).text();
    expect(page).toContain('name="next" value="/?deck=team"');
  });

  it("turns away API calls and live sync without the passcode", async () => {
    const base = await startGated();
    const res = await fetch(`${base}/api/images/a.png`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: "Sign in with the passcode first.",
    });
    expect(await openCollab(base)).toBe(401);
    expect(await openCollab(base, "redline_passcode=guess")).toBe(401);
  });

  it("lets agents through to /mcp, which checks their own tokens", async () => {
    const base = await startGated();
    const res = await fetch(`${base}/mcp`, { method: "POST" });
    expect(await res.text()).toBe("mcp");
  });

  it("rejects a wrong passcode, slowly and without a cookie", async () => {
    const base = await startGated();
    const start = Date.now();
    const res = await signIn(base, "open sesam");
    expect(res.status).toBe(401);
    expect(Date.now() - start).toBeGreaterThanOrEqual(900);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.text()).toContain("That passcode isn't right.");
  });

  it("lets people in with the passcode, everywhere", async () => {
    const base = await startGated();
    const res = await signIn(base, "open sesame", "/?deck=team");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/?deck=team");
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).not.toMatch(/Secure/);
    // The cookie never holds the passcode itself.
    expect(setCookie).not.toContain("sesame");

    const cookie = cookieFrom(res);
    const editor = await fetch(base, { headers: { Cookie: cookie } });
    expect(await editor.text()).toBe("editor");
    const image = await fetch(`${base}/api/images/a.png`, {
      headers: { Cookie: `theme=dark; ${cookie}` },
    });
    expect(await image.text()).toBe("image");
    expect(await openCollab(base, cookie)).toBe(101);
  });

  it("marks the cookie Secure when the site is on https", async () => {
    const base = await startGated("open sesame", true);
    const res = await signIn(base, "open sesame");
    expect(res.headers.get("set-cookie")).toMatch(/Secure/);
  });

  it("only sends people back to pages on this site", async () => {
    const base = await startGated();
    for (const next of [
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
    ]) {
      const res = await signIn(base, "open sesame", next);
      expect(res.headers.get("location")).toBe("/");
    }
    const page = await (
      await fetch(`${base}/login?next=${encodeURIComponent('/"><script>')}`)
    ).text();
    expect(page).not.toContain("<script>");
  });

  it("signs everyone out when the passcode changes", async () => {
    const before = await startGated("first");
    const cookie = cookieFrom(await signIn(before, "first"));
    const after = await startGated("second");
    const res = await fetch(`${after}/api/images/a.png`, {
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(401);
    expect(await openCollab(after, cookie)).toBe(401);
  });
});
