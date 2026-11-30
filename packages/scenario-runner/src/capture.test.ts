import { describe, expect, it } from "vitest";
import { fakePage } from "./__fixtures__/fakes.ts";
import { readCapture, readJsonPath } from "./capture.ts";

describe("readJsonPath", () => {
  const body = { case: { id: 7, parties: [{ id: "p1" }], ok: true, nested: {} } };

  it("should read a dotted path through objects and arrays", () => {
    expect(readJsonPath(body, "case.id")).toBe("7");
    expect(readJsonPath(body, "case.parties.0.id")).toBe("p1");
    expect(readJsonPath(body, "case.ok")).toBe("true");
  });

  it("should refuse a missing path and a non-scalar", () => {
    expect(() => readJsonPath(body, "case.nope")).toThrow("nothing at case.nope");
    expect(() => readJsonPath(undefined, "a")).toThrow("nothing at a");
    expect(() => readJsonPath(body, "case.nested")).toThrow("not a string, number or boolean");
  });
});

describe("readCapture", () => {
  it("should take group one of a pattern matched on the address", async () => {
    expect(await readCapture({ url: "/case/(\\d+)" }, { url: "https://a.test/case/1234/x", timeoutMs: 1 })).toBe("1234");
  });

  it("should take the whole match when the pattern has no group", async () => {
    expect(await readCapture({ url: "\\d+" }, { url: "https://a.test/case/1234", timeoutMs: 1 })).toBe("1234");
  });

  it("should fail on an address the pattern misses, without echoing the query", async () => {
    await expect(readCapture({ url: "nope" }, { url: "https://a.test/p?token=secret", timeoutMs: 1 })).rejects.toThrow("the address /p does not match /nope/");
  });

  it("should render names into the pattern, path and selector", async () => {
    const render = (value: string) => value.replace("{{p}}", "case");
    expect(await readCapture({ url: "/{{p}}/(\\d+)" }, { url: "https://a.test/case/12", timeoutMs: 1 }, render)).toBe("12");
    expect(await readCapture({ json: "{{p}}" }, { url: "u", json: { case: "x" }, timeoutMs: 1 }, render)).toBe("x");
    const { page } = fakePage({ text: "ref: 9" });
    expect(await readCapture({ text: { selector: "#{{p}}", regex: "ref: (\\d)" } }, { url: "u", page, timeoutMs: 1 }, render)).toBe("9");
  });

  it("should read json from an http step only", async () => {
    expect(await readCapture({ json: "a" }, { url: "https://a.test/", json: { a: "x" }, timeoutMs: 1 })).toBe("x");
    await expect(readCapture({ json: "a" }, { url: "https://a.test/", timeoutMs: 1 })).rejects.toThrow("needs an http step");
  });

  it("should read the text of an element, with or without a pattern", async () => {
    const { page } = fakePage({ text: "  Case ref: AB-12  " });
    expect(await readCapture({ text: { selector: "#ref" } }, { url: "u", page, timeoutMs: 1 })).toBe("Case ref: AB-12");
    expect(await readCapture({ text: { selector: "#ref", regex: "ref: (\\S+)" } }, { url: "u", page, timeoutMs: 1 })).toBe("AB-12");
  });

  it("should refuse a text capture with no page", async () => {
    await expect(readCapture({ text: { selector: "#ref" } }, { url: "u", timeoutMs: 1 })).rejects.toThrow("needs a browser step");
    await expect(readCapture({}, { url: "u", timeoutMs: 1 })).rejects.toThrow("needs a browser step");
  });
});
