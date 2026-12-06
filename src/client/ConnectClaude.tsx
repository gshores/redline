import { useState } from "react";

// What to tell Claude so it keeps answering requests from the Ask Claude panel.
export function askLoopPrompt(deckId: string) {
  return `Watch the Redline deck "${deckId}" for requests: call wait_for_request, claim_request the one you get, read the deck, propose edits with its requestId, then finish_request with a short note. Repeat until I stop you.`;
}

// Makes a token for this person's own Claude and shows the command to add it.
export function ConnectClaude({ me, deckId }: { me: string; deckId: string }) {
  const [open, setOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [name, setName] = useState("");

  const create = async () => {
    const res = await fetch("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name || `${me}'s Claude` }),
    });
    setCommand(((await res.json()) as { command: string }).command);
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
          {command && (
            <>
              <p>Run this in your terminal:</p>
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
        </div>
      )}
    </div>
  );
}
