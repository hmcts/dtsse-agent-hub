import { describe, expect, it } from "vitest";
import { API, accepted, fakeApis, json, on } from "../service.test-helper.ts";
import { pipApi } from "./api.ts";
import { PIP_RUN_TOKEN, pipRunTokens, removePipRun, runEmail, runLocationId, runName, startPipRun } from "./run.ts";

const URLS = { data: API.pipData, account: API.pipAccount };
const TOKENS = { data: "d", account: "a" };

describe("startPipRun", () => {
  it("should mark the run with a token of its own and place its courts clear of pip's", () => {
    // Arrange
    const now = new Date("2026-12-11T10:00:00Z");

    // Act
    const runs = Array.from({ length: 20 }, () => startPipRun(now));

    // Assert
    for (const run of runs) {
      expect(run.token).toMatch(PIP_RUN_TOKEN);
      expect(run.startedAt).toBe("2026-12-11T10:00:00.000Z");
      expect(run.locationIdBase).toBeGreaterThanOrEqual(10_000_000);
      expect(run.locationIdBase % 100_000).toBe(0);
    }
    expect(new Set(runs.map((run) => run.token)).size).toBeGreaterThan(1);
    expect(startPipRun().token).toMatch(PIP_RUN_TOKEN);
  });

  it("should put the token before names and emails, and add the base to location ids", () => {
    // Arrange
    const run = { token: "uib0a1b2c", startedAt: "", locationIdBase: 10_300_000 };

    // Act
    const marked = [runName(run, "Oxford Combined Court Centre"), runEmail(run, "parity@example.com"), runLocationId(run, 27)];

    // Assert
    expect(marked).toEqual(["uib0a1b2c Oxford Combined Court Centre", "uib0a1b2c.parity@example.com", 10_300_027]);
    expect(() => runLocationId(run, 100_000)).toThrow("location 100000 is too large to place clear of pip's own locations");
  });
});

describe("removePipRun", () => {
  it("should delete what the run seeded by its whole token, what references a court before the court, its admin last", async () => {
    // Arrange
    const apis = fakeApis(accepted);

    // Act
    await removePipRun(pipApi(URLS, TOKENS, apis.fetch), "uib0a1b2c");

    // Assert
    expect(apis.calls()).toEqual([
      `DELETE ${API.pipAccount}/testing-support/subscription/uib0a1b2c`,
      `DELETE ${API.pipData}/testing-support/publication/uib0a1b2c`,
      `DELETE ${API.pipData}/testing-support/location/uib0a1b2c`,
      `DELETE ${API.pipAccount}/testing-support/application/uib0a1b2c`,
      `DELETE ${API.pipAccount}/testing-support/third-party/uib0a1b2c`,
      `DELETE ${API.pipAccount}/testing-support/audit/uib0a1b2c`,
      `DELETE ${API.pipAccount}/testing-support/account/uib0a1b2c`
    ]);
  });

  it("should refuse anything but a whole run token, deleting nothing, as pip deletes by prefix", async () => {
    // Arrange
    const apis = fakeApis(accepted);
    const api = pipApi(URLS, TOKENS, apis.fetch);

    // Act
    const attempts = ["uib", "uib0a1b", "", "uib0a1b2c3", "TEST_"].map((token) => removePipRun(api, token));

    // Assert
    for (const attempt of attempts) {
      await expect(attempt).rejects.toThrow("is not a pip run token");
    }
    expect(apis.sent).toEqual([]);
  });

  it("should stop and say what it could not delete when pip refuses", async () => {
    // Arrange
    const apis = fakeApis(
      on("DELETE", API.pipData, /^\/testing-support\/location\//, () => new Response("in use", { status: 500 })),
      accepted
    );

    // Act
    const work = removePipRun(pipApi(URLS, TOKENS, apis.fetch), "uib0a1b2c");

    // Assert
    await expect(work).rejects.toThrow("deleting run uib0a1b2c's courts failed: 500 in use");
    expect(apis.sent).toHaveLength(3);
  });
});

describe("pipRunTokens", () => {
  it("should list the run tokens on pip's courts once each, in order, ignoring other courts", async () => {
    // Arrange
    const apis = fakeApis(
      on("GET", API.pipData, "/locations", () =>
        json([
          { name: "uibffffff Oxford" },
          { name: "uib0a1b2c Leeds" },
          { name: "uib0a1b2c Leeds Welsh" },
          { name: "Oxford Combined Court Centre" },
          { name: "uib0a1b2 short" },
          { name: "uibzzzzzz Not hex" },
          {}
        ])
      )
    );

    // Act
    const tokens = await pipRunTokens(pipApi(URLS, TOKENS, apis.fetch));

    // Assert
    expect(tokens).toEqual(["uib0a1b2c", "uibffffff"]);
  });
});
