import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { checkAzureCacheOwner, checkCredential, decodeAzureCache, isShortLivedGithubToken, MAX_CREDENTIAL_LENGTH } from "./validate.ts";

function azureCache(cache: unknown): string {
  return gzipSync(Buffer.from(JSON.stringify(cache), "utf8")).toString("base64");
}

const ACCOUNT = { "home.env.realm": { username: "a.person@justice.gov.uk", home_account_id: "home" } };

describe("checkCredential for github", () => {
  it.each([
    ["a classic personal token", `ghp_${"a".repeat(36)}`],
    ["an OAuth token", `gho_${"B1".repeat(18)}`],
    ["a server token", `ghs_${"c".repeat(20)}`],
    ["a user-to-server token", `ghu_${"d".repeat(40)}`],
    ["a fine-grained token", `github_pat_11ABC_${"e".repeat(70)}`]
  ])("should accept %s when it matches GitHub's format", (_label, value) => {
    expect(checkCredential("github", value)).toEqual({ ok: true, value, accountLabel: null });
  });

  it.each([
    [`ghs_${"c".repeat(20)}`, true],
    [` ghu_${"d".repeat(40)}\n`, true],
    [`ghp_${"a".repeat(36)}`, false],
    ["ghs_short", false],
    [undefined, false]
  ])("should say whether %s is a short-lived GitHub App token", (value, expected) => {
    expect(isShortLivedGithubToken(value)).toBe(expected);
  });

  it("should trim surrounding whitespace when the paste carries a newline", () => {
    const value = `ghp_${"a".repeat(36)}`;

    expect(checkCredential("github", `  ${value}\n`)).toEqual({ ok: true, value, accountLabel: null });
  });

  it.each([
    ["an unknown prefix", `ghx_${"a".repeat(36)}`],
    ["a token that is too short", "ghp_abc"],
    ["a token with a space in it", `ghp_${"a".repeat(18)} ${"a".repeat(18)}`],
    ["a Claude token", `sk-ant-oat01-${"a".repeat(40)}`]
  ])("should refuse %s without echoing it when it does not match", (_label, value) => {
    const checked = checkCredential("github", value);

    expect(checked).toMatchObject({ ok: false, error: expect.stringContaining("GitHub token") });
    expect(JSON.stringify(checked)).not.toContain(value);
  });
});

describe("checkCredential for claude", () => {
  it("should accept the OAuth token claude setup-token prints when it is pasted", () => {
    const value = `sk-ant-oat01-${"Ab_-".repeat(20)}`;

    expect(checkCredential("claude", value)).toEqual({ ok: true, value, accountLabel: null });
  });

  it.each([
    ["a GitHub token", `ghp_${"a".repeat(36)}`],
    ["a token that is too short", "sk-ant-abc"],
    ["a token with a dot in it", `sk-ant-${"a".repeat(20)}.b`]
  ])("should refuse %s when it is not a Claude token", (_label, value) => {
    expect(checkCredential("claude", value)).toMatchObject({ ok: false, error: expect.stringContaining("Claude token") });
  });
});

describe("checkCredential for azure", () => {
  it("should accept a gzipped MSAL cache and label it with the account when it has one", () => {
    const value = azureCache({ Account: ACCOUNT, AccessToken: {}, RefreshToken: {} });

    expect(checkCredential("azure", value)).toEqual({ ok: true, value, accountLabel: "a.person@justice.gov.uk" });
  });

  it.each([
    ["an empty Account section", { Account: {} }],
    ["accounts without usernames", { Account: { a: { home_account_id: "x" }, b: null } }],
    ["an Account section that is not an object", { Account: "nobody" }]
  ])("should accept the cache with no label when it has %s", (_label, cache) => {
    expect(checkCredential("azure", azureCache(cache))).toMatchObject({ ok: true, accountLabel: null });
  });

  it.each([
    ["text that is not base64", "not base64!"],
    ["base64 of something that is not gzip", Buffer.from("plain text").toString("base64")],
    ["base64 with the wrong padding", "abcde"],
    ["gzip of something that is not JSON", gzipSync(Buffer.from("not json")).toString("base64")]
  ])("should refuse %s when it is not a token cache", (_label, value) => {
    expect(checkCredential("azure", value)).toMatchObject({ ok: false, error: expect.stringContaining("Azure token cache") });
  });

  it.each([
    ["a cache with no Account section", { AccessToken: {} }],
    ["a JSON array", [{ Account: ACCOUNT }]],
    ["JSON null", null]
  ])("should refuse %s when it has no Account section", (_label, cache) => {
    expect(checkCredential("azure", azureCache(cache))).toMatchObject({ ok: false, error: expect.stringContaining("Account") });
  });

  it("should refuse a cache that expands past the limit when gunzipped", () => {
    const bomb = gzipSync(Buffer.from(JSON.stringify({ Account: {}, pad: "a".repeat(2 * 1024 * 1024) }))).toString("base64");

    expect(bomb.length).toBeLessThan(MAX_CREDENTIAL_LENGTH);
    expect(checkCredential("azure", bomb)).toMatchObject({ ok: false });
  });
});

