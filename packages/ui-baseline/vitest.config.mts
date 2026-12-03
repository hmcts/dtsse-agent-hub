import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    testTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**"],
      // The command line, which only parses arguments and calls what the tests cover; the files the tests read; and
      // the report's templates and the stylesheets and script it copies for the browser, which no test runs.
      exclude: ["src/cli.ts", "src/compare/test-files/**", "src/report/views/**", "src/report/assets/**", "src/**/*.test.ts", "src/**/*.test-helper.ts"],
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
