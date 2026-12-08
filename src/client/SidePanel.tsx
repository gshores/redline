import { memo, type ReactNode } from "react";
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

// Part of the editor that stays hidden, like a side tab that isn't open or
// the whole editor behind a slide show, keeps what it last drew instead of
// redrawing on every change: on a big deck, redrawing the hidden tabs, like
// Checks with its hundreds of issues, was much of each keystroke. It stays
// mounted, so what it holds, like a half-typed reject note, is still there
// when it's shown, and it catches up then.
export const unchangedWhileHidden = (
  before: { hidden: boolean },
  after: { hidden: boolean },
) => before.hidden && after.hidden;

export const KeepWhileHidden = memo(function KeepWhileHidden({
  children,
}: {
  children: ReactNode;
  hidden: boolean;
}) {
  return children;
}, unchangedWhileHidden);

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
          <KeepWhileHidden hidden={t.id !== tab}>{t.content}</KeepWhileHidden>
        </div>
      ))}
    </aside>
  );
}