describe("checkCredential limits", () => {
  it.each(["github", "azure", "claude", "atlassian"] as const)("should refuse a %s value over the length limit when it is too long", (kind) => {
    expect(checkCredential(kind, "a".repeat(MAX_CREDENTIAL_LENGTH + 1))).toMatchObject({
      ok: false,
      error: expect.stringContaining(String(MAX_CREDENTIAL_LENGTH))
    });
  });

  it.each([
    ["an empty string", ""],
    ["whitespace", "   "],
    ["something that is not a string", 42]
  ])("should ask for a value when given %s", (_label, value) => {
    expect(checkCredential("github", value)).toMatchObject({ ok: false, error: expect.stringContaining("paste") });
  });
});

describe("decodeAzureCache", () => {
  it("should decode base64 of gzipped JSON when it is an object", () => {
    expect(decodeAzureCache(azureCache({ Account: ACCOUNT }))).toEqual({ Account: ACCOUNT });
  });

  it.each([
    ["not base64", "not base64!"],
    ["base64 of something not gzipped", Buffer.from("plain").toString("base64")],
    ["gzipped JSON that is not an object", azureCache([1, 2])],
    ["gzipped JSON null", azureCache(null)],
    ["gzipped text that is not JSON", gzipSync(Buffer.from("{")).toString("base64")]
  ])("should give nothing when it is %s", (_label, value) => {
    expect(decodeAzureCache(value)).toBeUndefined();
  });
});

