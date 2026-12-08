import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["packages/*/src/**/*.ts"],
      // Test helpers and the tests themselves are not product code.
      // The live check talks to a real API, so no test can run it.
      exclude: ["**/*.test.ts", "packages/*/src/testing/**", "packages/model/src/smoke.ts"],
      reporter: ["text"],
      // The parts where a missed line is a missed guard. The run fails if any
      // of them drops below the floor.
      thresholds: {
        "packages/pipeline/src/gate/**": { lines: 90 },
        "packages/pipeline/src/runtime/**": { lines: 90 },
        "packages/pipeline/src/diff/**": { lines: 90 },
        "packages/pipeline/src/render/**": { lines: 90 },
        "packages/model/src/**": { lines: 90 },
      },
    },
  },
});
