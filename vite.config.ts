import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["tests/**/*.test.ts"],
    // Long enough for a busy machine running the files in parallel, short
    // enough that a hang shows up quickly. Fuzz-sized tests set their own.
    testTimeout: 30_000,
  },
});
