import { renameSync, writeFileSync } from "node:fs";

// Written beside the file, then renamed over it, so a crash or full disk
// mid-write leaves the old file whole rather than half of the new one.
export function writeFileAtomically(file: string, data: string | Uint8Array) {
  const partial = `${file}.${process.pid}.tmp`;
  writeFileSync(partial, data);
  renameSync(partial, file);
}
