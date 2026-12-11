import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // The process entry, which only reads the environment, wires the real hub and engine to the run and exits.
      exclude: ["src/main.ts", "src/**/*.test.ts", "src/**/*.test-helper.ts"],
      reporter: ["lcov", "text"],
      reportsDirectory: "coverage",
      thresholds: {
        statements: 95,
        lines: 95,
        branches: 90,
        functions: 95
      }
    }
  }
});
