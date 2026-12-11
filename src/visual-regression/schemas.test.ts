import { describe, expect, it } from "vitest";
import { parse } from "../agent-api/http.ts";
import { DEFAULT_RETENTION_DAYS } from "./limits.ts";
import { createVerificationBody, runSeedsBody, startRunBody, verificationMembersBody, verificationSettingsBody } from "./schemas.ts";

const SETTINGS = { name: "Release 4", scope: "all", scope_value: null, retention_days: 30 };

describe("createVerificationBody", () => {
  it("should default to everything, no team and the default retention", () => {
    expect(parse(createVerificationBody, { name: "  CaTH release 4 " })).toEqual({
      name: "CaTH release 4",
      scope: "all",
      scopeValue: null,
      memberOids: [],
      retentionDays: DEFAULT_RETENTION_DAYS
    });
  });

  it("should keep a narrowed scope, a team and a retention", () => {
    expect(
      parse(createVerificationBody, {
        name: "PR 812",
        scope: "list-type",
        scope_value: " CIVIL_DAILY_CAUSE_LIST ",
        member_oids: ["oid-b"],
        retention_days: 7
      })
    ).toEqual({
      name: "PR 812",
      scope: "list-type",
      scopeValue: "CIVIL_DAILY_CAUSE_LIST",
      memberOids: ["oid-b"],
      retentionDays: 7
    });
  });

  it.each([
    ["reference_url", "https://pip-frontend.staging.platform.hmcts.net"],
    ["target_url", "https://cath.aat.platform.hmcts.net"],
    ["sign_in_origins", ["https://idam-web-public.aat.platform.hmcts.net"]]
  ])("should refuse %s, since every verification compares the one fixed pair", (field, value) => {
    expect(() => parse(createVerificationBody, { name: "n", [field]: value })).toThrow();
  });

  it.each(["ticket", "journey"])("should refuse the %s scope, which a run no longer takes", (removed) => {
    expect(() => parse(createVerificationBody, { name: "n", scope: removed, scope_value: "743" })).toThrow(/^scope: /);
  });

  it("should refuse a narrowed scope with nothing named, or named in a shape a check refuses", () => {
    expect(() => parse(createVerificationBody, { name: "n", scope: "route" })).toThrow("scope_value: must name what to check");
    expect(() => parse(createVerificationBody, { name: "n", scope: "list-type", scope_value: "civil" })).toThrow(
      /^scope_value: List type is not in the shape a check takes/
    );
  });

  it("should refuse a value for a scope of everything", () => {
    expect(() => parse(createVerificationBody, { name: "n", scope: "all", scope_value: "/x" })).toThrow(
      "scope_value: must be empty when everything is checked"
    );
  });

  it("should refuse a blank name, an unknown field and a retention out of range", () => {
    expect(() => parse(createVerificationBody, { name: "  " })).toThrow(/^name: /);
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath" })).toThrow();
    expect(() => parse(createVerificationBody, { name: "n", retention_days: 366 })).toThrow(/^retention_days: /);
  });
});

describe("verificationSettingsBody", () => {
  it("should take the whole of the settings at once", () => {
    expect(parse(verificationSettingsBody, { ...SETTINGS, scope: "route", scope_value: "/summary-of-publications" })).toEqual({
      name: "Release 4",
      scope: "route",
      scopeValue: "/summary-of-publications",
      retentionDays: 30
    });
  });

  it("should refuse settings with a part missing", () => {
    const { retention_days: _, ...partial } = SETTINGS;
    expect(() => parse(verificationSettingsBody, partial)).toThrow(/^retention_days: /);
  });
});

describe("verificationMembersBody", () => {
  it("should take the team's oids", () => {
    expect(parse(verificationMembersBody, { member_oids: ["oid-b", "oid-c"] })).toEqual({ memberOids: ["oid-b", "oid-c"] });
  });
});

describe("startRunBody", () => {
  it("should use the verification's own scope when none is given", () => {
    expect(parse(startRunBody, { kind: "check" })).toEqual({ kind: "check", scope: null });
  });

  it("should narrow a check to the scope it is given", () => {
    expect(parse(startRunBody, { kind: "check", scope: "route", scope_value: "/summary-of-publications" })).toEqual({
      kind: "check",
      scope: { scope: "route", scopeValue: "/summary-of-publications" }
    });
  });

  it("should refuse to narrow a baseline, which every check compares with", () => {
    expect(() => parse(startRunBody, { kind: "baseline", scope: "list-type", scope_value: "CIVIL_DAILY_CAUSE_LIST" })).toThrow(
      /^scope: a baseline records the verification's own scope/
    );
  });

  it("should refuse a scope value with no scope for it to narrow", () => {
    expect(() => parse(startRunBody, { kind: "check", scope_value: "/x" })).toThrow(/^scope_value: give the scope it narrows/);
  });

  it("should refuse a kind of run there is not", () => {
    expect(() => parse(startRunBody, { kind: "rerun" })).toThrow(/^kind: /);
  });
});

describe("runSeedsBody", () => {
  it("should take recorded and removed seeds, either left out as none", () => {
    expect(parse(runSeedsBody, { recorded: [{ service: "pip", token: "uib1a2b3c" }] })).toEqual({
      recorded: [{ service: "pip", token: "uib1a2b3c" }],
      removed: []
    });
    expect(parse(runSeedsBody, { removed: [{ service: "cath", token: "uicm4x7k2p" }] })).toEqual({
      recorded: [],
      removed: [{ service: "cath", token: "uicm4x7k2p" }]
    });
  });

  it.each([
    ["a pip token in CaTH's shape", { service: "pip", token: "uicabc" }, /^recorded\.0\.token: a pip run token is uib/],
    ["a pip token with upper-case hex", { service: "pip", token: "uib1A2B3C" }, /^recorded\.0\.token: a pip run token/],
    ["a CaTH token in pip's shape", { service: "cath", token: "uib1a2b3c" }, /^recorded\.0\.token: a cath run token is uic/],
    ["a token over 40 characters", { service: "cath", token: `uic${"a".repeat(38)}` }, /^recorded\.0\.token: must be at most 40 characters/],
    ["a service a run does not seed", { service: "ccd", token: "uib1a2b3c" }, /^recorded\.0\.service: /]
  ])("should refuse %s", (_case, entry, message) => {
    expect(() => parse(runSeedsBody, { recorded: [entry] })).toThrow(message);
  });

  it("should refuse more than 50 of either, and an unknown field", () => {
    const many = Array.from({ length: 51 }, (_, index) => ({ service: "pip", token: `uib${index.toString(16).padStart(6, "0")}` }));
    expect(() => parse(runSeedsBody, { removed: many })).toThrow(/^removed: at most 50 seeds/);
    expect(() => parse(runSeedsBody, { recorded: [], seeds: [] })).toThrow();
  });
});
