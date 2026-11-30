import { describe, expect, it } from "vitest";
import type { RunnerCookie } from "../feedback/scenario-runner-client.ts";
import { handoffCookies, setCookieValue } from "./scenario-handoff.ts";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";
const PREFIX = `/f/${TOKEN}`;
const SIGN_IN = "https://idam.platform.hmcts.net";
const signInSegment = (host: string): string => `${PREFIX}/_sign-in/${host}`;
const SIGN_IN_PREFIX = `${PREFIX}/_sign-in/idam.platform.hmcts.net`;
const NOW = new Date("2026-11-30T10:00:00.000Z");
const NOW_SECONDS = NOW.getTime() / 1000;
const EPOCH = "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT";

function cookie(overrides: Partial<RunnerCookie> = {}): RunnerCookie {
  return { name: "session", value: "abc", domain: "claims.herokuapp.com", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax", ...overrides };
}

function input(overrides: Partial<Parameters<typeof handoffCookies>[0]> = {}): Parameters<typeof handoffCookies>[0] {
  return {
    token: TOKEN,
    requestCookie: null,
    target: { hostname: "claims.herokuapp.com" },
    signInOrigins: [SIGN_IN],
    cookies: [],
    signInCookies: {},
    now: NOW,
    ...overrides
  };
}

describe("setCookieValue", () => {
  it("should write a session cookie with its flags and no lifetime", () => {
    expect(setCookieValue(cookie(), NOW_SECONDS)).toBe("session=abc; Path=/; HttpOnly; Secure; SameSite=Lax");
  });

  it("should leave out the flags the cookie does not have", () => {
    expect(setCookieValue(cookie({ httpOnly: false, secure: false, sameSite: "Strict" }), NOW_SECONDS)).toBe("session=abc; Path=/; SameSite=Strict");
  });

  it("should give a cookie that expires the seconds it has left, rounded up", () => {
    expect(setCookieValue(cookie({ expires: NOW_SECONDS + 3600.2 }), NOW_SECONDS)).toContain("Max-Age=3601");
  });

  it("should add Secure to a SameSite=None cookie, which a browser refuses without", () => {
    expect(setCookieValue(cookie({ httpOnly: false, secure: false, sameSite: "None" }), NOW_SECONDS)).toBe("session=abc; Path=/; Secure; SameSite=None");
  });

  it("should write a cookie value with an equals sign in it as it is", () => {
    expect(setCookieValue(cookie({ value: "a=b==" }), NOW_SECONDS)).toContain("session=a=b==;");
  });

  it.each([
    ["one that has already expired", { expires: NOW_SECONDS - 1 }],
    ["one expiring this second", { expires: NOW_SECONDS }],
    ["a name with a delimiter", { name: "a;b" }],
    ["an empty name", { name: "" }],
    ["a name with a space", { name: "a b" }],
    ["a value with a semicolon", { value: "a; Domain=evil" }],
    ["a value with a line break", { value: "a\r\nSet-Cookie: x=1" }],
    ["a path with a semicolon", { path: "/; Domain=evil" }],
    ["a path that is not absolute", { path: "account" }]
  ])("should write nothing for %s", (_case, change) => {
    expect(setCookieValue(cookie(change), NOW_SECONDS)).toBeUndefined();
  });
});

describe("handoffCookies", () => {
  it("should set a prototype cookie under the link's prefix as the viewer sets the prototype's own", () => {
    expect(handoffCookies(input({ cookies: [cookie()] }))).toEqual([`session=abc; Path=${PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should keep a cookie's own path under the link's prefix and drop its domain", () => {
    const [set] = handoffCookies(input({ cookies: [cookie({ path: "/account", domain: ".herokuapp.com" })] }));

    expect(set).toContain(`Path=${PREFIX}/account`);
    expect(set).not.toMatch(/domain/i);
  });

  it("should set a sign-in service's cookie under its own prefix with the name the viewer keeps those under", () => {
    const set = handoffCookies(input({ signInCookies: { [SIGN_IN]: [cookie({ name: "idam", domain: "idam.platform.hmcts.net" })] } }));

    expect(set).toEqual([`ahv-si-idam=abc; Path=${SIGN_IN_PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should keep a sign-in service's __Host- cookie, which its prefix no longer makes one", () => {
    const [set] = handoffCookies(input({ signInCookies: { [SIGN_IN]: [cookie({ name: "__Host-idam", domain: "idam.platform.hmcts.net" })] } }));

    expect(set).toBe(`ahv-si-__Host-idam=abc; Path=${SIGN_IN_PREFIX}/; HttpOnly; Secure; SameSite=Lax`);
  });

  it("should refuse a prototype's __Host- cookie, as the viewer does for any link", () => {
    expect(handoffCookies(input({ cookies: [cookie({ name: "__Host-csrf" })] }))).toEqual([]);
  });

  it("should refuse a cookie named like the viewer's own", () => {
    expect(
      handoffCookies(
        input({ cookies: [cookie({ name: "ahv-f-x" })], signInCookies: { [SIGN_IN]: [cookie({ name: "ahv-grant", domain: "idam.platform.hmcts.net" })] } })
      )
    ).toEqual([]);
  });

  it("should refuse a cookie whose domain does not cover the host it is set for", () => {
    const set = handoffCookies(
      input({
        cookies: [
          cookie({ domain: "other.example" }),
          cookie({ name: "wide", domain: ".example.com", path: "/" }),
          cookie({ name: "ok", domain: ".herokuapp.com" })
        ],
        signInCookies: { [SIGN_IN]: [cookie({ domain: "claims.herokuapp.com" })] }
      })
    );

    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/^ok=/);
  });

  it("should refuse a domain that only ends in the host's name", () => {
    expect(handoffCookies(input({ cookies: [cookie({ domain: "herokuapp.com.evil.example" }), cookie({ domain: "" }), cookie({ domain: "." })] }))).toEqual([]);
  });

  it("should set only the sign-in services the hub serves under every link, and nothing for an address that is not one", () => {
    const set = handoffCookies(
      input({
        signInCookies: {
          "https://evil.example": [cookie({ domain: "evil.example" })],
          "not a url": [cookie()],
          [SIGN_IN]: [cookie({ domain: "idam.platform.hmcts.net" })]
        }
      })
    );

    expect(set).toHaveLength(1);
    expect(set[0]).toContain(SIGN_IN_PREFIX);
  });

  it("should expire what the browser sent at the link's prefix, but not the viewer's own cookies", () => {
    const set = handoffCookies(input({ requestCookie: `session=old; theme=dark; ahv-f-${TOKEN}=sealed; ahv-last=f/${TOKEN}; ahv-grant=g` }));

    expect(set).toEqual([`session=; Path=${PREFIX}/; ${EPOCH}`, `theme=; Path=${PREFIX}/; ${EPOCH}`]);
  });

  it("should expire an old sign-in cookie at each sign-in service's prefix", () => {
    const set = handoffCookies(
      input({ requestCookie: "ahv-si-idam=old", signInOrigins: [SIGN_IN, "https://other.platform.hmcts.net:8443", SIGN_IN, "not a url"] })
    );

    expect(set).toEqual([
      `ahv-si-idam=; Path=${signInSegment("idam.platform.hmcts.net")}/; ${EPOCH}`,
      `ahv-si-idam=; Path=${signInSegment("other.platform.hmcts.net:8443")}/; ${EPOCH}`
    ]);
  });

  it("should leave the cookies the viewer never forwards for a link", () => {
    expect(handoffCookies(input({ requestCookie: "__Host-a=1; __SECURE-b=2; __host-c=3" }))).toEqual([]);
  });

  it("should expire each name once, and skip a name that could not be written back", () => {
    const set = handoffCookies(input({ requestCookie: "a=1; a=2; =3; b c=4; d" }));

    expect(set).toEqual([`a=; Path=${PREFIX}/; ${EPOCH}`, `d=; Path=${PREFIX}/; ${EPOCH}`]);
  });

  it("should put the expiries before the cookies the run sets, so one of the same name is the one left", () => {
    const set = handoffCookies(input({ requestCookie: "session=old", cookies: [cookie({ value: "new" })] }));

    expect(set).toEqual([`session=; Path=${PREFIX}/; ${EPOCH}`, `session=new; Path=${PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should set nothing for a run that ended with no cookies, from a browser that sent none", () => {
    expect(handoffCookies(input())).toEqual([]);
  });
});
