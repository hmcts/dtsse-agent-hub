import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../agent-api/http.ts";
import { verifyFigmaToken } from "./figma.ts";

const TOKEN = "figd_a2b3c4d5e6f708192a3b4c5d6e7f8091";

function answer(status: number, body: unknown = {}): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(typeof body === "string" ? body : JSON.stringify(body), { status })));
}

async function refusal(): Promise<HttpError> {
  return (await verifyFigmaToken(TOKEN).then(
    () => undefined,
    (error: unknown) => error
  )) as HttpError;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("verifyFigmaToken", () => {
  it("should ask Figma who the token is for, with the token in the X-Figma-Token header", async () => {
    answer(200, { email: "a.person@hmcts.net", handle: "A Person" });

    await verifyFigmaToken(TOKEN);

    expect(fetch).toHaveBeenCalledWith("https://api.figma.com/v1/me", expect.objectContaining({ headers: { "X-Figma-Token": TOKEN } }));
  });

  it("should label the token with the email when Figma gives one", async () => {
    answer(200, { email: " a.person@hmcts.net ", handle: "A Person" });

    expect(await verifyFigmaToken(TOKEN)).toBe("a.person@hmcts.net");
  });

  it("should label the token with the handle when Figma gives no email", async () => {
    answer(200, { handle: "A Person" });

    expect(await verifyFigmaToken(TOKEN)).toBe("A Person");
  });

  it.each([
    ["no name", {}],
    ["a body that is not JSON", "<html>"],
    ["blank names", { email: " ", handle: "" }]
  ])("should accept the token without a label when Figma answers with %s", async (_label, body) => {
    answer(200, body);

    expect(await verifyFigmaToken(TOKEN)).toBeNull();
  });

  it.each([401, 403])("should refuse the token with a 400 when Figma answers %i", async (status) => {
    answer(status);

    const error = await refusal();

    expect(error).toBeInstanceOf(HttpError);
    expect([error.status, error.message]).toEqual([400, expect.stringContaining("a token without current_user:read is refused")]);
    expect(error.message).not.toContain(TOKEN);
  });

  it.each([429, 500, 503])("should ask the person to try again with a 502 when Figma answers %i", async (status) => {
    answer(status);

    const error = await refusal();

    expect([error.status, error.message]).toEqual([502, `Figma could not check that token (it answered ${status}); try again`]);
  });

  it("should ask the person to try again with a 502 when Figma cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

    const error = await refusal();

    expect([error.status, error.message]).toEqual([502, "could not reach Figma to check that token; try again"]);
  });
});
