import { describe, expect, it } from "vitest";
import { parse } from "../agent-api/http.ts";
import { DEFAULT_RETENTION_DAYS } from "./limits.ts";
import { createVerificationBody, startRunBody, verificationMembersBody, verificationSettingsBody } from "./schemas.ts";

const PIP = "https://pip-frontend.test.platform.hmcts.net";
const CATH = "https://cath.aat.platform.hmcts.net";
const SERVICES = { reference_url: PIP, target_url: CATH };
const SETTINGS = { name: "Release 4", ...SERVICES, scope: "all", scope_value: null, sign_in_origins: [], retention_days: 30 };

describe("createVerificationBody", () => {
  it("should default to everything, no team and the default retention", () => {
    expect(parse(createVerificationBody, { name: "  CaTH release 4 ", ...SERVICES })).toEqual({
      name: "CaTH release 4",
      referenceUrl: PIP,
      targetUrl: CATH,
      scope: "all",
      scopeValue: null,
      signInOrigins: [],
      memberOids: [],
      retentionDays: DEFAULT_RETENTION_DAYS
    });
  });

  it("should keep both addresses, a narrowed scope, a team and a retention", () => {
    expect(
      parse(createVerificationBody, {
        name: "PR 812",
        reference_url: ` ${PIP} `,
        target_url: " https://cath-pr-812.preview.platform.hmcts.net ",
        scope: "list-type",
        scope_value: " CIVIL_DAILY_CAUSE_LIST ",
        sign_in_origins: [` https://idam-web-public.aat.platform.hmcts.net/ `, "https://IDAM-web-public.aat.platform.hmcts.net"],
        member_oids: ["oid-b"],
        retention_days: 7
      })
    ).toEqual({
      name: "PR 812",
      referenceUrl: PIP,
      targetUrl: "https://cath-pr-812.preview.platform.hmcts.net",
      scope: "list-type",
      scopeValue: "CIVIL_DAILY_CAUSE_LIST",
      signInOrigins: ["https://idam-web-public.aat.platform.hmcts.net"],
      memberOids: ["oid-b"],
      retentionDays: 7
    });
  });

  it.each([
    ["reference_url", { target_url: CATH }],
    ["target_url", { reference_url: PIP }]
  ])("should refuse a verification without its %s", (field, services) => {
    expect(() => parse(createVerificationBody, { name: "n", ...services })).toThrow(new RegExp(`^${field}: `));
  });

  it.each([
    ["is blank", "   "],
    ["is not https", "http://cath.example.com"],
    ["carries a password", "https://a:b@cath.example.com"]
  ])("should refuse an address that %s", (_, address) => {
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, target_url: address })).toThrow("target_url: must be an https address");
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, reference_url: address })).toThrow("reference_url: must be an https address");
  });

  it("should refuse a narrowed scope with nothing named, or named in a shape a check refuses", () => {
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, scope: "ticket" })).toThrow("scope_value: must name what to check");
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, scope: "ticket", scope_value: "VIBE-743" })).toThrow(
      /^scope_value: Ticket is not in the shape a check takes/
    );
  });

  it("should refuse a value for a scope of everything", () => {
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, scope: "all", scope_value: "743" })).toThrow(
      "scope_value: must be empty when everything is checked"
    );
  });

  it("should refuse a blank name, an unknown field and a retention out of range", () => {
    expect(() => parse(createVerificationBody, { name: "  ", ...SERVICES })).toThrow(/^name: /);
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, comparison: "pip-cath" })).toThrow();
    expect(() => parse(createVerificationBody, { name: "n", ...SERVICES, retention_days: 366 })).toThrow(/^retention_days: /);
  });
});

describe("verificationSettingsBody", () => {
  it("should take the whole of the settings at once, both addresses included", () => {
    expect(
      parse(verificationSettingsBody, {
        ...SETTINGS,
        target_url: "https://cath-pr-812.preview.platform.hmcts.net",
        scope: "journey",
        scope_value: "subscription-basket"
      })
    ).toEqual({
      name: "Release 4",
      referenceUrl: PIP,
      targetUrl: "https://cath-pr-812.preview.platform.hmcts.net",
      scope: "journey",
      scopeValue: "subscription-basket",
      signInOrigins: [],
      retentionDays: 30
    });
  });

  it.each([
    ["an http address", ["http://idam.example.com"]],
    ["an address with a path", ["https://idam-web-public.aat.platform.hmcts.net/login"]],
    ["an address with a query", ["https://idam-web-public.aat.platform.hmcts.net/?x=1"]],
    ["more than five", ["a", "b", "c", "d", "e", "f"].map((host) => `https://${host}.example.com`)]
  ])("should refuse sign-in services when one is %s", (_case, origins) => {
    expect(() => parse(verificationSettingsBody, { ...SETTINGS, sign_in_origins: origins })).toThrow(/^sign_in_origins/);
  });

  it("should refuse settings with a part missing", () => {
    const { reference_url: _, ...partial } = SETTINGS;
    expect(() => parse(verificationSettingsBody, partial)).toThrow(/^reference_url: /);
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
    expect(parse(startRunBody, { kind: "check", scope: "ticket", scope_value: "743" })).toEqual({
      kind: "check",
      scope: { scope: "ticket", scopeValue: "743" }
    });
  });

  it("should refuse to narrow a baseline, which every check compares with", () => {
    expect(() => parse(startRunBody, { kind: "baseline", scope: "ticket", scope_value: "743" })).toThrow(
      /^scope: a baseline records the verification's own scope/
    );
  });

  it("should refuse a scope value with no scope for it to narrow", () => {
    expect(() => parse(startRunBody, { kind: "check", scope_value: "743" })).toThrow(/^scope_value: give the scope it narrows/);
  });

  it("should refuse a kind of run there is not", () => {
    expect(() => parse(startRunBody, { kind: "rerun" })).toThrow(/^kind: /);
  });
});
