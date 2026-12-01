import { describe, expect, it } from "vitest";
import { checkSignInOrigins, effectiveSignInOrigins } from "./sign-in-origins.ts";

const PRODUCTION = { NODE_ENV: "production" };
const OWN = {
  settings: { host: "viewer.example.com", hubOrigin: "https://hub.example.com" },
  linkOrigins: ["https://proto.example.com"]
};

function origins(values: string[], env = PRODUCTION): string[] {
  const checked = checkSignInOrigins(values, env, OWN);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.origins.map(({ origin }) => origin);
}

function refusal(values: string[], env = PRODUCTION): string {
  const checked = checkSignInOrigins(values, env, OWN);
  return checked.ok ? "accepted" : checked.error;
}

describe("checkSignInOrigins", () => {
  it("should normalise each value to its origin, once, and count the repeats", () => {
    const checked = checkSignInOrigins(["https://IDAM-sim.example.com/", "https://idam-sim.example.com", "https://other.example.com"], PRODUCTION, OWN);

    expect(checked).toEqual({
      ok: true,
      origins: [
        { origin: "https://idam-sim.example.com", hostname: "idam-sim.example.com", index: 0 },
        { origin: "https://other.example.com", hostname: "other.example.com", index: 2 }
      ],
      merged: 1
    });
  });

  it("should keep an origin the hub-wide list also has", () => {
    expect(origins(["https://idam-web-public.aat.platform.hmcts.net"])).toEqual(["https://idam-web-public.aat.platform.hmcts.net"]);
  });

  it("should name the position of the value it refuses, in the schema's form", () => {
    expect(refusal(["https://ok.example.com", "http://idam.example.com"])).toBe("sign_in_origins.1: must be https");
    expect(refusal(["not a url"])).toBe("sign_in_origins.0: not a URL");
  });

  it("should refuse the prototype's own address, the viewer's and the hub's", () => {
    expect(refusal(["https://proto.example.com"])).toBe("sign_in_origins.0: that is this prototype's own address");
    expect(refusal(["https://ok.example.com", "https://viewer.example.com"])).toBe("sign_in_origins.1: that is the viewer's address");
    expect(refusal(["https://hub.example.com"])).toBe("sign_in_origins.0: that is the hub's address");
  });

  it("should check only the prototype's links when the viewer is off", () => {
    expect(checkSignInOrigins(["https://hub.example.com"], PRODUCTION, { linkOrigins: [] }).ok).toBe(true);
  });

  it("should refuse a path, query, fragment or credentials", () => {
    expect(refusal(["https://idam.example.com/login"])).toContain("origin only");
    expect(refusal(["https://idam.example.com/?a=1"])).toContain("origin only");
    expect(refusal(["https://idam.example.com/#top"])).toContain("origin only");
    expect(refusal(["https://user:pw@idam.example.com"])).toContain("user name or password");
  });

  it("should refuse a private host and a port, as a link's address is", () => {
    expect(refusal(["https://10.0.0.1"])).toBe("sign_in_origins.0: must be on the public internet");
    expect(refusal(["https://localhost"])).toBe("sign_in_origins.0: must be on the public internet");
    expect(refusal(["https://idam.example.com:8443"])).toBe("sign_in_origins.0: must be on the default https port");
  });

  it("should allow http, a port and a private host only where private targets are allowed", () => {
    const local = { NODE_ENV: "development", FEEDBACK_ALLOW_PRIVATE_TARGETS: "true" };

    expect(origins(["http://localhost:5062"], local)).toEqual(["http://localhost:5062"]);
    expect(refusal(["http://localhost:5062"], { ...local, NODE_ENV: "production" })).toBe("sign_in_origins.0: must be https");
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
