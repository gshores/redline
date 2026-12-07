import { useEffect, useState } from "react";

interface Connected {
  id: string;
  name: string;
  color: string;
}

// What to tell Claude so it keeps answering requests from the Ask Claude panel.
export function askLoopPrompt(deckId: string) {
  return `Watch the Redline deck "${deckId}" for requests: call wait_for_request, claim_request the one you get, read the deck, propose edits with its requestId, then finish_request with a short note. Repeat until I stop you.`;
}

// Makes a token for this person's own Claude and shows the command to add it,
// and lists the agents that have tokens so any of them can be revoked.
export function ConnectClaude({ me, deckId }: { me: string; deckId: string }) {
  const [open, setOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [connected, setConnected] = useState<Connected[]>([]);

  const load = async () => {
    const res = await fetch("/api/tokens");
    if (res.ok) setConnected((await res.json()) as Connected[]);
  };

  useEffect(() => {
    if (open) void load();
  }, [open]);

  const create = async () => {
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name || `${me}'s Claude` }),
    });
    const body = (await res.json()) as { command?: string; error?: string };
    setCommand(body.command ?? null);
    setError(body.error ?? null);
    void load();
  };

  const revoke = async (agent: Connected) => {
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
          <p>
            Make a token for your Claude. Its suggestions will show under this
            name.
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
              <code>{command}</code>
              <button onClick={() => navigator.clipboard.writeText(command)}>
                Copy
              </button>
              <p>
                Then, so it answers what people ask in the Ask Claude panel,
                start Claude Code and tell it:
              </p>
              <code>{askLoopPrompt(deckId)}</code>
              <button
                onClick={() =>
                  navigator.clipboard.writeText(askLoopPrompt(deckId))
                }
              >
                Copy
              </button>
            </>
          )}
          {connected.length > 0 && (
            <>
              <p>Agents with a token:</p>
              <ul className="agents">
                {connected.map((agent) => (
                  <li key={agent.id}>
                    <span
                      className="agent-dot"
                      style={{ background: agent.color }}
                    />
                    <span className="agent-name">{agent.name}</span>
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
