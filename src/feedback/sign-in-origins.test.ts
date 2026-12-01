import { describe, expect, it } from "vitest";
import { checkSignInOrigins, effectiveSignInOrigins } from "./sign-in-origins.ts";

const PRODUCTION = { NODE_ENV: "production" };
const HUB = ["https://idam-web-public.aat.platform.hmcts.net"];

function origins(values: string[], hubWide: string[] = HUB, env = PRODUCTION): string[] {
  const checked = checkSignInOrigins(values, hubWide, env);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.origins.map(({ origin }) => origin);
}

function refusal(values: string[], env = PRODUCTION): string {
  const checked = checkSignInOrigins(values, HUB, env);
  return checked.ok ? "accepted" : checked.error;
}

describe("checkSignInOrigins", () => {
  it("should normalise each value to its origin, once, and drop one the hub-wide list has", () => {
    expect(
      origins(["https://IDAM-sim.example.com/", "https://idam-sim.example.com", "https://idam-web-public.aat.platform.hmcts.net", "https://other.example.com"])
    ).toEqual(["https://idam-sim.example.com", "https://other.example.com"]);
  });

  it("should name the position of the value it refuses", () => {
    expect(refusal(["https://ok.example.com", "http://idam.example.com"])).toBe("signInOrigins.1: must be https");
    expect(refusal(["not a url"])).toBe("signInOrigins.0: not a URL");
  });

  it("should refuse a path, query, fragment or credentials", () => {
    expect(refusal(["https://idam.example.com/login"])).toContain("origin only");
    expect(refusal(["https://idam.example.com/?a=1"])).toContain("origin only");
    expect(refusal(["https://idam.example.com/#top"])).toContain("origin only");
    expect(refusal(["https://user:pw@idam.example.com"])).toContain("user name or password");
  });

  it("should refuse a private host and a port, as a link's address is", () => {
    expect(refusal(["https://10.0.0.1"])).toBe("signInOrigins.0: must be on the public internet");
    expect(refusal(["https://localhost"])).toBe("signInOrigins.0: must be on the public internet");
    expect(refusal(["https://idam.example.com:8443"])).toBe("signInOrigins.0: must be on the default https port");
  });

  it("should allow http, a port and a private host only where private targets are allowed", () => {
    const local = { NODE_ENV: "development", FEEDBACK_ALLOW_PRIVATE_TARGETS: "true" };

    expect(origins(["http://localhost:5062"], HUB, local)).toEqual(["http://localhost:5062"]);
    expect(refusal(["http://localhost:5062"], { ...local, NODE_ENV: "production" })).toBe("signInOrigins.0: must be https");
  });

  it("should accept none", () => {
    expect(origins([])).toEqual([]);
  });
});

describe("effectiveSignInOrigins", () => {
  it("should list the hub-wide origins first and each origin once", () => {
    expect(effectiveSignInOrigins(["https://b.example", "https://a.example"], ["https://a.example"])).toEqual(["https://a.example", "https://b.example"]);
  });
});
