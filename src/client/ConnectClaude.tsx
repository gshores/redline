import { useEffect, useRef, useState } from "react";
import type { AgentInfo } from "../shared/presence";
import { lastActive } from "./AgentsPanel";
import { dismisses } from "./dismiss";

// How to name the deck to Claude. Its id too, as two decks may share a name.
function deckName(title: string, deckId: string) {
  return title === deckId ? `"${deckId}"` : `"${title}" (id ${deckId})`;
}

// What to tell Claude so it works on this deck.
export function workOnPrompt(title: string, deckId: string) {
  return `Work on the Redline deck ${deckName(title, deckId)}.`;
}

// What to tell Claude so it keeps answering requests from the Ask Claude panel.
export function askLoopPrompt(title: string, deckId: string) {
  return `Watch the Redline deck ${deckName(title, deckId)} for requests: call wait_for_request, claim_request the one you get, read the deck, propose edits with its requestId, then finish_request with a short note. Repeat until I stop you.`;
}

function CopyLine({ text }: { text: string }) {
  return (
    <div className="copy-line">
      <code>{text}</code>
      <button onClick={() => navigator.clipboard.writeText(text)}>Copy</button>
    </div>
  );
}

// Shows each way to connect an AI to this Redline, and lists the agents that
// are connected so any of them can be revoked. A star marks the ones that are
// mine in this browser.
export function ConnectClaude(props: {
  me: string;
  deckId: string;
  deckTitle: string;
  mine: string[];
  onMine: (name: string, mine: boolean) => void;
}) {
  const { me, deckId, deckTitle, mine, onMine } = props;
  const [open, setOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [connected, setConnected] = useState<AgentInfo[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [appAddress, setAppAddress] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The command holds a token, which is shown only the once: closing the
  // popover forgets it.
  const close = () => {
    setOpen(false);
    setCommand(null);
  };

  useEffect(() => {
    if (!open) return;
    const onEvent = (e: Event) => {
      if (!dismisses(e as KeyboardEvent, box.current)) return;
      // Escape closes this, not the box selection behind it too.
      if (e.type === "keydown") e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onEvent, true);
    window.addEventListener("pointerdown", onEvent, true);
    return () => {
      window.removeEventListener("keydown", onEvent, true);
      window.removeEventListener("pointerdown", onEvent, true);
    };
  }, [open]);

  const load = async () => {
    try {
      const res = await fetch("/api/tokens");
      if (res.ok) setConnected((await res.json()) as AgentInfo[]);
      setNow(Date.now());
    } catch {
      // Offline for now; the list is read again next time it's opened.
    }
  };

  useEffect(() => {
    if (!open) return;
    void load();
    void fetch("/api/apps")
      .then((res) => (res.ok ? res.json() : { address: null }))
      .then((body: { address: string | null }) => setAppAddress(body.address))
      .catch(() => setAppAddress(null));
  }, [open]);

  const create = async () => {
    let body: { name?: string; command?: string; error?: string };
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name || `${me}'s Claude` }),
      });
      body = (await res.json()) as typeof body;
    } catch {
      body = { error: "Couldn't reach Redline. Try again." };
    }
    if (body.name) onMine(body.name, true);
    setCommand(body.command ?? null);
    setError(body.error ?? null);
    void load();
  };

  const revoke = async (agent: AgentInfo) => {
    if (!confirm(`Revoke ${agent.name}'s token? It stops working right away.`))
      return;
    await fetch(`/api/tokens/${agent.id}`, { method: "DELETE" });
    void load();
  };

  return (
    <div className="connect" ref={box}>
      <button
        className="primary"
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        Connect Claude
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Connect Claude">
          {appAddress && (
            <section>
              <h4>Claude app or ChatGPT</h4>
              <p className="hint">
                Add a custom connector with this address, then sign in and allow
                it.
              </p>
              <CopyLine text={appAddress} />
            </section>
          )}
          <section>
            <h4>Claude Code</h4>
            <p className="hint">
              Make a token. Suggestions show under this name.
            </p>
            <form
              className="token-row"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <input
                aria-label="Agent name"
                placeholder={`${me}'s Claude`}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button type="submit">Make token</button>
            </form>
            {error && <p className="token-error">{error}</p>}
            {command && (
              <>
                <p className="hint">
                  Run this in a terminal. It's shown only now, so copy it.
                </p>
                <CopyLine text={command} />
              </>
            )}
          </section>
          <section>
            <h4>Point it at this deck</h4>
            <p className="hint">
              Once it's connected, start with this, then say what you want:
            </p>
            <CopyLine text={workOnPrompt(deckTitle, deckId)} />
          </section>
          <details>
            <summary>Have it answer Ask Claude requests</summary>
            <p className="hint">Tell it this, and it keeps watching:</p>
            <CopyLine text={askLoopPrompt(deckTitle, deckId)} />
          </details>
          {connected.length > 0 && (
            <section>
              <h4>Connected agents ({connected.length})</h4>
              <ul className="agents">
                {connected.map((agent) => (
                  <li key={agent.id}>
                    <span
                      className="agent-dot"
                      style={{ background: agent.color }}
                    />
                    <span className="agent-name">{agent.name}</span>
                    <span className="agent-seen">
                      {lastActive(agent.lastUsedAt, now)}
                    </span>
                    <button
                      className={
                        mine.includes(agent.name) ? "star mine" : "star"
                      }
                      aria-pressed={mine.includes(agent.name)}
                      title={
                        mine.includes(agent.name)
                          ? "Mine. Click to unmark it."
                          : "Mark it as mine"
                      }
                      onClick={() =>
                        onMine(agent.name, !mine.includes(agent.name))
                      }
                    >
                      {mine.includes(agent.name) ? "★" : "☆"}
                    </button>
                    <button onClick={() => revoke(agent)}>Revoke</button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