describe("checkAzureCacheOwner", () => {
  const OID = "a1b2c3d4-0000-4000-8000-000000000001";
  const TID = "531ff96d-0ae9-462a-8d2d-bec7c0b42082";
  const OTHER_OID = "b1b2c3d4-0000-4000-8000-000000000002";
  const OTHER_TID = "99999999-9999-9999-9999-999999999999";
  const MEMBER = `${OID}.${TID}`;
  const GUEST = `c1b2c3d4-0000-4000-8000-000000000003.${OTHER_TID}`;

  function account(home: unknown, localAccountId: unknown, realm: unknown) {
    return { username: "a.person@justice.gov.uk", home_account_id: home, local_account_id: localAccountId, realm };
  }

  function refreshToken(home: unknown) {
    return { credential_type: "RefreshToken", secret: "refresh-secret", home_account_id: home };
  }

  /** A cache with one refresh token for each distinct `home_account_id` among its accounts, as MSAL writes it. */
  function cacheOf(accounts: Record<string, unknown>, refreshTokens?: Record<string, unknown>): string {
    const homes = [...new Set(Object.values(accounts).map((a) => (a as { home_account_id?: unknown } | null)?.home_account_id))];
    return azureCache({ Account: accounts, RefreshToken: refreshTokens ?? Object.fromEntries(homes.map((home, i) => [`rt-${i}`, refreshToken(home)])) });
  }

  it.each([
    ["this tenant", TID],
    ["another tenant", OTHER_TID],
    ["organizations", "organizations"]
  ])("should accept a member's cache when its realm is %s", (_label, realm) => {
    expect(checkAzureCacheOwner(cacheOf({ a: account(MEMBER, OID, realm) }), OID, TID)).toEqual({ ok: true });
  });

  it("should accept a member's cache when az login without a tenant wrote an account for each tenant", () => {
    const cache = cacheOf({ a: account(MEMBER, OID, "organizations"), b: account(MEMBER, OID, TID), c: account(MEMBER, OID, OTHER_TID) });

    expect(checkAzureCacheOwner(` ${cache}\n`, OID, TID)).toEqual({ ok: true });
  });

  it("should accept a member's cache when its ids differ only in case", () => {
    const cache = cacheOf({ a: account(MEMBER.toUpperCase(), OID, TID) }, { r: refreshToken(MEMBER) });

    expect(checkAzureCacheOwner(cache, OID.toUpperCase(), TID.toUpperCase())).toEqual({ ok: true });
  });

  it("should accept a guest's cache when they signed in to this tenant", () => {
    expect(checkAzureCacheOwner(cacheOf({ a: account(GUEST, OID.toUpperCase(), TID.toUpperCase()) }), OID, TID)).toEqual({ ok: true });
  });

  it("should accept a cache when it has no RefreshToken section", () => {
    expect(checkAzureCacheOwner(azureCache({ Account: { a: account(MEMBER, OID, TID) } }), OID, TID)).toEqual({ ok: true });
  });

  it.each([
    ["a colleague in this tenant", { a: account(`${OTHER_OID}.${TID}`, OTHER_OID, TID) }],
    ["a colleague in this tenant whose local_account_id claims the owner", { a: account(`${OTHER_OID}.${TID}`, OID, TID) }],
    ["the owner beside a colleague in this tenant", { a: account(MEMBER, OID, TID), b: account(`${OTHER_OID}.${TID}`, OTHER_OID, TID) }],
    [
      "the owner's local_account_id under a foreign home beside another person's in this realm",
      { a: account(GUEST, OID, TID), b: account(GUEST, OTHER_OID, TID) }
    ],
    ["a guest whose local_account_id is someone else's", { a: account(GUEST, OTHER_OID, TID) }],
    ["a guest with no local_account_id", { a: { username: "x", home_account_id: GUEST, realm: TID } }],
    ["a guest whose local_account_id is not a string", { a: account(GUEST, 42, TID) }],
    ["a home_account_id of one part", { a: account(OID, OID, TID) }],
    ["a home_account_id of three parts", { a: account(`${MEMBER}.extra`, OID, TID) }],
    ["a home_account_id with an empty part", { a: account(`.${TID}`, OID, TID) }],
    ["a home_account_id that is not a string", { a: account(42, OID, TID) }],
    ["an account with no home_account_id", { a: { username: "x", local_account_id: OID, realm: TID } }],
    ["a null account", { a: null }],
    ["no accounts", {}]
  ])("should refuse a cache as not the owner's when it holds %s", (_label, accounts) => {
    expect(checkAzureCacheOwner(cacheOf(accounts), OID, TID)).toEqual({
      ok: false,
      reason: "not-owner",
      error: expect.stringMatching(/someone other than you|holds no account/)
    });
  });

  it.each([
    ["a refresh token for no account in it", { r: refreshToken(MEMBER), s: refreshToken(`${OTHER_OID}.${TID}`) }],
    ["a refresh token with no home_account_id", { r: { credential_type: "RefreshToken", secret: "refresh-secret" } }],
    ["a refresh token whose home_account_id is not a string", { r: refreshToken(42) }],
    ["a null refresh token", { r: null }]
  ])("should refuse a member's cache as not the owner's when it holds %s", (_label, refreshTokens) => {
    expect(checkAzureCacheOwner(cacheOf({ a: account(MEMBER, OID, TID) }, refreshTokens), OID, TID)).toMatchObject({ ok: false, reason: "not-owner" });
  });

  it("should refuse a member's cache as not the owner's when its RefreshToken section is not an object", () => {
    expect(checkAzureCacheOwner(azureCache({ Account: { a: account(MEMBER, OID, TID) }, RefreshToken: "token" }), OID, TID)).toMatchObject({
      ok: false,
      reason: "not-owner"
    });
  });

  it.each([
    ["another realm", { a: account(GUEST, OID, OTHER_TID) }],
    ["organizations", { a: account(GUEST, OID, "organizations") }],
    ["another realm beside this one", { a: account(GUEST, OID, TID), b: account(GUEST, OID, OTHER_TID) }],
    ["no realm", { a: { username: "x", home_account_id: GUEST, local_account_id: OID } }],
    ["a realm that is not a string", { a: account(GUEST, OID, 42) }]
  ])("should refuse a guest's cache as in another tenant when an account has %s", (_label, accounts) => {
    const refused = checkAzureCacheOwner(cacheOf(accounts), OID, TID);

    expect(refused).toEqual({ ok: false, reason: "other-tenant", error: expect.stringContaining(`az login --tenant ${TID}`) });
    expect(JSON.stringify(refused)).not.toContain(OTHER_TID);
  });

  it("should refuse a guest's cache in another realm as not the owner's when it also holds someone else's refresh token", () => {
    const cache = cacheOf({ a: account(GUEST, OID, OTHER_TID) }, { r: refreshToken(GUEST), s: refreshToken(`${OTHER_OID}.${TID}`) });

    expect(checkAzureCacheOwner(cache, OID, TID)).toMatchObject({ ok: false, reason: "not-owner" });
  });

  it.each([
    ["not a cache", "nope"],
    ["a cache without an Account section", azureCache({ AccessToken: {} })],
    ["a cache whose Account section is null", azureCache({ Account: null })],
    ["not a string", 42]
  ])("should call it malformed when it is %s", (_label, value) => {
    expect(checkAzureCacheOwner(value, OID, TID)).toMatchObject({ ok: false, reason: "malformed" });
  });

  it.each([undefined, " "])("should refuse to judge when the hub's tenant is %j", (tenant) => {
    expect(checkAzureCacheOwner(cacheOf({ a: account(MEMBER, OID, TID) }), OID, tenant)).toMatchObject({ ok: false, reason: "unconfigured" });
  });
});

