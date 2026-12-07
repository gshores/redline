// Copies the code at a git ref into a folder, so the bench and the
// behavior check can import it by path next to the working copy's.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// What the bench and checks can load: shared and server code, the client's
// plain TypeScript (no React components), and the fuzzer they time.
export function codePaths(files: string[]): string[] {
  return files.filter(
    (f) =>
      f.startsWith("src/shared/") ||
      f.startsWith("src/server/") ||
      (/^src\/client\/[^/]+\.ts$/.test(f) && !f.endsWith(".d.ts")) ||
      f === "tests/fuzz.ts" ||
      f === "tests/random.ts",
  );
}

// A name for a ref that can go in a file name.
export function refLabel(ref: string): string {
  return ref.replace(/[^A-Za-z0-9._-]+/g, "_");
}

// The folder must be inside the repo (and outside node_modules), so the old
// code loads the same copy of Yjs as the new.
export function extractRef(ref: string, dir: string): void {
  try {
    execFileSync("git", [
      "rev-parse",
      "--verify",
      "--quiet",
      `${ref}^{commit}`,
    ]);
  } catch {
    throw new Error(`"${ref}" isn't a commit git knows.`);
  }
  const files = codePaths(
    execFileSync("git", [
      "ls-tree",
      "-r",
      "--name-only",
      ref,
      "--",
      "src",
      "tests",
    ])
      .toString()
      .split("\n")
      .filter(Boolean),
  );
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "code.tar"),
    execFileSync("git", ["archive", "--format=tar", ref, ...files], {
      maxBuffer: 1 << 30,
    }),
  );
  execFileSync("tar", ["-xf", "code.tar"], { cwd: dir });
  rmSync(join(dir, "code.tar"));
}
