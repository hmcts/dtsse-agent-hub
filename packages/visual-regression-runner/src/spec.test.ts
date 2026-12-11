import { describe, expect, it } from "vitest";
import { specFor } from "./service.test-helper.ts";
import { capturedUrl, runSpecSchema, scopeLabel, withoutTrailingSlashes } from "./spec.ts";

describe("runSpecSchema", () => {
  it("should accept the spec the hub builds", () => {
    // Arrange
    const spec = specFor({ seeds: { leftover: [{ service: "pip", token: "uib0a1b2c" }], active: [{ service: "cath", token: "uicabcdefgh1" }] } });

    // Act
    const parsed = runSpecSchema.safeParse(spec);

    // Assert
    expect(parsed.success).toBe(true);
  });

  it("should refuse a spec with a field it does not know", () => {
    // Arrange
    const spec = { ...specFor(), surprise: true };
    const secrets = { ...specFor(), secrets: { ...specFor().secrets, surprise: "x" } };

    // Act
    const parsed = [runSpecSchema.safeParse(spec), runSpecSchema.safeParse(secrets)];

    // Assert
    expect(parsed.map((result) => result.success)).toEqual([false, false]);
  });

  it("should refuse a spec missing a secret, an endpoint or a seed service it does not know", () => {
    // Arrange
    const { idam_user: _, ...secrets } = specFor().secrets;
    const specs = [
      { ...specFor(), secrets },
      { ...specFor(), endpoints: { cath_api: "https://cath-api.test" } },
      { ...specFor(), seeds: { leftover: [{ service: "other", token: "x" }], active: [] } }
    ];

    // Act
    const parsed = specs.map((spec) => runSpecSchema.safeParse(spec).success);

    // Assert
    expect(parsed).toEqual([false, false, false]);
  });
});

describe("capturedUrl and scopeLabel", () => {
  it("should capture pip for a baseline and CaTH for a check, without trailing slashes", () => {
    // Arrange
    const spec = specFor({ reference_url: "https://pip.test//", target_url: "https://cath.test/" });

    // Act
    const urls = [capturedUrl(spec), capturedUrl({ ...spec, kind: "check" })];

    // Assert
    expect(urls).toEqual(["https://pip.test", "https://cath.test"]);
    expect(withoutTrailingSlashes("///")).toBe("");
  });

  it("should name the scope with its value when it has one", () => {
    expect(scopeLabel(specFor())).toBe("all");
    expect(scopeLabel(specFor({ scope: "list-type", scope_value: "SJP_PUBLIC_LIST" }))).toBe("list-type SJP_PUBLIC_LIST");
  });
});
