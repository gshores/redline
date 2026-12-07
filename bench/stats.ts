// The numbers the bench reports, and how two runs are told apart.

export interface Summary {
  median: number;
  p10: number;
  p90: number;
}

export function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Nearest rank, so with only a few samples p10 and p90 are the smallest and
// largest seen rather than numbers no run produced.
export function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

export function summarize(samples: number[]): Summary {
  return {
    median: median(samples),
    p10: percentile(samples, 10),
    p90: percentile(samples, 90),
  };
}

export function changePercent(base: number, head: number): number {
  return base === 0 ? (head === 0 ? 0 : Infinity) : (head / base - 1) * 100;
}

export type Verdict = "faster" | "slower" | "within noise";

// A change is noise when the two runs' spreads (p10 to p90) overlap: on a
// busy machine one run can land anywhere in its spread. Changes under 1%
// are noise too, as heap sizes wobble that much from run to run.
export function verdict(base: number[], head: number[]): Verdict {
  const a = summarize(base);
  const b = summarize(head);
  if (a.p10 <= b.p90 && b.p10 <= a.p90) return "within noise";
  if (Math.abs(changePercent(a.median, b.median)) < 1) return "within noise";
  return b.median < a.median ? "faster" : "slower";
}

// Enough digits to compare, whatever the size.
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const abs = Math.abs(n);
  if (abs >= 1000) return Math.round(n).toLocaleString("en-US");
  if (abs >= 100) return n.toFixed(1);
  if (abs >= 1) return n.toFixed(2);
  return n.toPrecision(3);
}

export function formatChange(percent: number): string {
  if (!Number.isFinite(percent)) return "n/a";
  return `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
}

// A plain-text table: the first column left-aligned, the rest right-aligned.
export function table(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i].length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i])))
      .join("  ")
      .trimEnd();
  return [
    line(header),
    widths.map((w) => "-".repeat(w)).join("  "),
    ...rows.map(line),
  ].join("\n");
}
