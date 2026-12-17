import { describe, expect, it } from "vitest";
import { fakeHub } from "./hub.test-helper.ts";
import type { HubClient } from "./hub.ts";
import { activeTokens, leftoverTokens, seedLedger } from "./seeds.ts";
import { specFor } from "./service.test-helper.ts";

describe("seedLedger", () => {
  it("should tell the hub of the run's own token before anything is seeded", async () => {
    // Arrange
    const fake = fakeHub(specFor());
    const ledger = seedLedger(fake.hub, () => undefined);

    // Act
    await ledger.record("pip", "uib0a1b2c");

    // Assert
    expect(fake.seeds).toEqual([{ recorded: [{ service: "pip", token: "uib0a1b2c" }] }]);
  });

  it("should refuse to go on when the hub does not record the token, so nothing is seeded untracked", async () => {
    // Arrange
    const fake = fakeHub(specFor());
    fake.refuseSeeds();
    const ledger = seedLedger(fake.hub, () => undefined);

    // Act
    const work = ledger.record("cath", "uicabcdefgh1");

    // Assert
    await expect(work).rejects.toThrow("the hub did not record the run's cath token, so nothing was seeded: the hub answered 503");
  });

  it("should log and report each removal, and nothing when there was none", async () => {
    // Arrange
    const fake = fakeHub(specFor());
    const lines: string[] = [];
    const ledger = seedLedger(fake.hub, (line) => lines.push(line));

    // Act
    await ledger.removed("pip", []);
    await ledger.removed("pip", ["uib0a1b2c"]);
    await ledger.removed("cath", ["uicabcdefgh1", "uicabcdefgh2"]);

    // Assert
    expect(lines).toEqual(["removed pip run uib0a1b2c", "removed cath runs uicabcdefgh1, uicabcdefgh2"]);
    expect(fake.seeds).toEqual([
      { removed: [{ service: "pip", token: "uib0a1b2c" }] },
      {
        removed: [
          { service: "cath", token: "uicabcdefgh1" },
          { service: "cath", token: "uicabcdefgh2" }
        ]
      }
    ]);
  });

  it("should only log a removal the hub was not told of, as the token comes back as a leftover", async () => {
    // Arrange
    const hub = {
      ...fakeHub(specFor()).hub,
      seeds: async () => {
        throw new Error("the hub answered 503");
      }
    } satisfies HubClient;
    const lines: string[] = [];
    const ledger = seedLedger(hub, (line) => lines.push(line));

    // Act
    await ledger.removed("pip", ["uib0a1b2c"]);

    // Assert
    expect(lines).toEqual(["removed pip run uib0a1b2c", "the hub was not told of the removal of uib0a1b2c: the hub answered 503"]);
  });
});

describe("leftoverTokens and activeTokens", () => {
  const spec = specFor({
    seeds: {
      leftover: [
        { service: "pip", token: "uib0a1b2c" },
        { service: "pip", token: "uib" },
        { service: "pip", token: "uicabcdefgh1" },
        { service: "cath", token: "uicabcdefgh1" },
        { service: "cath", token: "UIC-NOT-ONE" }
      ],
      active: [
        { service: "pip", token: "uibffffff" },
        { service: "cath", token: "uicabcdefgh9" }
      ]
    }
  });

  it("should hand back only well-formed leftovers of the service asked about", () => {
    expect(leftoverTokens(spec, "pip")).toEqual(["uib0a1b2c"]);
    expect(leftoverTokens(spec, "cath")).toEqual(["uicabcdefgh1"]);
  });

  it("should hand back the tokens of runs still going on the service asked about", () => {
    expect([...activeTokens(spec, "pip")]).toEqual(["uibffffff"]);
    expect([...activeTokens(spec, "cath")]).toEqual(["uicabcdefgh9"]);
  });
});
