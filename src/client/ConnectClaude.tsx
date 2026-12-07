import { useEffect, useState } from "react";
import type { AgentInfo } from "../shared/presence";
import { lastActive } from "./AgentsPanel";

// What to tell Claude so it keeps answering requests from the Ask Claude panel.
function askLoopPrompt(deckId: string) {
  return `Watch the Redline deck "${deckId}" for requests: call wait_for_request, claim_request the one you get, read the deck, propose edits with its requestId, then finish_request with a short note. Repeat until I stop you.`;
}

function CopyLine({ text }: { text: string }) {
  return (
    <>
      <code>{text}</code>
      <button onClick={() => navigator.clipboard.writeText(text)}>Copy</button>
    </>
  );
}

// Shows each way to connect an AI to this Redline, and lists the agents that
// are connected so any of them can be revoked. A star marks the ones that are
// mine in this browser.
export function ConnectClaude(props: {
  me: string;
  deckId: string;
  mine: string[];
  onMine: (name: string, mine: boolean) => void;
}) {
  const { me, deckId, mine, onMine } = props;
  const [open, setOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [connected, setConnected] = useState<AgentInfo[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [appAddress, setAppAddress] = useState<string | null>(null);

  const load = async () => {
    const res = await fetch("/api/tokens");
    if (res.ok) setConnected((await res.json()) as AgentInfo[]);
    setNow(Date.now());
  };

  useEffect(() => {
    if (!open) return;
    void load();
    void fetch("/api/apps")
      .then((res) => (res.ok ? res.json() : { address: null }))
      .then((body: { address: string | null }) => setAppAddress(body.address));
  }, [open]);

  const create = async () => {
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name || `${me}'s Claude` }),
    });
    const body = (await res.json()) as {
      name?: string;
      command?: string;
      error?: string;
    };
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
    <div className="connect">
      <button className="primary" onClick={() => setOpen(!open)}>
        Connect Claude
      </button>
      {open && (
        <div className="popover">
          {appAddress && (
            <>
              <p>
                <strong>Claude app or ChatGPT:</strong> add a custom connector
                with this address, then sign in and allow it when asked.
              </p>
              <CopyLine text={appAddress} />
            </>
          )}
          <p>
            <strong>Claude Code:</strong> make a token. Its suggestions will
            show under this name.
          </p>
          <input
            placeholder={`${me}'s Claude`}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button onClick={create}>Make token</button>
          {error && <p className="token-error">{error}</p>}
          {command && (
            <>
              <p>
                Run this in your terminal. It's only shown now, so copy it
                before you close this.
              </p>
              <CopyLine text={command} />
            </>
          )}
          <p>So it answers what people ask in the Ask Claude panel, tell it:</p>
          <CopyLine text={askLoopPrompt(deckId)} />
          {connected.length > 0 && (
            <>
              <p>Connected agents:</p>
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
            </>
          )}
        </div>
      )}
    </div>
  );
}