describe("checkCredential for jenkins", () => {
  it.each([
    ["the hex token Jenkins makes", "11a2b3c4d5e6f708192a3b4c5d6e7f8091"],
    ["20 characters", "a".repeat(20)],
    ["200 characters", "Z".repeat(200)]
  ])("should accept %s and trim it", (_label, value) => {
    expect(checkCredential("jenkins", ` ${value}\n`)).toEqual({ ok: true, value, accountLabel: null });
  });

  it.each([
    ["19 characters", "a".repeat(19)],
    ["201 characters", "a".repeat(201)],
    ["a space inside", `${"a".repeat(12)} ${"b".repeat(12)}`],
    ["a character that is not ASCII", `${"a".repeat(20)}é`]
  ])("should refuse a value with %s", (_label, value) => {
    expect(checkCredential("jenkins", value)).toEqual({ ok: false, error: expect.stringContaining("20 to 200 printable characters") });
  });

  it.each([
    ["GitHub token", `ghp_${"A1b2".repeat(9)}`],
    ["Claude token", `sk-ant-oat01-${"Qw_-".repeat(12)}`],
    ["AWS access key id", "AKIAIOSFODNN7EXAMPLE"]
  ])("should say a %s is not a Jenkins API token", (kind, value) => {
    expect(checkCredential("jenkins", value)).toEqual({ ok: false, error: `that is a${kind.startsWith("AWS") ? "n" : ""} ${kind}, not a Jenkins API token` });
  });

  it("should ask for a token when none is pasted", () => {
    expect(checkCredential("jenkins", "  ")).toEqual({ ok: false, error: "paste a Jenkins API token" });
  });
});

describe("checkCredential for claude_md", () => {
  it("should keep the text as written, untrimmed and unlabelled, when it is a valid CLAUDE.md", () => {
    expect(checkCredential("claude_md", "  # Notes\n\nBe brief.\n")).toEqual({ ok: true, value: "  # Notes\n\nBe brief.\n", accountLabel: null });
  });

  it("should refuse it with the CLAUDE.md byte limit's reason when it is over that", () => {
    expect(checkCredential("claude_md", "é".repeat(MAX_CREDENTIAL_LENGTH / 2 + 1))).toMatchObject({ ok: false, error: expect.stringContaining("bytes") });
  });

  it("should refuse it with the CLAUDE.md check's reason when it holds a control character", () => {
    expect(checkCredential("claude_md", "a\u0000")).toEqual({ ok: false, error: "your CLAUDE.md can only hold printable text, tabs and new lines" });
  });
});

describe("checkCredential for git_identity", () => {
  it("should store the JSON of the fields set, unlabelled, when it is a valid git identity", () => {
    expect(checkCredential("git_identity", '{"name":" Olive ","email":""}')).toEqual({ ok: true, value: '{"name":"Olive"}', accountLabel: null });
  });

  it("should refuse it with the git identity check's reason when the email is not an address", () => {
    expect(checkCredential("git_identity", '{"email":"olive"}')).toEqual({ ok: false, error: "that is not an email address" });
  });
});

