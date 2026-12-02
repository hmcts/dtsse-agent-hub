import { describe, expect, it } from "vitest";
import { parse } from "../agent-api/http.ts";
import { DEFAULT_RETENTION_DAYS } from "./limits.ts";
import { createVerificationBody, verificationMembersBody, verificationSettingsBody } from "./schemas.ts";

const SETTINGS = { name: "Release 4", target_url: "", scope: "all", scope_value: null, retention_days: 30 };

describe("createVerificationBody", () => {
  it("should default to everything, the comparison's own address, no team and the default retention", () => {
    expect(parse(createVerificationBody, { name: "  CaTH release 4 ", comparison: "pip-cath" })).toEqual({
      name: "CaTH release 4",
      comparison: "pip-cath",
      targetUrl: null,
      scope: "all",
      scopeValue: null,
      memberOids: [],
      retentionDays: DEFAULT_RETENTION_DAYS
    });
  });

  it("should keep a target address, a narrowed scope, a team and a retention", () => {
    expect(
      parse(createVerificationBody, {
        name: "PR 812",
        comparison: "pip-cath",
        target_url: " https://cath-pr-812.preview.platform.hmcts.net ",
        scope: "list-type",
        scope_value: " CIVIL_DAILY_CAUSE_LIST ",
        member_oids: ["oid-b"],
        retention_days: 7
      })
    ).toEqual({
      name: "PR 812",
      comparison: "pip-cath",
      targetUrl: "https://cath-pr-812.preview.platform.hmcts.net",
      scope: "list-type",
      scopeValue: "CIVIL_DAILY_CAUSE_LIST",
      memberOids: ["oid-b"],
      retentionDays: 7
    });
  });

  it("should read a blank target address as the comparison's own", () => {
    expect(parse(createVerificationBody, { name: "n", comparison: "pip-cath", target_url: "   " }).targetUrl).toBeNull();
  });

  it("should refuse a comparison it does not know", () => {
    expect(() => parse(createVerificationBody, { name: "n", comparison: "cath-pip" })).toThrow(/^comparison: /);
  });

  it("should refuse a target address that is not https or carries a password", () => {
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", target_url: "http://cath.example.com" })).toThrow(
      "target_url: must be an https address"
    );
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", target_url: "https://a:b@cath.example.com" })).toThrow(
      "target_url: must be an https address"
    );
  });

  it("should refuse a narrowed scope with nothing named, or named in a shape a check refuses", () => {
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", scope: "ticket" })).toThrow("scope_value: must name what to check");
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", scope: "ticket", scope_value: "VIBE-743" })).toThrow(
      /^scope_value: Ticket is not in the shape a check takes/
    );
  });

  it("should refuse a value for a scope of everything", () => {
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", scope: "all", scope_value: "743" })).toThrow(
      "scope_value: must be empty when everything is checked"
    );
  });

  it("should refuse a blank name, an unknown field and a retention out of range", () => {
    expect(() => parse(createVerificationBody, { name: "  ", comparison: "pip-cath" })).toThrow(/^name: /);
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", links: [] })).toThrow();
    expect(() => parse(createVerificationBody, { name: "n", comparison: "pip-cath", retention_days: 366 })).toThrow(/^retention_days: /);
  });
});

describe("verificationSettingsBody", () => {
  it("should take the whole of the settings at once", () => {
    expect(parse(verificationSettingsBody, { ...SETTINGS, scope: "journey", scope_value: "subscription-basket" })).toEqual({
      name: "Release 4",
      targetUrl: null,
      scope: "journey",
      scopeValue: "subscription-basket",
      retentionDays: 30
    });
  });

  it("should refuse a change of comparison, which is what the verification is", () => {
    expect(() => parse(verificationSettingsBody, { ...SETTINGS, comparison: "pip-cath" })).toThrow();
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
