import { describe, expect, it } from "vitest";
import { isSeedService, seedTokenProblem } from "./seed.ts";

describe("isSeedService", () => {
  it("should accept the services a run seeds and nothing else", () => {
    expect([isSeedService("pip"), isSeedService("cath"), isSeedService("ccd"), isSeedService(undefined)]).toEqual([true, true, false, false]);
  });
});

describe("seedTokenProblem", () => {
  it("should accept each service's run token in ui-baseline's shape", () => {
    expect(seedTokenProblem("pip", "uib1a2b3c")).toBeNull();
    expect(seedTokenProblem("cath", "uicm4x7k2p")).toBeNull();
  });

  it("should say what shape a token takes, or how long it may be, when it is not one", () => {
    expect(seedTokenProblem("pip", "uib1a2b3")).toBe("a pip run token is uib and six lower-case hex digits");
    expect(seedTokenProblem("cath", "uic-1")).toBe("a cath run token is uic and lower-case letters or digits");
    expect(seedTokenProblem("cath", `uic${"a".repeat(38)}`)).toBe("must be at most 40 characters");
  });
});