describe("checkCredential for atlassian", () => {
  const REFRESH = `eyJraWQiOiJyZWZyZXNoIn0.${"r".repeat(60)}`;
  const AUTH_CONF = [
    "# twg authentication configuration",
    "user=a.person@justice.gov.uk",
    "token=oauth-managed",
    "site=hmcts.atlassian.net",
    "domain=atlassian.net",
    "cloud-id=0f8a3c1e-1b2d-4e5f-8a9b-0c1d2e3f4a5b",
    "user-id=712020:0f8a3c1e-1b2d-4e5f-8a9b-0c1d2e3f4a5b",
    "auth-method=oauth",
    `oauth-refresh-token=${REFRESH}`,
    "oauth-refresh-at=2026-10-06T12:00:00Z"
  ].join("\n");

  it("should accept it trimmed and labelled with its user when it is a twg auth.conf", () => {
    expect(checkCredential("atlassian", `\n${AUTH_CONF}\n\n`)).toEqual({ ok: true, value: AUTH_CONF, accountLabel: "a.person@justice.gov.uk" });
  });

  it("should accept it unlabelled when it names no user", () => {
    const value = `oauth-refresh-token=${REFRESH}`;

    expect(checkCredential("atlassian", value)).toEqual({ ok: true, value, accountLabel: null });
  });

  it("should accept it when its lines end CRLF and it has blank lines and comments between settings", () => {
    const value = `# twg\r\nuser=someone@example.com\r\n\r\n  # comment\r\noauth-refresh-token=${REFRESH}`;

    expect(checkCredential("atlassian", value)).toEqual({ ok: true, value, accountLabel: "someone@example.com" });
  });

  it("should accept any site and any account when they are not the owner's or HMCTS's", () => {
    const value = `user=someone@example.com\nsite=example.atlassian.net\noauth-refresh-token=${REFRESH}`;

    expect(checkCredential("atlassian", value)).toMatchObject({ ok: true, accountLabel: "someone@example.com" });
  });

  it.each([
    ["no refresh token", "user=a.person@justice.gov.uk\ntoken=oauth-managed"],
    ["an empty refresh token", "user=a.person@justice.gov.uk\noauth-refresh-token=  "],
    ["only comments", "# twg authentication configuration"]
  ])("should refuse it without echoing it when it has %s", (_label, value) => {
    const checked = checkCredential("atlassian", value);

    expect(checked).toEqual({ ok: false, error: "that twg auth.conf has no oauth-refresh-token: sign in to twg with OAuth again" });
    expect(JSON.stringify(checked)).not.toContain("a.person");
  });

  it.each([
    ["a line that is not a setting", `${AUTH_CONF}\njust-a-word`, 11],
    ["an uppercase key", `User=x\noauth-refresh-token=${REFRESH}`, 1],
    ["a key with an underscore", `oauth_refresh_token=${REFRESH}`, 1],
    ["a key with a space before its =", `user =x\noauth-refresh-token=${REFRESH}`, 1],
    ["a line with no key", `=x\noauth-refresh-token=${REFRESH}`, 1]
  ])("should refuse %s naming its line but never its value when it is not key=value", (_label, value, line) => {
    const checked = checkCredential("atlassian", value);

    expect(checked).toEqual({ ok: false, error: `that is not a twg auth.conf: line ${line} is not a key=value setting or a # comment` });
    expect(JSON.stringify(checked)).not.toContain(REFRESH);
  });

  it.each([
    ["GitHub token", `ghp_${"a".repeat(36)}`],
    ["Claude token", `sk-ant-oat01-${"a".repeat(40)}`]
  ])("should refuse a %s naming what it is when one is sent by mistake", (kind, value) => {
    expect(checkCredential("atlassian", value)).toEqual({ ok: false, error: `that is a ${kind}, not an Atlassian twg sign-in` });
  });

  it("should ask for the sign-in when the value is empty", () => {
    expect(checkCredential("atlassian", " \n ")).toEqual({ ok: false, error: "paste an Atlassian twg sign-in" });
  });

  const profile = (id: string, user: string, refresh: string) => ({
    id,
    user,
    createdAt: "2026-10-01T00:00:00.000Z",
    bitbucket: false,
    credentials: { primary: { user, oauthAccessToken: "", oauthRefreshToken: refresh } }
  });
  const profiles = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: 1,
      activeEnvironment: "prod",
      defaults: { prod: "p1" },
      profiles: [profile("p1", "a.person@justice.gov.uk", REFRESH)],
      ...extra
    });

  it("should accept it trimmed and labelled with its user when it is a twg 1.3.9 auth-profiles.json", () => {
    expect(checkCredential("atlassian", `\n${profiles()}\n`)).toEqual({ ok: true, value: profiles(), accountLabel: "a.person@justice.gov.uk" });
  });

  it("should label it with the active environment's default profile when there are several", () => {
    const value = profiles({ profiles: [profile("p0", "someone@example.com", REFRESH), profile("p1", "a.person@justice.gov.uk", REFRESH)] });

    expect(checkCredential("atlassian", value)).toMatchObject({ ok: true, accountLabel: "a.person@justice.gov.uk" });
  });

  it("should label it with the first profile that can refresh when no default is set", () => {
    const value = profiles({ defaults: {}, profiles: [profile("p0", "spent@example.com", ""), profile("p1", "a.person@justice.gov.uk", REFRESH)] });

    expect(checkCredential("atlassian", value)).toMatchObject({ ok: true, accountLabel: "a.person@justice.gov.uk" });
  });

  it.each([
    ["no profiles", JSON.stringify({ version: 1 })],
    ["an empty refresh token", profiles({ profiles: [profile("p1", "a.person@justice.gov.uk", " ")] })],
    ["a profile with no credentials", JSON.stringify({ profiles: [{ id: "p1", user: "a.person@justice.gov.uk" }] })],
    ["an array", JSON.stringify([profile("p1", "a.person@justice.gov.uk", REFRESH)])]
  ])("should refuse an auth-profiles.json without echoing it when it has %s", (_label, value) => {
    const checked = checkCredential("atlassian", value);

    expect(checked).toMatchObject({ ok: false });
    expect(JSON.stringify(checked)).not.toContain("a.person");
  });

  it("should refuse it without echoing it when it starts like JSON but is not", () => {
    const checked = checkCredential("atlassian", `{ "profiles": [ ${REFRESH}`);

    expect(checked).toEqual({ ok: false, error: "that is not a twg auth-profiles.json: it is not JSON" });
    expect(JSON.stringify(checked)).not.toContain(REFRESH);
  });
});

