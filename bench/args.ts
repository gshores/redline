// Command lines of `npm run bench` and `npm run bench:diff`.

export interface BenchArgs {
  label: string;
  // The folder holding the src/ to time; the working copy unless given.
  root: string | null;
  filter: string | null;
  quick: boolean;
  // Where a run started by bench:diff writes its samples.
  out: string | null;
}

export interface DiffArgs {
  base: string;
  // null for the working copy.
  head: string | null;
  filter: string | null;
  quick: boolean;
  rounds: number | null;
}

// Splits flags from positional arguments. Flags in `withValue` take the
// next argument.
function split(argv: string[], withValue: string[], alone: string[]) {
  const flags: Record<string, string | true> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (alone.includes(name)) flags[name] = true;
    else if (withValue.includes(name)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${arg} needs a value.`);
      flags[name] = value;
    } else throw new Error(`Unknown option ${arg}.`);
  }
  return { flags, positional };
}

const text = (value: string | true | undefined) =>
  typeof value === "string" ? value : null;

export function parseBenchArgs(argv: string[]): BenchArgs {
  const { flags, positional } = split(
    argv,
    ["root", "filter", "out"],
    ["quick"],
  );
  if (positional.length > 1)
    throw new Error("Usage: npm run bench -- [label] [--filter s] [--quick]");
  return {
    label: positional[0] ?? "latest",
    root: text(flags.root),
    filter: text(flags.filter),
    quick: flags.quick === true,
    out: text(flags.out),
  };
}

export function parseDiffArgs(argv: string[]): DiffArgs {
  const { flags, positional } = split(argv, ["filter", "rounds"], ["quick"]);
  if (positional.length < 1 || positional.length > 2)
    throw new Error(
      "Usage: npm run bench:diff -- <base-ref> [<head-ref>] [--filter s] [--quick] [--rounds n]",
    );
  const rounds = text(flags.rounds);
  if (rounds !== null && !/^[1-9]\d*$/.test(rounds))
    throw new Error("--rounds needs a whole number of at least 1.");
  return {
    base: positional[0],
    head: positional[1] ?? null,
    filter: text(flags.filter),
    quick: flags.quick === true,
    rounds: rounds === null ? null : Number(rounds),
  };
}
