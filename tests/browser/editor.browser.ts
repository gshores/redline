import express from "express";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../../src/server/app";
import { addToken } from "../../src/server/tokens";
import { readDeck } from "../../src/shared/deck";
import { callJson, connectAgent } from "../helpers";

// The built editor, as `npm start` serves it, in headless Chrome driven over
// the DevTools protocol: what a person sees and clicks, not just the data
// underneath. `npm run test:browser` runs it; `npm test` stays fast without
// Chrome.

const CHROME = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
].find((path) => path && existsSync(path));

const DECK = "browser";
const WAIT_MS = 15_000;

// Kept to 4470-4479, so a Redline running on its usual port is never touched.
async function freePort(taken: number[] = []) {
  for (let port = 4470; port <= 4479; port++) {
    if (taken.includes(port)) continue;
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (free) {
      await new Promise((resolve) => probe.close(resolve));
      return port;
    }
  }
  throw new Error("Ports 4470 to 4479 are all taken.");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Page = Awaited<ReturnType<typeof openPage>>;

async function openPage(debugPort: number, url: string) {
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 100 && !target; i++) {
    target = await fetch(
      `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`,
      { method: "PUT" },
    )
      .then((res) => res.json())
      .catch(() => sleep(100).then(() => undefined));
  }
  if (!target) throw new Error("Chrome didn't open a page.");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  let lastId = 0;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    const waiting = pending.get(msg.id);
    if (!waiting) return;
    pending.delete(msg.id);
    if (msg.error) waiting.reject(new Error(JSON.stringify(msg.error)));
    else waiting.resolve(msg.result);
  });
  const send = <T>(method: string, params: object = {}) =>
    new Promise<T>((resolve, reject) => {
      const id = ++lastId;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await send<{
      result: { value: T };
      exceptionDetails?: { text: string };
    }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async <T>(expression: string, what: string): Promise<T> => {
    const until = Date.now() + WAIT_MS;
    for (;;) {
      const value = await evaluate<T>(expression).catch(() => undefined);
      if (value) return value;
      if (Date.now() > until) {
        const shown = await evaluate<string>(
          "location.href + '\\n' + document.body?.innerText.slice(0, 500)",
        ).catch((e) => String(e));
        throw new Error(`Waited too long for ${what}. The page:\n${shown}`);
      }
      await sleep(50);
    }
  };
  // A real mouse click in the middle of the element, so whatever covers it
  // or ignores clicks shows up as a failure. `element` is an expression.
  const click = async (element: string, what: string) => {
    const at = await waitFor<{ x: number; y: number }>(
      `(() => {
        const el = ${element};
        if (!el || el.disabled) return null;
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        return r.width && r.height
          ? { x: r.x + r.width / 2, y: r.y + r.height / 2 }
          : null;
      })()`,
      what,
    );
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button: "left",
        clickCount: type === "mouseMoved" ? 0 : 1,
      });
  };
  const key = async (
    key: string,
    keyCode: number,
    modifiers: number,
  ): Promise<void> => {
    for (const type of ["rawKeyDown", "keyUp"])
      await send("Input.dispatchKeyEvent", {
        type,
        key,
        code: key,
        windowsVirtualKeyCode: keyCode,
        modifiers,
      });
  };
  const type = (text: string) => send("Input.insertText", { text });
  // A headless page never has focus of its own, so keys would go nowhere.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const load = async (to: string) => {
    // Marks the page it's leaving, which also says it's loaded.
    await evaluate("window.leaving = true");
    await send("Page.navigate", { url: to });
    await waitFor(
      "!window.leaving && document.readyState === 'complete'",
      "the page to load",
    );
  };
  return {
    evaluate,
    waitFor,
    click,
    key,
    type,
    load,
    close: () => ws.close(),
  };
}

// An expression for the pending card with this summary.
const card = (summary: string) =>
  `[...document.querySelectorAll(".proposal")].find((c) => c.querySelector(".summary")?.textContent === ${JSON.stringify(summary)})`;
