import { describe, expect, it } from "vitest";
import { openScenarioSecrets, scenarioSecretBody, scenarioSecretNameBody, sealScenarioSecrets } from "./scenario-secrets.ts";

describe("scenario secrets", () => {
  it("should seal secrets so that the plain value is not in what is stored, and open them again", async () => {
    const sealed = await sealScenarioSecrets({ PASSWORD: "hunter2" }, "session-secret");

    expect(sealed).not.toContain("hunter2");
    expect(await openScenarioSecrets(sealed, "session-secret")).toEqual({ PASSWORD: "hunter2" });
  });

  it("should keep a name that is also an object property", async () => {
    const sealed = await sealScenarioSecrets(Object.fromEntries([["__proto__", "x"]]), "s");

    expect(Object.keys(await openScenarioSecrets(sealed, "s"))).toEqual(["__proto__"]);
  });

  it("should open as none when there is nothing, the secret was rotated, or it is not a seal", async () => {
    const sealed = await sealScenarioSecrets({ A: "b" }, "one");

    expect(await openScenarioSecrets(null, "one")).toEqual({});
    expect(await openScenarioSecrets(sealed, "two")).toEqual({});
    expect(await openScenarioSecrets("garbage", "one")).toEqual({});
  });

  it("should not open a seal made for another purpose, or drop in a value that is not text", async () => {
    const { seal } = await import("../auth/sealed.ts");
    const other = await seal({ purpose: "viewer-cookie", secrets: { A: "b" } }, "one\u0000agent-hub:scenario-secrets", 60);
    const mixed = await seal({ purpose: "scenario-secrets", secrets: { A: "b", B: 2 } }, "one\u0000agent-hub:scenario-secrets", 60);
    const none = await seal({ purpose: "scenario-secrets", secrets: null }, "one\u0000agent-hub:scenario-secrets", 60);

    expect(await openScenarioSecrets(other, "one")).toEqual({});
    expect(await openScenarioSecrets(mixed, "one")).toEqual({ A: "b" });
    expect(await openScenarioSecrets(none, "one")).toEqual({});
  });

  it("should accept a name the recipe can use and a non-empty value", () => {
    expect(scenarioSecretBody.parse({ name: " idam.password-1 ", value: "x" })).toEqual({ name: "idam.password-1", value: "x" });
    expect(scenarioSecretNameBody.parse({ name: "A_b" })).toEqual({ name: "A_b" });
  });

  it.each([
    { name: "has space", value: "x" },
    { name: "", value: "x" },
    { name: "a".repeat(61), value: "x" },
    { name: "ok", value: "" },
    { name: "ok", value: "x".repeat(2_001) },
    { name: "ok", value: "x", extra: 1 }
  ])("should refuse %j", (body) => {
    expect(scenarioSecretBody.safeParse(body).success).toBe(false);
  });
});
