import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  test: {
    // `npm run test:browser` drives the built editor in Chrome, which `npm
    // test` leaves out to stay fast and run anywhere.
    include:
      mode === "browser"
        ? ["tests/browser/*.browser.ts"]
        : ["tests/**/*.test.ts"],
    // Long enough for a busy machine running the files in parallel, short
    // enough that a hang shows up quickly. Fuzz-sized tests set their own.
    // Chrome shares the machine with whatever else is running, so its steps
    // get more room than unit tests.
    testTimeout: mode === "browser" ? 90_000 : 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      // The text table gives a total per folder: src/shared, src/server and
      // src/client.
      reporter: ["text", "json-summary", "html"],
    },
  },
}));