describe("checkCredential for microsoft", () => {
  it("should keep the hub's own record of a connection and label it with the account when it is one", () => {
    const value = JSON.stringify({ refresh_token: "1.AQ-refresh", account: "a.person@hmcts.net", scope: "Mail.Read offline_access" });
    expect(checkCredential("microsoft", value)).toEqual({ ok: true, value, accountLabel: "a.person@hmcts.net" });
  });

  it("should refuse a value that is not a connection when one is sent under the kind", () => {
    expect(checkCredential("microsoft", "eyJ0eXAiOiJKV1Qi.access.token")).toEqual({
      ok: false,
      error: "that is not a Microsoft 365 connection: connect from the CFT Workspace's settings instead"
    });
  });
});

describe("checkCredential for figma", () => {
  it.each([
    ["a Figma token", "figd_a2b3c4d5e6f708192a3b4c5d6e7f8091"],
    ["20 characters", "a".repeat(20)],
    ["200 characters", "Z".repeat(200)]
  ])("should accept %s and trim it", (_label, value) => {
    expect(checkCredential("figma", ` ${value}\n`)).toEqual({ ok: true, value, accountLabel: null });
  });

  it.each([
    ["19 characters", "a".repeat(19)],
    ["201 characters", "a".repeat(201)],
    ["a space inside", `${"a".repeat(12)} ${"b".repeat(12)}`],
    ["a character that is not ASCII", `${"a".repeat(20)}é`]
  ])("should refuse a value with %s", (_label, value) => {
    expect(checkCredential("figma", value)).toEqual({ ok: false, error: expect.stringContaining("20 to 200 printable characters") });
  });

  it.each([
    ["GitHub token", `ghp_${"A1b2".repeat(9)}`],
    ["Claude token", `sk-ant-oat01-${"Qw_-".repeat(12)}`]
  ])("should say a %s is not a Figma personal access token", (kind, value) => {
    expect(checkCredential("figma", value)).toEqual({ ok: false, error: `that is a ${kind}, not a Figma personal access token` });
  });

  it("should ask for a token when none is pasted", () => {
    expect(checkCredential("figma", "  ")).toEqual({ ok: false, error: "paste a Figma personal access token" });
  });
});
