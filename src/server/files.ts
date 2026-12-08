import {
  closeSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";

// On Windows, antivirus, the search indexer or OneDrive can hold a file for
// a moment, and renaming over it fails until they let go.
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_TRIES = 6;
const RENAME_WAIT_MS = 10;

// Waits without giving up the thread, as saving on shutdown has to finish
// before the process exits.
function pause(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Written beside the file, then renamed over it, so a crash or full disk
// mid-write leaves the old file whole rather than half of the new one. The
// new file is flushed to disk first: otherwise after a power cut the rename
// can be there while the data isn't, leaving a file that can't be read.
export function writeFileAtomically(file: string, data: string | Uint8Array) {
  const partial = `${file}.${process.pid}.tmp`;
  const bytes = typeof data === "string" ? Buffer.from(data) : data;
  const fd = openSync(partial, "w");
  try {
    try {
      for (let done = 0; done < bytes.length;)
        done += writeSync(fd, bytes, done);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(partial, file);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "";
        if (!BUSY.has(code) || attempt >= RENAME_TRIES) throw error;
        pause(RENAME_WAIT_MS * 2 ** attempt);
      }
    }
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}