const button = (inside: string, label: string) =>
  `[...(${inside})?.querySelectorAll("button") ?? []].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const stageText = `document.querySelector(".stage")?.textContent ?? ""`;

describe.skipIf(!CHROME)("the editor in Chrome", () => {
  let dataDir: string;
  let redline: ReturnType<typeof createApp>;
  let chrome: ReturnType<typeof spawn>;
  let page: Page;
  let agent: Awaited<ReturnType<typeof connectAgent>>;
  let base: string;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "redline-browser-"));
    const dist = join(dataDir, "dist");
    await build({
      logLevel: "warn",
      build: { outDir: dist, emptyOutDir: true },
    });
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    redline = createApp({ dataDir: join(dataDir, "data"), origin: base });
    redline.app.use(express.static(dist));
    redline.httpServer.listen(port, "127.0.0.1");
    await new Promise((r) => redline.httpServer.once("listening", r));

    const debugPort = await freePort([port]);
    chrome = spawn(
      CHROME!,
      [
        "--headless=new",
        `--remote-debugging-port=${debugPort}`,
        `--user-data-dir=${join(dataDir, "chrome")}`,
        "--window-size=1440,900",
        "--no-first-run",
        "--no-default-browser-check",
        // GitHub's Ubuntu runners don't let Chrome build its sandbox.
        ...(process.env.CI ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    page = await openPage(debugPort, "about:blank");
    await page.load(`${base}/?deck=${DECK}`);
    await page.waitFor(`!!document.querySelector(".stage")`, "the slide");
    // The name decisions are made under.
    await page.click(`document.querySelector("input.me")`, "your name");
    await page.evaluate(`document.querySelector("input.me").select()`);
    await page.type("Jordan");

    const added = addToken(join(dataDir, "data", "tokens.json"), "Claude")!;
    agent = await connectAgent(`${base}/mcp`, added.token);
  }, 120_000);

  afterAll(async () => {
    await agent?.close();
    page?.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise((r) => chrome.once("exit", r));
      chrome.kill();
      await exited;
    }
    if (redline) {
      redline.sync.hocuspocus.closeConnections();
      redline.httpServer.closeAllConnections();
      await new Promise((r) => redline.httpServer.close(r));
    }
    if (dataDir)
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  }, 30_000);

  const titleBox = async () => {
    const { slides } = await callJson<{
      slides: { boxes: { id: string; version: string; text: string }[] }[];
    }>(agent, "read_deck", { deck: DECK });
    return slides[0].boxes[0];
  };
  const propose = async (summary: string, text: string) => {
    const title = await titleBox();
    return callJson<{ proposalId: string }>(agent, "propose_update_box", {
      deck: DECK,
      summary,
      boxId: title.id,
      baseVersion: title.version,
      changes: { text },
    });
  };
  const deckTitle = async () => {
    const { id } = await titleBox();
    return redline.sync.decks.withDeck(DECK, (doc) =>
      readDeck(doc).slides[0].elements.find((el) => el.id === id),
    );
  };

  it("shows an agent's suggestion as a card, and changes the slide only when a person accepts it", async () => {
    const before = (await titleBox()).text;
    const { proposalId } = await propose("Retitle", "Hello from the agent");
    await page.waitFor(`!!${card("Retitle")}`, "the agent's card");
    expect(await page.evaluate(stageText)).toContain(before);
    expect(await page.evaluate(stageText)).not.toContain(
      "Hello from the agent",
    );
    expect(await deckTitle()).toMatchObject({ text: before });

    await page.click(button(card("Retitle"), "Accept"), "Accept");
    await page.waitFor(`!(${card("Retitle")})`, "the card to go");
    await page.waitFor(
      `(${stageText}).includes("Hello from the agent")`,
      "the new title on the slide",
    );
    expect(await deckTitle()).toMatchObject({ text: "Hello from the agent" });
    const { decided } = await callJson<{ decided: object[] }>(
      agent,
      "wait_for_decision",
      { deck: DECK, proposalIds: [proposalId], seconds: 5 },
    );
    expect(decided).toMatchObject([
      { id: proposalId, status: "accepted", decidedBy: "Jordan" },
    ]);
  });

  it("sends the note a person rejects a suggestion with back to the agent", async () => {
    const { proposalId } = await propose("Shout", "HELLO");
    await page.waitFor(`!!${card("Shout")}`, "the agent's card");
    await page.click(button(card("Shout"), "Reject"), "Reject");
    await page.waitFor(
      `document.activeElement?.getAttribute("aria-label") === "Why reject it? Optional, the agent reads it"`,
      "the note box",
    );
    await page.type("Too loud");
    await page.click(
      button(`${card("Shout")}?.querySelector(".reject-note")`, "Reject"),
      "Reject with the note",
    );
    await page.waitFor(`!(${card("Shout")})`, "the card to go");

    const { decided } = await callJson<{ decided: object[] }>(
      agent,
      "wait_for_decision",
      { deck: DECK, proposalIds: [proposalId], seconds: 5 },
    );
    expect(decided).toMatchObject([
      { id: proposalId, status: "rejected", note: "Too loud" },
    ]);
    expect(await deckTitle()).toMatchObject({ text: "Hello from the agent" });
    expect(await page.evaluate(stageText)).not.toContain("HELLO");
  });

  it("shows the agent working from a note until its revision takes the note's place", async () => {
    const { proposalId } = await propose("Whisper", "hello");
    await page.waitFor(`!!${card("Whisper")}`, "the agent's card");
    await page.click(button(card("Whisper"), "Reject"), "Reject");
    await page.waitFor(
      `document.activeElement?.getAttribute("aria-label") === "Why reject it? Optional, the agent reads it"`,
      "the note box",
    );
    await page.type("Too quiet");
    await page.click(
      button(`${card("Whisper")}?.querySelector(".reject-note")`, "Reject"),
      "Reject with the note",
    );
    const sentBack = `[...document.querySelectorAll(".sent-back")].find((c) => c.querySelector(".summary")?.textContent === "Whisper")`;
    const status = `${sentBack}?.querySelector(".note-status")?.textContent`;
    await page.waitFor(
      `${status} === "Waiting for Claude to read your note"`,
      "the note waiting for the agent",
    );

    await callJson(agent, "wait_for_decision", {
      deck: DECK,
      proposalIds: [proposalId],
      seconds: 5,
    });
    await page.waitFor(
      `${status} === "Claude got your note · revising…"`,
      "the agent revising",
    );
    await page.waitFor(
      `document.querySelector(".live-strip")?.textContent.includes("revising")`,
      "the agent revising in the header",
    );

    const title = await titleBox();
    await callJson(agent, "propose_update_box", {
      deck: DECK,
      summary: "Speak up",
      boxId: title.id,
      baseVersion: title.version,
      changes: { text: "Hello there" },
      revises: proposalId,
    });
    await page.waitFor(
      `!(${sentBack}) && ${card("Speak up")}?.classList.contains("answers-note")`,
      "the revision in the note's place",
    );
    expect(await page.evaluate(`${card("Speak up")}.textContent`)).toContain(
      "Revised after Jordan: “Too quiet”",
    );
  });

  it("folds the toolbar, remembers it, and opens it again with Ctrl+F1", async () => {
    const folded = `document.querySelector(".ribbon-shell")?.classList.contains("folded")`;
    expect(await page.evaluate(folded)).toBe(false);
    await page.click(
      `document.querySelector('[aria-label="Hide the toolbar"]')`,
      "Hide the toolbar",
    );
    await page.waitFor(folded, "the toolbar to fold");
    await page.waitFor(
      `!!document.querySelector('[aria-label="Show the toolbar"]')`,
      "the button to show it again",
    );

    await page.load(`${base}/?deck=${DECK}`);
    await page.waitFor(folded, "the toolbar to stay folded");
    // React listens for keys just after the toolbar first shows.
    await page.evaluate(
      "new Promise((r) => requestAnimationFrame(() => setTimeout(r)))",
    );
    const CTRL = 2;
    await page.key("F1", 112, CTRL);
    await page.waitFor(`!(${folded})`, "Ctrl+F1 to open the toolbar");
  });
});
