import type { Environment } from "../auth/settings.ts";

/**
 * Off unless `VISUAL_REGRESSION_ENABLED=true`. Off, the menu item is hidden, every visual regression page answers 404,
 * its verifications are left out of the sidebar and its search, and the sweep does not run. Read per call from the
 * environment, because the chart's values reach `process.env` only once `instrumentation.ts` has loaded them.
 */
export function visualRegressionEnabled(env: Environment = process.env): boolean {
  return env.VISUAL_REGRESSION_ENABLED === "true";
}
