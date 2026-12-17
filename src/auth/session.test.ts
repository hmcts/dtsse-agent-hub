import { describe, expect, it } from "vitest";
import { readSession, SESSION_MAX_AGE, type Session, sealSession } from "./session.ts";
import { authSettings, sessionSecret } from "./settings.ts";

const SECRET = "a-test-session-secret-long-enough-to-be-plausible";

const READER: Session = { oid: "0000-1111", tid: "tenant-1", name: "A Reader", email: "a.reader@justice.gov.uk", aiGateway: false, actionLogReader: false };

describe("sealSession and readSession", () => {
  it("should carry a reader back out unchanged", async () => {
    expect(await readSession(await sealSession(READER, SECRET), SECRET)).toEqual(READER);
  });

  it("should carry a reader with no email address", async () => {
    const anonymous: Session = { oid: "0000-2222", tid: "tenant-1", name: "No Address", aiGateway: false, actionLogReader: false };

    expect(await readSession(await sealSession(anonymous, SECRET), SECRET)).toEqual(anonymous);
  });

  it("should carry the AIGateway.User role when the reader holds it", async () => {
    const gateway: Session = { ...READER, aiGateway: true };

    expect(await readSession(await sealSession(gateway, SECRET), SECRET)).toEqual(gateway);
  });

  it("should read no AIGateway.User role when the cookie was sealed without the field", async () => {
    const { seal } = await import("./sealed.ts");
    const older = await seal({ oid: "0000-1111", tid: "tenant-1", name: "A Reader" }, SECRET, SESSION_MAX_AGE);

    expect(await readSession(older, SECRET)).toEqual({ oid: "0000-1111", tid: "tenant-1", name: "A Reader", aiGateway: false, actionLogReader: false });
  });

  it("should read no AIGateway.User role when the field is anything but true", async () => {
    const { seal } = await import("./sealed.ts");
    const odd = await seal({ oid: "0000-1111", tid: "tenant-1", name: "A Reader", aiGateway: "true" }, SECRET, SESSION_MAX_AGE);

    expect((await readSession(odd, SECRET))?.aiGateway).toBe(false);
  });

  it("should carry the ActionLog.Reader role when the reader holds it", async () => {
    const reader: Session = { ...READER, actionLogReader: true };

    expect(await readSession(await sealSession(reader, SECRET), SECRET)).toEqual(reader);
  });

  it.each([undefined, "true", 1])("should read no ActionLog.Reader role when the field is %j", async (field) => {
    const { seal } = await import("./sealed.ts");
    const odd = await seal(
      { oid: "0000-1111", tid: "tenant-1", name: "A Reader", ...(field === undefined ? {} : { actionLogReader: field }) },
      SECRET,
      SESSION_MAX_AGE
    );

    expect((await readSession(odd, SECRET))?.actionLogReader).toBe(false);
  });

  it("should not put the reader's identity where a browser can read it", async () => {
    // The point of encrypting rather than signing: none of this should be legible in the cookie.
    const sealed = await sealSession(READER, SECRET);

    expect(sealed).not.toContain("A Reader");
    expect(sealed).not.toContain("justice.gov.uk");
  });

  it("should refuse a cookie sealed under a different secret", async () => {
    expect(await readSession(await sealSession(READER, "a-completely-different-secret"), SECRET)).toBeUndefined();
  });

  it("should refuse a tampered cookie rather than trusting part of it", async () => {
    const sealed = await sealSession(READER, SECRET);
    const tampered = `${sealed.slice(0, -4)}AAAA`;

    expect(await readSession(tampered, SECRET)).toBeUndefined();
  });

  it("should refuse a cookie that has expired", async () => {
    const issued = new Date(Date.now() - (SESSION_MAX_AGE + 60) * 1000);

    expect(await readSession(await sealSession(READER, SECRET, issued), SECRET)).toBeUndefined();
  });

  it("should refuse a cookie from before sessions were keyed by oid", async () => {
    const { seal } = await import("./sealed.ts");
    const legacy = await seal({ subject: "0000-1111", name: "A Reader" }, SECRET, SESSION_MAX_AGE);

    expect(await readSession(legacy, SECRET)).toBeUndefined();
  });

  it.each([
    ["nothing", undefined],
    ["an empty string", ""],
    ["a value that is not a token at all", "not-a-jwe"]
  ])("should refuse %s", async (_label, cookie) => {
    expect(await readSession(cookie, SECRET)).toBeUndefined();
  });
});

describe("sealing and verifying across the two readers", () => {
  it("should verify a cookie the callback sealed, given an untrimmed environment value", async () => {
    const env = {
      ENTRA_TENANT_ID: "t",
      ENTRA_CLIENT_ID: "c",
      ENTRA_CLIENT_SECRET: "s",
      ENTRA_REDIRECT_URI: "https://agent-hub.example/auth/callback",
      SESSION_SECRET: "  a-vault-secret-with-surrounding-space\n"
    };

    const sealed = await sealSession(READER, authSettings(env).sessionSecret);

    expect(await readSession(sealed, sessionSecret(env) as string)).toEqual(READER);
  });
});
