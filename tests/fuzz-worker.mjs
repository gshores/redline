// Worker threads don't take tsx's --import flag, so register it here and then
// load the TypeScript worker.
import { register } from "tsx/esm/api";

register();
await import("./fuzz-worker.ts");
