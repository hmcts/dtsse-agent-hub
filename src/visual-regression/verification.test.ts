import { describe, expect, it } from "vitest";
import { COMPARISONS, comparisonOf, isScope, isTargetUrl, scopeText, scopeValueProblem } from "./verification.ts";

describe("comparisonOf", () => {
  it("should find a comparison by its id", () => {
    expect(comparisonOf("pip-cath")).toBe(COMPARISONS[0]);
  });

  it("should find nothing for an id it does not list", () => {
    expect(comparisonOf("cath-pip")).toBeUndefined();
  });
});

describe("isScope", () => {
  it("should accept every scope ui-baseline takes and nothing else", () => {
    for (const scope of ["all", "ticket", "list-type", "route", "journey"]) {
      expect(isScope(scope)).toBe(true);
    }
    expect(isScope("list_type")).toBe(false);
    expect(isScope(undefined)).toBe(false);
  });
});

describe("scopeText", () => {
  it("should say everything when the scope is all", () => {
    expect(scopeText("all", null)).toBe("Everything");
  });

  it("should name what the scope is narrowed to", () => {
    expect(scopeText("list-type", "CIVIL_DAILY_CAUSE_LIST")).toBe("List type: CIVIL_DAILY_CAUSE_LIST");
    expect(scopeText("ticket", "743")).toBe("Ticket: 743");
  });
});

describe("scopeValueProblem", () => {
  it("should accept a value in the shape ui-baseline's command line takes", () => {
    expect(scopeValueProblem("ticket", "743")).toBeNull();
    expect(scopeValueProblem("list-type", "CIVIL_DAILY_CAUSE_LIST")).toBeNull();
    expect(scopeValueProblem("route", "/summary-of-publications")).toBeNull();
    expect(scopeValueProblem("route", "/cases/[id]")).toBeNull();
    expect(scopeValueProblem("journey", "subscription-basket")).toBeNull();
  });

  it("should refuse a value a check would refuse, saying what it should look like", () => {
    expect(scopeValueProblem("ticket", "VIBE-743")).toMatch(/^Ticket is not in the shape a check takes\. The cath-service GitHub issue number/);
    expect(scopeValueProblem("list-type", "civil")).not.toBeNull();
    expect(scopeValueProblem("route", "/../etc")).not.toBeNull();
    expect(scopeValueProblem("route", "summary")).not.toBeNull();
    expect(scopeValueProblem("journey", "Subscription Basket")).not.toBeNull();
  });
});

describe("isTargetUrl", () => {
  it("should take an https address with a host", () => {
    expect(isTargetUrl("https://cath-pr-812.preview.platform.hmcts.net/en")).toBe(true);
  });

  it.each([
    ["is not https", "http://cath.example.com"],
    ["writes the scheme in capitals", "HTTPS://cath.example.com"],
    ["leaves out the slashes", "https:cath.example.com"],
    ["carries a user name and password", "https://user:pass@cath.example.com"],
    ["carries a user name", "https://user@cath.example.com"],
    ["is not an address", "https://"]
  ])("should refuse an address that %s", (_, value) => {
    expect(isTargetUrl(value)).toBe(false);
  });
});
