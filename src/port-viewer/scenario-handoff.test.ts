import { describe, expect, it } from "vitest";
import type { RunnerCookie } from "../feedback/scenario-runner-client.ts";
import { prototypeHandoffCookies, setCookieValue, signInHandoffCookies } from "./scenario-handoff.ts";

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

function prototype(overrides: Partial<Parameters<typeof prototypeHandoffCookies>[0]> = {}): Parameters<typeof prototypeHandoffCookies>[0] {
  return { token: TOKEN, requestCookie: null, target: { hostname: "claims.herokuapp.com" }, cookies: [], now: NOW, ...overrides };
}

function signIn(overrides: Partial<Parameters<typeof signInHandoffCookies>[0]> = {}): Parameters<typeof signInHandoffCookies>[0] {
  return { token: TOKEN, host: "idam.platform.hmcts.net", requestCookie: null, signInOrigins: [SIGN_IN], signInCookies: {}, now: NOW, ...overrides };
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

describe("prototypeHandoffCookies", () => {
  it("should set a prototype cookie under the link's prefix as the viewer sets the prototype's own", () => {
    expect(prototypeHandoffCookies(prototype({ cookies: [cookie()] }))).toEqual([`session=abc; Path=${PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should keep a cookie's own path under the link's prefix and drop its domain", () => {
    const [set] = prototypeHandoffCookies(prototype({ cookies: [cookie({ path: "/account", domain: ".herokuapp.com" })] }));

    expect(set).toContain(`Path=${PREFIX}/account`);
    expect(set).not.toMatch(/domain/i);
  });

  it("should refuse a prototype's __Host- cookie, as the viewer does for any link", () => {
    expect(prototypeHandoffCookies(prototype({ cookies: [cookie({ name: "__Host-csrf" })] }))).toEqual([]);
  });

  it("should refuse a cookie named like the viewer's own", () => {
    expect(prototypeHandoffCookies(prototype({ cookies: [cookie({ name: "ahv-f-x" })] }))).toEqual([]);
  });

  it("should refuse a cookie whose domain does not cover the host it is set for", () => {
    const set = prototypeHandoffCookies(
      prototype({
        cookies: [cookie({ domain: "other.example" }), cookie({ name: "wide", domain: ".example.com" }), cookie({ name: "ok", domain: ".herokuapp.com" })]
      })
    );

    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/^ok=/);
  });

  it("should refuse a domain that only ends in the host's name", () => {
    expect(
      prototypeHandoffCookies(prototype({ cookies: [cookie({ domain: "herokuapp.com.evil.example" }), cookie({ domain: "" }), cookie({ domain: "." })] }))
    ).toEqual([]);
  });

  it("should expire what the browser sends at the link's prefix, but not the viewer's own cookies", () => {
    const set = prototypeHandoffCookies(prototype({ requestCookie: `session=old; theme=dark; ahv-f-${TOKEN}=sealed; ahv-last=f/${TOKEN}; ahv-grant=g` }));

    expect(set).toEqual([`session=; Path=${PREFIX}/; ${EPOCH}`, `theme=; Path=${PREFIX}/; ${EPOCH}`]);
  });

  it("should leave the cookies the viewer never forwards for a link", () => {
    expect(prototypeHandoffCookies(prototype({ requestCookie: "__Host-a=1; __SECURE-b=2; __host-c=3" }))).toEqual([]);
  });

  it("should expire each name once, and skip a name that could not be written back", () => {
    const set = prototypeHandoffCookies(prototype({ requestCookie: "a=1; a=2; =3; b c=4; d" }));

    expect(set).toEqual([`a=; Path=${PREFIX}/; ${EPOCH}`, `d=; Path=${PREFIX}/; ${EPOCH}`]);
  });

  it("should put the expiries before the cookies the run sets, so one of the same name is the one left", () => {
    const set = prototypeHandoffCookies(prototype({ requestCookie: "session=old", cookies: [cookie({ value: "new" })] }));

    expect(set).toEqual([`session=; Path=${PREFIX}/; ${EPOCH}`, `session=new; Path=${PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should not touch a sign-in cookie, which the browser does not send at the link's prefix", () => {
    expect(prototypeHandoffCookies(prototype({ requestCookie: "ahv-si-idam=old" }))).toEqual([]);
  });
});

describe("signInHandoffCookies", () => {
  const IDAM = { [SIGN_IN]: [cookie({ name: "idam", domain: "idam.platform.hmcts.net" })] };

  it("should set a sign-in service's cookie under its own prefix with the name the viewer keeps those under", () => {
    expect(signInHandoffCookies(signIn({ signInCookies: IDAM }))).toEqual([`ahv-si-idam=abc; Path=${SIGN_IN_PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should keep a sign-in service's __Host- cookie, which its prefix no longer makes one", () => {
    const [set] = signInHandoffCookies(signIn({ signInCookies: { [SIGN_IN]: [cookie({ name: "__Host-idam", domain: "idam.platform.hmcts.net" })] } }));

    expect(set).toBe(`ahv-si-__Host-idam=abc; Path=${SIGN_IN_PREFIX}/; HttpOnly; Secure; SameSite=Lax`);
  });

  it("should expire the sign-in cookies the browser sends at the service's prefix, and nothing else it sends", () => {
    const set = signInHandoffCookies(signIn({ requestCookie: `ahv-si-idam=old; ahv-si-other=x; session=new; ahv-grant=g` }));

    expect(set).toEqual([`ahv-si-idam=; Path=${SIGN_IN_PREFIX}/; ${EPOCH}`, `ahv-si-other=; Path=${SIGN_IN_PREFIX}/; ${EPOCH}`]);
  });

  it("should expire at the prefix of a service with a port", () => {
    const set = signInHandoffCookies(signIn({ host: "other.platform.hmcts.net:8443", requestCookie: "ahv-si-a=1" }));

    expect(set).toEqual([`ahv-si-a=; Path=${signInSegment("other.platform.hmcts.net:8443")}/; ${EPOCH}`]);
  });

  it("should put the expiries before the cookies the run sets, so one of the same name is the one left", () => {
    const set = signInHandoffCookies(signIn({ requestCookie: "ahv-si-idam=old", signInCookies: IDAM }));

    expect(set).toEqual([`ahv-si-idam=; Path=${SIGN_IN_PREFIX}/; ${EPOCH}`, `ahv-si-idam=abc; Path=${SIGN_IN_PREFIX}/; HttpOnly; Secure; SameSite=Lax`]);
  });

  it("should set only the cookies of the service the hop is under", () => {
    const other = "https://other.platform.hmcts.net";
    const set = signInHandoffCookies(
      signIn({ signInOrigins: [SIGN_IN, other], signInCookies: { ...IDAM, [other]: [cookie({ name: "o", domain: "other.platform.hmcts.net" })] } })
    );

    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/^ahv-si-idam=/);
  });

  it("should set only the sign-in services the hub serves under every link, and nothing for an address that is not one", () => {
    const set = signInHandoffCookies(
      signIn({ signInCookies: { "https://evil.example": [cookie({ domain: "evil.example" })], "not a url": [cookie()], ...IDAM } })
    );

    expect(set).toHaveLength(1);
    expect(set[0]).toContain(SIGN_IN_PREFIX);
  });

  it("should refuse a cookie whose domain does not cover the service", () => {
    expect(signInHandoffCookies(signIn({ signInCookies: { [SIGN_IN]: [cookie({ domain: "claims.herokuapp.com" })] } }))).toEqual([]);
  });

  it("should set nothing for a run with no cookies, from a browser that sent none", () => {
    expect(signInHandoffCookies(signIn())).toEqual([]);
  });
});
