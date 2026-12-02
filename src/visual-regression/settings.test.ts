import { describe, expect, it } from "vitest";
import { visualRegressionEnabled } from "./settings.ts";

describe("visualRegressionEnabled", () => {
  it("should be on only when VISUAL_REGRESSION_ENABLED is true", () => {
    expect(visualRegressionEnabled({ VISUAL_REGRESSION_ENABLED: "true" })).toBe(true);
    expect(visualRegressionEnabled({ VISUAL_REGRESSION_ENABLED: "TRUE" })).toBe(false);
    expect(visualRegressionEnabled({ VISUAL_REGRESSION_ENABLED: "1" })).toBe(false);
    expect(visualRegressionEnabled({})).toBe(false);
  });
});
