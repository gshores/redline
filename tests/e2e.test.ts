import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import JSZip from "jszip";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { appsCanSignIn, createApp } from "../src/server/app";
import { readTokens } from "../src/server/tokens";
import { readDeck } from "../src/shared/deck";
import { acceptProposal, listProposals } from "../src/shared/proposals";
import { askAgent, listRequests } from "../src/shared/requests";
import { callJson, until } from "./helpers";

// The whole server as `npm start` runs it, minus the built editor: a person
// signs in with the passcode and edits over live sync, and an app connects
// by signing in through the browser, the way the Claude app and ChatGPT do.

const PASSCODE = "open sesame";
const APP_RETURN = "https://app.example/callback";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function freePort() {
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => probe.once("listening", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startRedline(origin?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "redline-e2e-"));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const app = createApp({
    dataDir,
    origin: origin ?? base,
    passcode: PASSCODE,
  });
  app.httpServer.listen(port, "127.0.0.1");
  await new Promise((resolve) => app.httpServer.once("listening", resolve));
  cleanups.push(async () => {
    app.sync.hocuspocus.closeConnections();
    app.httpServer.closeAllConnections();
    await new Promise((resolve) => app.httpServer.close(resolve));
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { ...app, base };
}

// A person's browser: it keeps the passcode cookie.
async function signIn(base: string) {
  const res = await fetch(`${base}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ passcode: PASSCODE, next: "/" }),
    redirect: "manual",
  });
  expect(res.status).toBe(303);
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  const browser = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, {
      redirect: "manual",
      ...init,
      headers: { cookie, accept: "text/html", ...init.headers },
    });
  return { browser, cookie };
}
type Browser = Awaited<ReturnType<typeof signIn>>["browser"];

async function openDeck(base: string, cookie: string, deck = "trip") {
  const doc = new Y.Doc();
  // Node's own WebSocket can't send a cookie, so use ws with the header.
  class SignedInSocket extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { cookie } });
    }
  }
  const websocketProvider = new HocuspocusProviderWebsocket({
    url: `${base.replace("http", "ws")}/collab`,
    WebSocketPolyfill: SignedInSocket,
  });
  const provider = new HocuspocusProvider({
    websocketProvider,
    name: deck,
    document: doc,
  });
  // A provider handed its own socket waits to be attached to it.
  provider.attach();
  cleanups.push(() => {
    provider.destroy();
    websocketProvider.destroy();
  });
  await new Promise<void>((resolve) => provider.on("synced", () => resolve()));
  return doc;
}

// The person's side of signing an app in: open the page the app sent them
// to, then answer it.
async function answer(
  browser: Browser,
  authorizeUrl: URL,
  allow: boolean,
  name?: string,
) {
  const page = await browser(authorizeUrl.pathname + authorizeUrl.search);
  expect(page.status).toBe(200);
  const html = await page.text();
  const request = html.match(/name="request" value="([^"]+)"/)![1];
  const res = await browser("/oauth/allow", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      request,
      allow: allow ? "yes" : "no",
      ...(name ? { name } : {}),
    }),
  });
  expect(res.status).toBe(302);
  return { html, back: new URL(res.headers.get("location")!) };
}

// What an app like Claude keeps while it signs in, as the MCP SDK uses it.
function appSignIn() {
  let client: OAuthClientInformationMixed | undefined;
  let tokens: OAuthTokens | undefined;
  let verifier = "";
  let sentTo: URL | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: APP_RETURN,
    clientMetadata: {
      client_name: "Claude",
      redirect_uris: [APP_RETURN],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    clientInformation: () => client,
    saveClientInformation: (info) => void (client = info),
    tokens: () => tokens,
    saveTokens: (saved) => void (tokens = saved),
    redirectToAuthorization: (url) => void (sentTo = url),
    saveCodeVerifier: (v) => void (verifier = v),
    codeVerifier: () => verifier,
  };
  return { provider, sentTo: () => sentTo, tokens: () => tokens };
}

async function connectApp(
  base: string,
  browser: Browser,
  name: string,
  signing = appSignIn(),
) {
  const url = new URL(`${base}/mcp`);
  const client = new Client({ name: "app", version: "1.0.0" });
  const first = new StreamableHTTPClientTransport(url, {
    authProvider: signing.provider,
  });
  await expect(client.connect(first)).rejects.toThrow(/Unauthorized/);
  const { html, back } = await answer(browser, signing.sentTo()!, true, name);
  expect(html).toContain("Connect Claude to Redline?");
  expect(html).toContain("app.example");
  expect(html).toContain("Redline doesn't know this address.");
  await first.finishAuth(back.searchParams.get("code")!);
  await client.connect(
    new StreamableHTTPClientTransport(url, { authProvider: signing.provider }),
  );
  cleanups.push(() => client.close());
  return { client, token: signing.tokens()!.access_token };
}

interface ReadDeck {
  slideCount: number;
  slides: {
    id: string;
    boxes: { id: string; text?: string; version: string }[];
  }[];
}

describe("a group making a deck together", () => {
  it("asks an app that signed in, previews its change set, accepts it and exports it", async () => {
    const { base, tokensFile } = await startRedline();
    const { browser, cookie } = await signIn(base);

    // Two people in the same deck.
    const gabe = await openDeck(base, cookie);
    const sam = await openDeck(base, (await signIn(base)).cookie);
    const slidesBefore = readDeck(gabe).slides.length;

    // Sam's Claude app signs in through Sam's browser.
    const { client } = await connectApp(base, browser, "Sam's Claude");
    expect(readTokens(tokensFile).map((t) => t.name)).toContain("Sam's Claude");

    // Gabe asks from the editor; Sam's Claude picks it up.
    const asked = askAgent(
      gabe,
      "Punch up the title and add a summary",
      {},
      "Gabe",
    );
    const waited = await callJson<{ request: { id: string; text: string } }>(
      client,
      "wait_for_request",
      { deck: "trip", seconds: 5 },
    );
    expect(waited.request.id).toBe(asked.id);
    await callJson(client, "claim_request", {
      deck: "trip",
      requestId: asked.id,
    });
    await until(() => listRequests(sam)[0]?.claimedBy?.name === "Sam's Claude");

    // It answers with one change set across two slides.
    const deck = await callJson<ReadDeck>(client, "read_deck", {
      deck: "trip",
    });
    const title = deck.slides[0].boxes[0];
    const proposed = await callJson<{ proposalId: string }>(
      client,
      "propose_change_set",
      {
        deck: "trip",
        summary: "Sharper title and a summary slide",
        requestId: asked.id,
        edits: [
          {
            kind: "update_box",
            boxId: title.id,
            baseVersion: title.version,
            changes: { text: "Ship it together" },
          },
          { kind: "add_slide", ref: "summary" },
          {
            kind: "add_box",
            slideId: "summary",
            box: {
              type: "text",
              text: "Everything we agreed",
              x: 80,
              y: 80,
              w: 600,
              h: 80,
            },
          },
        ],
      },
    );
    await callJson(client, "finish_request", {
      deck: "trip",
      requestId: asked.id,
      note: "Two edits, one set.",
    });

    // Both people see it, and nothing changed yet.
    await until(() => listProposals(sam).length === 1);
    expect(readDeck(sam).slides.length).toBe(slidesBefore);
    const proposal = listProposals(sam)[0];
    expect(proposal.agent.name).toBe("Sam's Claude");
    expect(proposal.requestId).toBe(asked.id);
    await until(() => listRequests(gabe)[0]?.status === "done");
    expect(listRequests(gabe)[0].note).toBe("Two edits, one set.");

    // Sam accepts it, and Gabe sees all of it land at once.
    expect(acceptProposal(sam, proposed.proposalId, "Sam")).toEqual({
      ok: true,
    });
    await until(() => readDeck(gabe).slides.length === slidesBefore + 1);
    expect(readDeck(gabe).slides[0].elements[0].text).toBe("Ship it together");
    expect(readDeck(gabe).slides.at(-1)!.elements[0].text).toBe(
      "Everything we agreed",
    );

    // The export has it too.
    const exported = await browser("/api/decks/trip/export.pptx");
    expect(exported.status).toBe(200);
    const zip = await JSZip.loadAsync(await exported.arrayBuffer());
    const slideFiles = Object.keys(zip.files).filter((f) =>
      /^ppt\/slides\/slide\d+\.xml$/.test(f),
    );
    expect(slideFiles.length).toBe(slidesBefore + 1);
    expect(await zip.file("ppt/slides/slide1.xml")!.async("string")).toContain(
      "Ship it together",
    );
  });

  it("lets an app preview its proposal, fix what lint finds, and wait for the decision", async () => {
    const { base } = await startRedline();
    const { browser, cookie } = await signIn(base);
    const sam = await openDeck(base, cookie);
    await openDeck(base, cookie, "q3-review");
    const { client } = await connectApp(base, browser, "Sam's Claude");

    // It finds the deck, and sees what's waiting on it.
    const found = await callJson<{ deck: string; slides: number }[]>(
      client,
      "list_decks",
    );
    expect(found.map((d) => d.deck)).toEqual(["q3-review", "trip"]);
    expect(found[1]).toMatchObject({ slides: 3, openRequests: 0 });

    // A dark section slide with a heading too small for its text.
    const card = (h: number) => ({
      type: "text",
      text: "What we learned from three customer pilots this quarter",
      x: 80,
      y: 200,
      w: 400,
      h,
      fontSize: 32,
      color: "#ffffff",
    });
    const edits = (h: number) => [
      { kind: "add_slide", position: 2, ref: "pilots" },
      { kind: "set_background", slideId: "pilots", color: "#0f172a" },
      { kind: "add_box", slideId: "pilots", box: card(h) },
    ];
    const dryRun = await client.callTool({
      name: "preview_proposal",
      arguments: { deck: "trip", edits: edits(50) },
    });
    const [summary, svg] = dryRun.content as { text: string }[];
    expect(JSON.parse(summary.text).lint.added).toEqual([
      expect.objectContaining({ slide: 2, addedByEdit: 3, kind: "layout" }),
    ]);
    expect(svg.text).toContain('fill="#0f172a"');

    // It sends it anyway; the result warns it too.
    const first = await callJson<{ proposalId: string; lint: unknown[] }>(
      client,
      "propose_change_set",
      { deck: "trip", summary: "Pilots section", edits: edits(50) },
    );
    expect(first.lint).toHaveLength(1);

    // It fixes the heading before anyone decides, and the warning is gone.
    const fixed = await callJson<{ proposalId: string; lint: unknown[] }>(
      client,
      "propose_change_set",
      {
        deck: "trip",
        summary: "Pilots section, with room for the heading",
        edits: edits(200),
        revises: first.proposalId,
      },
    );
    expect(fixed.lint).toEqual([]);
    await until(
      () =>
        listProposals(sam).find((p) => p.id === first.proposalId)?.status ===
        "superseded",
    );

    // It waits; Sam accepts the fixed version in the editor.
    await until(() =>
      listProposals(sam).some((p) => p.id === fixed.proposalId),
    );
    setTimeout(() => acceptProposal(sam, fixed.proposalId, "Sam"), 300);
    const decision = await callJson<{
      decided: { id: string; status: string; decidedBy: string }[];
    }>(client, "wait_for_decision", { deck: "trip", seconds: 20 });
    expect(decision.decided).toEqual([
      expect.objectContaining({
        id: fixed.proposalId,
        status: "accepted",
        decidedBy: "Sam",
      }),
    ]);
    const added = readDeck(sam).slides[1];
    expect(added.background).toBe("#0f172a");
    expect(added.elements[0].h).toBe(200);
  });

  it("hands each person's Claude only what that person asked it for", async () => {
    const { base } = await startRedline();
    const { browser, cookie } = await signIn(base);
    const gabe = await openDeck(base, cookie);
    const sam = await openDeck(base, (await signIn(base)).cookie);
    const gabes = (await connectApp(base, browser, "Gabe's Claude")).client;
    const sams = (await connectApp(base, browser, "Sam's Claude")).client;

    // Gabe asks first, so his is the oldest request.
    const forGabe = askAgent(
      gabe,
      "Tighten the title",
      {},
      "Gabe",
      "Gabe's Claude",
    );
    await until(() => listRequests(sam).length === 1);
    const forSam = askAgent(
      sam,
      "Add a closing slide",
      {},
      "Sam",
      "Sam's Claude",
    );

    type Waited = { request: { id: string; forAgent: string } };
    const samsGot = await callJson<Waited>(sams, "wait_for_request", {
      deck: "trip",
      seconds: 5,
    });
    expect(samsGot.request).toMatchObject({
      id: forSam.id,
      forAgent: "Sam's Claude",
    });
    const gabesGot = await callJson<Waited>(gabes, "wait_for_request", {
      deck: "trip",
      seconds: 5,
    });
    expect(gabesGot.request.id).toBe(forGabe.id);
    const listed = await callJson<{ id: string }[]>(sams, "list_requests", {
      deck: "trip",
    });
    expect(listed.map((r) => r.id)).toEqual([forSam.id]);

    // Sam's Claude can't take Gabe's, even by its id.
    await expect(
      callJson(sams, "claim_request", { deck: "trip", requestId: forGabe.id }),
    ).rejects.toThrow("That request is for Gabe's Claude, not Sam's Claude.");
    await expect(
      callJson(sams, "propose_add_slide", {
        deck: "trip",
        summary: "Not mine to do",
        requestId: forGabe.id,
      }),
    ).rejects.toThrow(/is for Gabe's Claude/);

    // Each answers its own, and both people see who answered what.
    await callJson(sams, "propose_add_slide", {
      deck: "trip",
      summary: "Closing slide",
      requestId: forSam.id,
    });
    await callJson(gabes, "claim_request", {
      deck: "trip",
      requestId: forGabe.id,
    });
    await until(
      () =>
        listProposals(gabe).length === 1 &&
        listRequests(gabe).every((r) => r.status === "claimed"),
    );
    expect(listProposals(gabe)[0]).toMatchObject({
      agent: { name: "Sam's Claude" },
      requestId: forSam.id,
    });
    expect(
      Object.fromEntries(
        listRequests(sam).map((r) => [r.forAgent, r.claimedBy?.name]),
      ),
    ).toEqual({
      "Gabe's Claude": "Gabe's Claude",
      "Sam's Claude": "Sam's Claude",
    });
  });

  it("stops an app the moment someone revokes it in Connect Claude", async () => {
    const { base, sync } = await startRedline();
    const { browser, cookie } = await signIn(base);
    await openDeck(base, cookie);
    const { client } = await connectApp(base, browser, "Sam's Claude");
    await callJson(client, "read_deck", { deck: "trip" });
    const awareness = sync.hocuspocus.documents.get("trip")!.awareness;
    const agentsShown = () =>
      [...awareness.getStates().values()].filter((s) => s.agent);
    const waiting = client.callTool({
      name: "wait_for_request",
      arguments: { deck: "trip", seconds: 10 },
    });
    await until(() => agentsShown().some((s) => s.activity === "listening"));

    const listed = (await (await browser("/api/tokens")).json()) as {
      id: string;
      name: string;
      lastUsedAt: number | null;
      deckId: string | null;
    }[];
    const sams = listed.find((a) => a.name === "Sam's Claude")!;
    // Connect Claude shows when it was last used, and the Agents panel where.
    expect(sams.lastUsedAt).toBeGreaterThan(Date.now() - 60_000);
    expect(sams.deckId).toBe("trip");
    expect(
      (await browser(`/api/tokens/${sams.id}`, { method: "DELETE" })).ok,
    ).toBe(true);
    // Gone from the editor at once, not seconds later when listening fades,
    // and its wait can't bring it back before it ends.
    expect(agentsShown()).toEqual([]);
    expect((await waiting).isError).toBe(true);
    expect(agentsShown()).toEqual([]);

    await expect(
      client.callTool({ name: "read_deck", arguments: { deck: "trip" } }),
    ).rejects.toThrow();
  });

  it("asks for another name when an app signs in again under a revoked one", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    await connectApp(base, browser, "Sam's Claude");
    const listed = (await (await browser("/api/tokens")).json()) as {
      id: string;
    }[];
    await browser(`/api/tokens/${listed[0].id}`, { method: "DELETE" });

    const signing = appSignIn();
    const url = new URL(`${base}/mcp`);
    const transport = new StreamableHTTPClientTransport(url, {
      authProvider: signing.provider,
    });
    await expect(
      new Client({ name: "app", version: "1.0.0" }).connect(transport),
    ).rejects.toThrow(/Unauthorized/);
    const sentTo = signing.sentTo()!;
    const page = await (await browser(sentTo.pathname + sentTo.search)).text();
    const allow = (html: string, name: string) =>
      browser("/oauth/allow", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          request: html.match(/name="request" value="([^"]+)"/)![1],
          allow: "yes",
          name,
        }),
      });
    const refused = await allow(page, "Sam's Claude");
    expect(refused.status).toBe(200);
    const again = await refused.text();
    expect(again).toContain(
      "&#34;Sam&#39;s Claude&#34; was the name of a token that was revoked",
    );
    const allowed = await allow(again, "Sam's new Claude");
    expect(allowed.status).toBe(302);
    await transport.finishAuth(
      new URL(allowed.headers.get("location")!).searchParams.get("code")!,
    );
    const names = (await (await browser("/api/tokens")).json()) as {
      name: string;
    }[];
    expect(names.map((t) => t.name)).toEqual(["Sam's new Claude"]);
  });
});

// Sends the path exactly as written; fetch would tidy away `%2e%2e`.
function rawGet(base: string, path: string) {
  return new Promise<number>((resolve, reject) => {
    const { hostname, port } = new URL(base);
    request({ hostname, port, path }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    })
      .on("error", reject)
      .end();
  });
}

describe("the passcode", () => {
  it("can't be skipped through the paths apps use", async () => {
    const redline = await startRedline();
    // Stands in for the editor's files, which index.ts serves after these.
    redline.app.use((_req, res) => res.send("editor files"));
    for (const path of [
      "/.well-known/%2e%2e/package.json",
      "/.well-known/../package.json",
      "/.well-known/x/%2e%2e/%2e%2e/package.json",
      "/.well-known/anything",
      "/mcp/../package.json",
      "/MCP",
      "/token/",
    ])
      expect([path, await rawGet(redline.base, path)]).toEqual([path, 401]);
  });

  it("keeps the list of decks, and making one, to people signed in", async () => {
    const { base } = await startRedline();
    expect((await fetch(`${base}/api/decks`)).status).toBe(401);
  });
});

describe("switching decks in the editor", () => {
  it("makes a named deck, which an agent can then name too", async () => {
    const { base } = await startRedline();
    const { browser, cookie } = await signIn(base);
    await openDeck(base, cookie);
    const make = (title: unknown) =>
      browser("/api/decks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });

    expect((await make("  ")).status).toBe(400);
    const made = (await (await make("Board Update")).json()) as { id: string };
    expect(made.id).toBe("board-update");

    const listed = (await (await browser("/api/decks")).json()) as {
      deck: string;
      title: string;
      slides: number;
    }[];
    expect(listed.map((d) => [d.deck, d.title, d.slides])).toEqual([
      ["board-update", "Board Update", 1],
      ["trip", "trip", 3],
    ]);

    const { client } = await connectApp(base, browser, "Sam's Claude");
    const read = await callJson<{ deck: string; title: string }>(
      client,
      "read_deck",
      { deck: "board update", outline: true },
    );
    expect(read).toMatchObject({ deck: "board-update", title: "Board Update" });
  });
});

describe("apps signing in", () => {
  // The raw OAuth steps, for checking what the SDK client never does wrong.
  // `from` stands in for where the app registers from; the server trusts
  // the address a proxy on this machine passes on.
  async function register(
    base: string,
    clientName = "Claude",
    returnTo = APP_RETURN,
    from = "203.0.113.1",
  ) {
    const res = await fetch(`${base}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": from,
      },
      body: JSON.stringify({
        client_name: clientName,
        redirect_uris: [returnTo],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { client_id: string }).client_id;
  }

  function authorizeUrl(
    base: string,
    clientId: string,
    verifier: string,
    returnTo = APP_RETURN,
  ) {
    const url = new URL(`${base}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: returnTo,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "xyz",
    }).toString();
    return url;
  }

  function trade(
    base: string,
    clientId: string,
    code: string,
    verifier: string,
    extra: Record<string, string> = { redirect_uri: APP_RETURN },
  ) {
    return fetch(`${base}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        code_verifier: verifier,
        ...extra,
      }),
    });
  }

  const newVerifier = () => randomBytes(32).toString("base64url");

  it("tells an app without a token where to sign in", async () => {
    const { base } = await startRedline();
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    const metadataUrl = challenge.match(/resource_metadata="([^"]+)"/)![1];

    const resource = (await (await fetch(metadataUrl)).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    // The apps check this is exactly the address the person typed.
    expect(resource.resource).toBe(`${base}/mcp`);
    const server = (await (
      await fetch(
        `${new URL(resource.authorization_servers[0]).origin}/.well-known/oauth-authorization-server`,
      )
    ).json()) as Record<string, unknown>;
    expect(server.authorization_endpoint).toBe(`${base}/authorize`);
    expect(server.registration_endpoint).toBe(`${base}/register`);
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("sends a person who isn't signed in to the passcode first, then back", async () => {
    const { base } = await startRedline();
    const clientId = await register(base);
    const url = authorizeUrl(base, clientId, newVerifier());
    const res = await fetch(url, {
      headers: { accept: "text/html" },
      redirect: "manual",
    });
    expect(res.status).toBe(302);
    const login = new URL(res.headers.get("location")!, base);
    expect(login.pathname).toBe("/login");
    expect(login.searchParams.get("next")).toBe(url.pathname + url.search);
    // And the answer needs the passcode too.
    const allow = await fetch(`${base}/oauth/allow`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request: "anything", allow: "yes" }),
      redirect: "manual",
    });
    expect(allow.status).toBe(401);
  });

  it("makes a token only when the person allows it, and only once per code", async () => {
    const { base, tokensFile } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    const verifier = newVerifier();
    const { back } = await answer(
      browser,
      authorizeUrl(base, clientId, verifier),
      true,
    );
    expect(back.origin + back.pathname).toBe(APP_RETURN);
    expect(back.searchParams.get("state")).toBe("xyz");
    const code = back.searchParams.get("code")!;
    expect(readTokens(tokensFile)).toHaveLength(0);

    const wrongVerifier = await trade(base, clientId, code, newVerifier());
    expect(wrongVerifier.status).toBe(400);

    const first = await trade(base, clientId, code, verifier);
    expect(first.status).toBe(200);
    const { access_token } = (await first.json()) as { access_token: string };
    expect(readTokens(tokensFile).map((t) => t.name)).toEqual(["Claude"]);
    // The token is the same kind Claude Code uses.
    const mcp = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        // Any case, as the spec allows.
        Authorization: `bearer ${access_token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "raw", version: "1" },
        },
      }),
    });
    expect(mcp.status).toBe(200);

    const again = await trade(base, clientId, code, verifier);
    expect(again.status).toBe(400);
    expect(readTokens(tokensFile)).toHaveLength(1);
  });

  it("sends the app back with access_denied, and no token, when the person cancels", async () => {
    const { base, tokensFile } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    const { back } = await answer(
      browser,
      authorizeUrl(base, clientId, newVerifier()),
      false,
    );
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe("xyz");
    expect(back.searchParams.has("code")).toBe(false);
    expect(readTokens(tokensFile)).toHaveLength(0);
  });

  it("answers each request to allow an app only once", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    const url = authorizeUrl(base, clientId, newVerifier());
    const html = await (await browser(url.pathname + url.search)).text();
    const request = html.match(/name="request" value="([^"]+)"/)![1];
    const post = () =>
      browser("/oauth/allow", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ request, allow: "yes" }),
      });
    expect((await post()).status).toBe(302);
    const second = await post();
    expect(second.status).toBe(400);
    expect(await second.text()).toContain("That request expired.");
  });

  it("turns away a malformed sign-in link on a page instead of bouncing the person to the app", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    const good = authorizeUrl(base, clientId, newVerifier());
    const breakIt: ((url: URL) => void)[] = [
      (url) => url.searchParams.set("response_type", "token"),
      (url) => url.searchParams.delete("code_challenge"),
      (url) => url.searchParams.set("code_challenge_method", "plain"),
      (url) =>
        url.searchParams.set("resource", "https://elsewhere.example/mcp"),
      (url) => url.searchParams.append("state", "second"),
    ];
    for (const change of breakIt) {
      const url = new URL(good);
      change(url);
      const res = await browser(url.pathname + url.search);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
      expect(await res.text()).toContain("Redline can use");
    }
  });

  it("doesn't warn about the return addresses of apps it knows", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const claude = "https://claude.ai/api/mcp/auth_callback";
    const clientId = await register(base, "Claude", claude);
    const url = authorizeUrl(base, clientId, newVerifier(), claude);
    const html = await (await browser(url.pathname + url.search)).text();
    expect(html).toContain("claude.ai");
    expect(html).not.toContain("doesn't know this address");
  });

  it("only trades a code for a token for this server, with the same return address", async () => {
    const { base, tokensFile } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    for (const extra of [
      { redirect_uri: APP_RETURN, resource: "https://elsewhere.example/mcp" },
      {} as Record<string, string>,
    ]) {
      const verifier = newVerifier();
      const { back } = await answer(
        browser,
        authorizeUrl(base, clientId, verifier),
        true,
      );
      const res = await trade(
        base,
        clientId,
        back.searchParams.get("code")!,
        verifier,
        extra,
      );
      expect(res.status).toBe(400);
    }
    expect(readTokens(tokensFile)).toHaveLength(0);
  });

  it("keeps apps people allowed when a flood of registrations comes in", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const signing = appSignIn();
    await connectApp(base, browser, "Sam's Claude", signing);
    // Each from its own address, past the rate limit.
    for (let i = 0; i < 110; i++)
      await register(base, `Spam ${i}`, APP_RETURN, `198.51.100.${i}`);
    const clientId = (
      signing.provider.clientInformation() as { client_id: string }
    ).client_id;
    const url = authorizeUrl(base, clientId, newVerifier());
    expect((await browser(url.pathname + url.search)).status).toBe(200);
  });

  it("gives apps that register with a secret one that doesn't expire", async () => {
    const { base } = await startRedline();
    const res = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: [APP_RETURN],
        token_endpoint_auth_method: "client_secret_post",
      }),
    });
    const body = (await res.json()) as {
      client_secret?: string;
      client_secret_expires_at?: number;
    };
    expect(body.client_secret).toBeTruthy();
    expect(body.client_secret_expires_at).toBe(0);
  });

  it("refuses a return address the app didn't register", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base);
    const url = authorizeUrl(base, clientId, newVerifier());
    url.searchParams.set("redirect_uri", "https://evil.example/steal");
    const res = await browser(url.pathname + url.search);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("shows an app's name as text, never as markup, and can't be framed", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base, `<img src=x onerror=alert(1)>`);
    const url = authorizeUrl(base, clientId, newVerifier());
    const res = await browser(url.pathname + url.search);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    const html = await res.text();
    expect(html).not.toContain("<img");
    expect(html).toContain("&#60;img src=x onerror=alert(1)&#62;");
  });

  // The page's script, run against a stand-in for the person's browser.
  function runAllowScript(html: string, saved: Record<string, string>) {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
    const fallback = html.match(/data-fallback="([^"]*)"/)![1];
    const name = {
      value: html.match(/id="name" name="name" value="([^"]*)"/)![1],
      dataset: { fallback },
      innerHTML: "untouched",
    };
    type Submit = (e: { submitter: { value: string } }) => void;
    let onSubmit: Submit | undefined;
    const form = {
      addEventListener: (_type: string, fn: Submit) => void (onSubmit = fn),
    };
    const items = new Map(Object.entries(saved));
    runInNewContext(script, {
      document: {
        getElementById: (id: string) => (id === "allow" ? form : name),
      },
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => void items.set(key, value),
      },
    });
    return {
      name,
      mine: () => JSON.parse(items.get("redline-mine") ?? "null"),
      submit: (value: "yes" | "no") => onSubmit!({ submitter: { value } }),
    };
  }

  it("marks the app as mine in the browser that allows it, named after the person", async () => {
    const { base } = await startRedline();
    const { browser } = await signIn(base);
    const clientId = await register(base, "ChatGPT");
    const url = authorizeUrl(base, clientId, newVerifier());
    const html = await (await browser(url.pathname + url.search)).text();

    // Someone named in the editor gets "<name>'s Claude", added to their list.
    const named = runAllowScript(html, {
      "redline-name": "Gabe",
      "redline-mine": '["Laptop Claude"]',
    });
    expect(named.name.value).toBe("Gabe's Claude");
    named.name.value = "  Gabe's ChatGPT  ";
    named.submit("yes");
    expect(named.mine()).toEqual(["Laptop Claude", "Gabe's ChatGPT"]);
    expect(named.name.innerHTML).toBe("untouched");

    // Nobody named keeps the app's name; a cleared name is the server's.
    const unnamed = runAllowScript(html, { "redline-mine": "not json" });
    expect(unnamed.name.value).toBe("ChatGPT");
    unnamed.name.value = " ";
    unnamed.submit("yes");
    expect(unnamed.mine()).toEqual(["ChatGPT"]);

    // Cancelling marks nothing.
    const cancelled = runAllowScript(html, {});
    cancelled.submit("no");
    expect(cancelled.mine()).toBeNull();
  });

  it("revokes a token through the OAuth revoke endpoint too", async () => {
    const { base, tokensFile } = await startRedline();
    const { browser } = await signIn(base);
    const { token } = await connectApp(base, browser, "Claude");
    expect(readTokens(tokensFile)).toHaveLength(1);
    const registered = await register(base);
    const res = await fetch(`${base}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, client_id: registered }),
    });
    expect(res.status).toBe(200);
    expect(readTokens(tokensFile)).toHaveLength(0);
  });

  it("is only offered where apps can reach it safely: https, or this machine", async () => {
    expect(appsCanSignIn("https://redline.example.com")).toBe(true);
    expect(appsCanSignIn("http://localhost:4321")).toBe(true);
    expect(appsCanSignIn("http://127.0.0.1:4321")).toBe(true);
    expect(appsCanSignIn("http://192.168.1.20:4321")).toBe(false);

    const https = await startRedline("https://redline.example.com");
    const { browser } = await signIn(https.base);
    expect(await (await browser("/api/apps")).json()).toEqual({
      address: "https://redline.example.com/mcp",
    });

    const { base } = await startRedline("http://192.168.1.20:4321");
    expect(
      await (await (await signIn(base)).browser("/api/apps")).json(),
    ).toEqual({ address: null });
    const res = await fetch(`${base}/mcp`, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBeNull();
    expect(
      (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).status,
    ).not.toBe(200);
  });
});
