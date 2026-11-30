import { describe, expect, it } from "vitest";
import { createOriginAllowlist, originOf, resolveWithin } from "./origins.ts";

describe("originOf", () => {
  it("should give the origin of an http or https URL", () => {
    expect(originOf("https://a.test/x?y=1")).toBe("https://a.test");
    expect(originOf("http://localhost:8080/")).toBe("http://localhost:8080");
  });

  it.each(["file:///etc/passwd", "ftp://a.test/", "javascript:alert(1)", "data:text/html,x", "not a url"])("should refuse %s", (value) => {
    expect(originOf(value)).toBeUndefined();
  });
});

describe("OriginAllowlist", () => {
  const allowed = createOriginAllowlist(["https://a.test", "https://idam.test"]);

  it("should allow only the origins it holds", () => {
    expect(allowed.allows("https://a.test/path")).toBe(true);
    expect(allowed.allows("https://idam.test/login")).toBe(true);
    expect(allowed.allows("https://evil.test/")).toBe(false);
    expect(allowed.allows("http://a.test/")).toBe(false);
    expect(allowed.allows("https://a.test.evil.test/")).toBe(false);
    expect(allowed.allows("file:///etc/passwd")).toBe(false);
  });

  it("should resolve a relative address against the target", () => {
    expect(resolveWithin("https://a.test/start", "/next?x=1", allowed)).toBe("https://a.test/next?x=1");
    expect(resolveWithin("https://a.test/start", "https://idam.test/o", allowed)).toBe("https://idam.test/o");
  });

  it("should refuse an address outside the allowlist", () => {
    expect(() => resolveWithin("https://a.test/", "https://evil.test/x", allowed)).toThrow("https://evil.test is not an origin");
    expect(() => resolveWithin("https://a.test/", "javascript:1", allowed)).toThrow("that address is not an origin");
  });
});
