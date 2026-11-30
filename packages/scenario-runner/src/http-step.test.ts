import { describe, expect, it, vi } from "vitest";
import { fakeRequest } from "./__fixtures__/fakes.ts";
import { runHttpStep } from "./http-step.ts";
import { createOriginAllowlist } from "./origins.ts";
import type { HttpStep } from "./protocol.ts";
import { createScope } from "./template.ts";

const allowed = createOriginAllowlist(["https://a.test"]);
const scope = () => {
  const s = createScope({ target: "https://a.test", signIn: {}, secrets: { pw: "hunter2" } });
  s.set("ref", "42");
  return s;
};
const run = (step: HttpStep, responses: Parameters<typeof fakeRequest>[0], guard: (url: string) => Promise<void> = async () => undefined) => {
  const { request, seen } = fakeRequest(responses);
  return { done: runHttpStep(step, scope(), "https://a.test", allowed, guard, request, 100), seen };
};

describe("runHttpStep", () => {
  it("should refuse a request whose address the guard refuses, before sending it", async () => {
    const { done, seen } = run({ method: "GET", url: "/x" }, [{ status: 200 }], () => Promise.reject(new Error("a.test is not on the public internet")));
    await expect(done).rejects.toThrow("not on the public internet");
    expect(seen).toEqual([]);
  });

  it("should hold each redirect hop to the guard", async () => {
    const guard = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("refused"));
    const { done, seen } = run({ method: "GET", url: "/x" }, [{ status: 302, headers: { location: "/y" } }], guard);
    await expect(done).rejects.toThrow("refused");
    expect(seen).toHaveLength(1);
  });

  it("should send a templated request to an address relative to the target and parse a json body", async () => {
    const { done, seen } = run({ method: "POST", url: "/api/{{ref}}", headers: { "x-key": "{{secret:pw}}" }, json: { a: ["{{ref}}"] } }, [
      { status: 201, body: '{"id":"x"}' }
    ]);
    expect(await done).toEqual({ url: "https://a.test/api/42", status: 201, json: { id: "x" } });
    expect(seen[0]).toEqual({
      url: "https://a.test/api/42",
      options: { method: "POST", headers: { "x-key": "hunter2" }, data: { a: ["42"] }, form: undefined, maxRedirects: 0, failOnStatusCode: false, timeout: 100 }
    });
  });

  it("should send a form", async () => {
    const { done, seen } = run({ method: "POST", url: "/login", form: { pw: "{{secret:pw}}" } }, [{ status: 200 }]);
    await done;
    expect(seen[0]?.options.form).toEqual({ pw: "hunter2" });
  });

  it("should leave json undefined when the body is not json", async () => {
    const { done } = run({ method: "GET", url: "/" }, [{ status: 200, body: "<html>" }]);
    expect((await done).json).toBeUndefined();
  });

  it("should follow a redirect on an allowed origin, turning a POST into a GET", async () => {
    const { done, seen } = run({ method: "POST", url: "/login", form: { a: "b" } }, [{ status: 302, headers: { location: "/home" } }, { status: 200 }]);
    expect((await done).url).toBe("https://a.test/home");
    expect(seen[1]?.url).toBe("https://a.test/home");
    expect(seen[1]?.options.method).toBe("GET");
    expect(seen[1]?.options.form).toBeUndefined();
  });

  it("should keep the method and body across a 307", async () => {
    const { done, seen } = run({ method: "POST", url: "/login", json: { a: 1 } }, [{ status: 307, headers: { location: "/again" } }, { status: 200 }]);
    await done;
    expect(seen[1]?.options.method).toBe("POST");
    expect(seen[1]?.options.data).toEqual({ a: 1 });
  });

  it("should refuse a redirect to another origin", async () => {
    const { done, seen } = run({ method: "GET", url: "/" }, [{ status: 302, headers: { location: "https://evil.test/steal" } }]);
    await expect(done).rejects.toThrow("https://evil.test is not an origin");
    expect(seen).toHaveLength(1);
  });

  it("should refuse a request to another origin before sending it", async () => {
    const { done, seen } = run({ method: "GET", url: "https://evil.test/" }, []);
    await expect(done).rejects.toThrow("not an origin this run may reach");
    expect(seen).toHaveLength(0);
  });

  it("should fail on an error status", async () => {
    await expect(run({ method: "GET", url: "/boom" }, [{ status: 500 }]).done).rejects.toThrow("GET /boom answered 500");
  });

  it("should fail on a redirect loop", async () => {
    const loop = Array.from({ length: 12 }, () => ({ status: 302, headers: { location: "/x" } }));
    await expect(run({ method: "GET", url: "/x" }, loop).done).rejects.toThrow("redirected more than 10 times");
  });

  it("should treat a redirect with no location as a response", async () => {
    expect((await run({ method: "GET", url: "/" }, [{ status: 304 }]).done).status).toBe(304);
  });
});
