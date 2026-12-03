import { describe, expect, it } from "vitest";
import { specFor } from "./service.test-helper.ts";
import { capturedSide, runSpecSchema, sideUrl } from "./spec.ts";

describe("runSpecSchema", () => {
  it("should accept the spec the hub builds", () => {
    // Arrange
    const spec = specFor("https://service.test");

    // Act
    const parsed = runSpecSchema.safeParse(spec);

    // Assert
    expect(parsed.success).toBe(true);
  });

  it("should refuse a spec with a field it does not know", () => {
    // Arrange
    const spec = { ...specFor("https://service.test"), surprise: true };

    // Act
    const parsed = runSpecSchema.safeParse(spec);

    // Assert
    expect(parsed.success).toBe(false);
  });
});

describe("sideUrl and capturedSide", () => {
  const spec = specFor("https://old.test", { target_url: "https://new.test" });

  it("should name each side's address", () => {
    expect(sideUrl(spec, "reference")).toBe("https://old.test");
    expect(sideUrl(spec, "target")).toBe("https://new.test");
  });

  it("should capture the reference for a baseline and the target for a check", () => {
    expect(capturedSide({ ...spec, kind: "baseline" })).toBe("reference");
    expect(capturedSide({ ...spec, kind: "check" })).toBe("target");
  });
});
