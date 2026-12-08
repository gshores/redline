import type * as Y from "yjs";
import { refreshNumber } from "../shared/links";
import type { LintIssue } from "../shared/lint";

export function LintPanel({
  doc,
  issues,
  onShow,
}: {
  doc: Y.Doc;
  issues: LintIssue[];
  onShow: (issue: LintIssue) => void;
}) {
  return (
    <section className="panel lint">
      <h3>
        Checks{" "}
        <span className={`count${issues.length ? " bad" : ""}`}>
          {issues.length}
        </span>
      </h3>
      {issues.length === 0 && (
        <p className="hint">Every linked number matches its source cell.</p>
      )}
      {issues.map((issue, i) => (
        <div
          key={i}
          className={`issue ${issue.kind}`}
          onClick={() => onShow(issue)}
        >
          {/* A button so the keyboard reaches it; its click goes on to the
              row. */}
          <button className="row-button">
            <span className="where">Slide {issue.slideNumber}</span>{" "}
            {issue.message}
          </button>
          {issue.kind === "number" &&
            issue.expected &&
            issue.linkIndex !== undefined && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  refreshNumber(doc, issue.elementId, issue.linkIndex!);
                }}
              >
                Use {issue.expected}
              </button>
            )}
        </div>
      ))}
    </section>
  );
}
