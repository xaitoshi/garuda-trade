import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "packages/*/test/**/*.test.tsx", "packages/tgbot/test/**/*.test.js"],
    environment: "node",
  },
});
