import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      // Test helpers and the tests themselves are not product code.
      exclude: ["**/*.test.ts", "packages/*/src/testing/**"],
      reporter: ["text"],
    },
  },
});
