import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  createGuessLimit,
  GUESS_WINDOW_MS,
  GUESS_SPACING_MS,
  GUESSES_IN_ALL,
  GUESSES_PER_ADDRESS,
  guesser,
  knownHost,
  mcpAddCommand,
  passcodeGate,
  publicOrigin,
  sameSite,
} from "../src/server/hosting";
import { createApp } from "../src/server/app";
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
function openCollab(base: string, cookie?: string, path = "/collab") {
  return new Promise<number>((resolve) => {
    const ws = new WebSocket(`${base.replace("http", "ws")}${path}`, {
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

describe("guessing the passcode", () => {
  it("turns away an address after a few wrong guesses, and slows everyone after many", () => {
    let now = 0;
    const guesses = createGuessLimit(() => now);
    for (let i = 0; i < GUESSES_PER_ADDRESS; i++) {
      expect(guesses.blocked("a")).toBe(false);
      guesses.wrong("a");
    }
    expect(guesses.blocked("a")).toBe(true);
    expect(guesses.blocked("b")).toBe(false);
    for (let i = GUESSES_PER_ADDRESS; i < GUESSES_IN_ALL; i++)
      guesses.wrong(`address ${i}`);
    // Past the budget for everyone, one check a second gets through, so
    // the owner can still get in.
    expect(guesses.blocked("b")).toBe(false);
    expect(guesses.blocked("c")).toBe(true);
    now += GUESS_SPACING_MS;
    expect(guesses.blocked("c")).toBe(false);
    // The wait doubles with every hundred more wrong guesses.
    for (let i = 0; i < GUESSES_IN_ALL; i++) guesses.wrong(`more ${i}`);
    now += GUESS_SPACING_MS;
    expect(guesses.blocked("d")).toBe(true);
    now += GUESS_SPACING_MS;
    expect(guesses.blocked("d")).toBe(false);
    now += GUESS_WINDOW_MS;
    expect(guesses.blocked("a")).toBe(false);
    expect(guesses.blocked("b")).toBe(false);
    expect(guesses.blocked("c")).toBe(false);
  });

  it("counts an IPv6 /64 as one address", () => {
    const guesses = createGuessLimit(() => 0);
    for (let i = 0; i < GUESSES_PER_ADDRESS; i++)
      guesses.wrong(`2001:db8:1:2::${i.toString(16)}`);
    expect(guesses.blocked("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(true);
    expect(guesses.blocked("2001:0db8:0001:0002::ffff")).toBe(true);
    expect(guesses.blocked("2001:db8:1:3::1")).toBe(false);
    expect(guesser("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(guesser("10.0.0.1")).toBe("10.0.0.1");
    expect(guesser("::1")).toBe("0:0:0:0::/64");
  });

  it("answers 429 without checking once an address has guessed too often", async () => {
    const base = await startGated();
    const wrong = await Promise.all(
      Array.from({ length: GUESSES_PER_ADDRESS }, (_, i) =>
        signIn(base, `guess ${i}`),
      ),
    );
    expect(wrong.map((res) => res.status)).toEqual(wrong.map(() => 401));
    const start = Date.now();
    // Even the right one, or the answer would say it was right.
    const res = await signIn(base, "open sesame");
    expect(res.status).toBe(429);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.text()).toContain("Too many wrong passcodes");
    expect(Date.now() - start).toBeLessThan(900);
  });
});

describe("WebSocket upgrades", () => {
  it("keeps running when a connection errors mid-upgrade", () => {
    const dir = mkdtempSync(join(tmpdir(), "redline-hosting-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const server = createServer();
    createSync(dir).attach(server, () => false);
    for (const url of ["/collab", "/elsewhere"]) {
      const socket = new PassThrough();
      server.emit("upgrade", { url, headers: {} }, socket, Buffer.alloc(0));
      // Unhandled, a reset would stop the whole server.
      expect(() =>
        socket.emit("error", new Error("read ECONNRESET")),
      ).not.toThrow();
    }
  });

  it("answers an upgrade to anywhere but /collab with 404", async () => {
    const base = await startGated();
    expect(await openCollab(base, undefined, "/elsewhere")).toBe(404);
  });

  it("leaves other upgrades to a server that also listens for them", () => {
    const dir = mkdtempSync(join(tmpdir(), "redline-hosting-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const server = createServer();
    createSync(dir).attach(server);
    // As `npm run dev` adds Vite's WebSocket for reloading.
    const heard: string[] = [];
    server.on("upgrade", (req: IncomingMessage) => heard.push(req.url ?? ""));
    const socket = new PassThrough();
    const written: string[] = [];
    socket.on("data", (chunk: Buffer) => written.push(chunk.toString()));
    server.emit(
      "upgrade",
      { url: "/vite", headers: {} },
      socket,
      Buffer.alloc(0),
    );
    expect(heard).toEqual(["/vite"]);
    expect(written).toEqual([]);
    expect(socket.writableEnded).toBe(false);
  });
});

describe("other sites", () => {
  const request = (host?: string, origin?: string) =>
    ({ headers: { host, origin } }) as IncomingMessage;

  it("only answers to this server's own names, or a numeric address", () => {
    const forUs = knownHost("https://redline.example.com");
    for (const host of [
      "redline.example.com",
      "localhost:4321",
      "127.0.0.1:4321",
      "[::1]:4321",
      "192.168.1.20:4321",
    ])
      expect(forUs(request(host))).toBe(true);
    // A name someone else's page pointed here.
    expect(forUs(request("evil.example:4321"))).toBe(false);
    expect(forUs(request())).toBe(false);
  });

  it("lets only the editor's own pages open live sync", () => {
    const local = sameSite("http://localhost:4321");
    expect(local(request("localhost:4321"))).toBe(true);
    expect(local(request("localhost:4321", "http://localhost:4321"))).toBe(
      true,
    );
    // The same server by another of its names.
    expect(local(request("127.0.0.1:4321", "http://127.0.0.1:4321"))).toBe(
      true,
    );
    expect(local(request("localhost:4321", "https://evil.example"))).toBe(
      false,
    );
    // Another server on this machine is another site.
    expect(local(request("localhost:4321", "http://localhost:5173"))).toBe(
      false,
    );
    expect(local(request("localhost:4321", "null"))).toBe(false);
    expect(local(request(undefined, "null"))).toBe(false);
    // Through a tunnel, which may pass the request on under its own name.
    const tunneled = sameSite("https://redline.example.com");
    expect(
      tunneled(request("localhost:4321", "https://redline.example.com")),
    ).toBe(true);
    expect(
      tunneled(request("localhost:4321", "http://redline.example.com")),
    ).toBe(false);
  });
});

describe("without a passcode", () => {
  async function startOpen() {
    const dataDir = mkdtempSync(join(tmpdir(), "redline-open-"));
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const port = (server.address() as AddressInfo).port;
    server.close();
    const app = createApp({ dataDir, origin: `http://localhost:${port}` });
    app.httpServer.listen(port, "127.0.0.1");
    await new Promise((resolve) => app.httpServer.once("listening", resolve));
    cleanups.push(async () => {
      app.sync.hocuspocus.closeConnections();
      app.httpServer.closeAllConnections();
      await new Promise((resolve) => app.httpServer.close(resolve));
      rmSync(dataDir, { recursive: true, force: true });
    });
    return { base: `http://127.0.0.1:${port}`, port };
  }

  const makeToken = (base: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ name: "Jordan's Claude" }),
    });

  it("lets only the editor's own pages make tokens or store pictures", async () => {
    const { base, port } = await startOpen();
    for (const origin of [
      "https://evil.example",
      `http://localhost:${port + 1}`,
      "null",
    ]) {
      const made = await makeToken(base, { Origin: origin });
      expect(made.status, origin).toBe(403);
      expect(await made.json()).toEqual({
        error: "Only Redline's own pages can do that.",
      });
      const picture = await fetch(`${base}/api/images`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "text/plain" },
        body: new Blob([png]),
      });
      expect(picture.status, origin).toBe(403);
      expect(
        (
          await fetch(`${base}/api/tokens/x`, {
            method: "DELETE",
            headers: { Origin: origin },
          })
        ).status,
      ).toBe(403);
    }
    // The editor itself, by either name, and the public address.
    expect((await makeToken(base, { Origin: base })).status).toBe(200);
    expect(
      (await makeToken(base, { Origin: `http://localhost:${port}` })).status,
    ).toBe(200);
    // Scripts and agents send no Origin.
    expect((await makeToken(base)).status).toBe(200);
    // Reading is fine from anywhere a browser lets it.
    expect(
      (
        await fetch(`${base}/api/tokens`, {
          headers: { Origin: "https://evil.example" },
        })
      ).status,
    ).toBe(200);
  });

  it("makes tokens only from JSON, which other sites can't send unasked", async () => {
    const { base } = await startOpen();
    const res = await fetch(`${base}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ name: "Sneaky" }),
    });
    expect(res.status).toBe(415);
  });

  it("keeps a page on another port of this machine out of live sync", async () => {
    const { base, port } = await startOpen();
    const open = (origin: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${base.replace("http", "ws")}/collab`, {
          origin,
        });
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
        ws.on("unexpected-response", (_req, res) =>
          resolve(res.statusCode ?? 0),
        );
        ws.on("error", () => {});
      });
    expect(await open(`http://127.0.0.1:${port + 1}`)).toBe(401);
    expect(await open(base)).toBe(101);
  });

  it("answers a request it can't read without a stack trace", async () => {
    const { base } = await startOpen();
    const res = await fetch(`${base}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Redline couldn't read that request.",
    });
  });
});

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("idle connections", () => {
  it("keeps them open longer than a tunnel reuses them", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "redline-keepalive-"));
    const app = createApp({ dataDir, origin: "http://localhost:4321" });
    expect(app.httpServer.keepAliveTimeout).toBeGreaterThan(60_000);
    expect(app.httpServer.headersTimeout).toBeGreaterThan(
      app.httpServer.keepAliveTimeout,
    );
    app.sync.hocuspocus.closeConnections();
    rmSync(dataDir, { recursive: true, force: true });
  });
});
