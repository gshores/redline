import { useEffect, useRef, useState } from "react";
import { MAX_TITLE } from "../shared/deck";
import { ago } from "./AgentsPanel";
import { dismisses } from "./dismiss";

// One deck as GET /api/decks lists it.
interface DeckInfo {
  deck: string;
  title: string;
  slides: number;
  people: string[];
  changedAt: string;
}

export function deckHref(deckId: string): string {
  return `?deck=${encodeURIComponent(deckId)}`;
}

// "12 slides · changed 5 min ago · Riley, Sam here"
export function deckDetails(d: DeckInfo, now: number): string {
  return [
    d.slides === 1 ? "1 slide" : `${d.slides} slides`,
    `changed ${ago(Date.parse(d.changedAt), now)}`,
    ...(d.people.length ? [`${d.people.join(", ")} here`] : []),
  ].join(" · ");
}

// The current deck's name, which opens a list of every deck to switch to,
// and ways to rename this one or make a new one. Decks are plain links, so
// each can be opened in a new tab and every deck has an address to share.
export function DeckMenu(props: {
  deckId: string;
  title: string;
  // Null until the deck has loaded.
  onRename: ((title: string) => void) | null;
}) {
  const { deckId, title, onRename } = props;
  const [open, setOpen] = useState(false);
  const [decks, setDecks] = useState<DeckInfo[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [rename, setRename] = useState(title);
  const [newTitle, setNewTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onEvent = (e: Event) => {
      if (!dismisses(e as KeyboardEvent, box.current)) return;
      // Escape closes this, not the box selection behind it too.
      if (e.type === "keydown") {
        e.stopPropagation();
        button.current?.focus();
      }
      setOpen(false);
    };
    window.addEventListener("keydown", onEvent, true);
    window.addEventListener("pointerdown", onEvent, true);
    return () => {
      window.removeEventListener("keydown", onEvent, true);
      window.removeEventListener("pointerdown", onEvent, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void fetch("/api/decks")
      .then((res) => (res.ok ? (res.json() as Promise<DeckInfo[]>) : []))
      .then((found) => {
        setDecks(found);
        setNow(Date.now());
      })
      .catch(() => setDecks([]));
  }, [open]);

  const toggle = () => {
    if (!open) {
      setRename(title);
      setError(null);
    }
    setOpen(!open);
  };

  const create = async () => {
    try {
      const res = await fetch("/api/decks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });
      const body = (await res.json()) as { id?: string; error?: string };
      if (body.id) location.assign(deckHref(body.id));
      else setError(body.error ?? "Couldn't make the deck.");
    } catch {
      setError("Couldn't reach Redline. Try again.");
    }
  };

  return (
    <div className="deck-menu" ref={box}>
      <button
        ref={button}
        className="deck-button"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Switch decks, or make a new one"
        onClick={toggle}
      >
        <span className="deck-title">{title}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="popover" role="dialog" aria-label="Decks">
          <section>
            <h4>Decks</h4>
            {decks === null ? (
              <p className="hint">Loading…</p>
            ) : (
              <ul className="deck-list">
                {decks.map((d) => (
                  <li key={d.deck}>
                    <a
                      href={deckHref(d.deck)}
                      aria-current={d.deck === deckId ? "page" : undefined}
                    >
                      <span className="deck-title">{d.title}</span>
                      <span className="hint">{deckDetails(d, now)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h4>New deck</h4>
            <form
              className="token-row"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <input
                aria-label="New deck's name"
                placeholder="Name it"
                maxLength={MAX_TITLE}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
              />
              <button type="submit" disabled={!newTitle.trim()}>
                Make deck
              </button>
            </form>
            {error && <p className="token-error">{error}</p>}
          </section>
          {onRename && (
            <section>
              <h4>Rename this deck</h4>
              <form
                className="token-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  onRename(rename);
                  setOpen(false);
                  button.current?.focus();
                }}
              >
                <input
                  aria-label="This deck's name"
                  maxLength={MAX_TITLE}
                  value={rename}
                  onChange={(e) => setRename(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={!rename.trim() || rename.trim() === title}
                >
                  Rename
                </button>
              </form>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
