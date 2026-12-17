import { describe, expect, it } from "vitest";
import { comparesText, isScope, scopeText, scopeValueProblem } from "./verification.ts";

describe("comparesText", () => {
  it("should name the new service against the reference, by host", () => {
    expect(comparesText("https://pip-frontend.staging.platform.hmcts.net/en", "https://cath.aat.platform.hmcts.net")).toBe(
      "cath.aat.platform.hmcts.net against pip-frontend.staging.platform.hmcts.net"
    );
  });
});

describe("isScope", () => {
  it("should accept every scope a run takes and nothing else", () => {
    for (const scope of ["all", "list-type", "route"]) {
      expect(isScope(scope)).toBe(true);
    }
    for (const scope of ["ticket", "journey", "list_type", undefined]) {
      expect(isScope(scope)).toBe(false);
    }
  });
});

describe("scopeText", () => {
  it("should say everything when the scope is all", () => {
    expect(scopeText("all", null)).toBe("Everything");
  });

  it("should name what the scope is narrowed to", () => {
    expect(scopeText("list-type", "CIVIL_DAILY_CAUSE_LIST")).toBe("List type: CIVIL_DAILY_CAUSE_LIST");
    expect(scopeText("route", "/summary-of-publications")).toBe("Page: /summary-of-publications");
  });
});

describe("scopeValueProblem", () => {
  it("should accept a value in the shape ui-baseline's command line takes", () => {
    expect(scopeValueProblem("list-type", "CIVIL_DAILY_CAUSE_LIST")).toBeNull();
    expect(scopeValueProblem("route", "/summary-of-publications")).toBeNull();
    expect(scopeValueProblem("route", "/cases/[id]")).toBeNull();
  });

  it("should refuse a value a check would refuse, saying what it should look like", () => {
    expect(scopeValueProblem("list-type", "civil")).toMatch(/^List type is not in the shape a check takes\. The list type's name/);
    expect(scopeValueProblem("route", "/../etc")).not.toBeNull();
    expect(scopeValueProblem("route", "summary")).not.toBeNull();
  });
});
