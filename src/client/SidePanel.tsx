import type { ReactNode } from "react";
import type { SideTab } from "./sideTabs";

interface Tab {
  id: SideTab;
  label: string;
  // Shown on the tab, so what's waiting is seen from any other tab.
  count?: number;
  // "bad" for problems, "waiting" for things a person should decide on.
  tone?: "bad" | "waiting";
  // Something happening right now, shown as a pulsing dot with this title.
  live?: string | null;
  content: ReactNode;
}

// The right-hand panel: one tab at a time instead of one long stack. Every
// tab stays mounted, so a half-typed request or reject note survives a switch.
export function SidePanel({
  tab,
  onTab,
  tabs,
}: {
  tab: SideTab;
  onTab: (tab: SideTab) => void;
  tabs: Tab[];
}) {
  return (
    <aside className="side">
      <div className="side-tabs" role="tablist" aria-label="Side panel">
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`side-tab-${t.id}`}
            role="tab"
            aria-selected={t.id === tab}
            aria-controls={`side-body-${t.id}`}
            className={t.id === tab ? "side-tab on" : "side-tab"}
            onClick={() => onTab(t.id)}
          >
            {t.label}
            {t.count ? (
              <span className={`count${t.tone ? ` ${t.tone}` : ""}`}>
                {t.count}
              </span>
            ) : null}
            {t.live && (
              <span className="live-dot" title={t.live} aria-label={t.live} />
            )}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          id={`side-body-${t.id}`}
          role="tabpanel"
          aria-labelledby={`side-tab-${t.id}`}
          className={`side-body ${t.id}`}
          hidden={t.id !== tab}
        >
          {t.content}
        </div>
      ))}
    </aside>
  );
}
