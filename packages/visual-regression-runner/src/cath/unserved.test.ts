import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dropUnservedCaptures } from "./unserved.ts";

const CATH = "https://cath.test";

/** A capture folder as the engine writes it: an index, and a folder per page, language and state. */
async function captured(entries: { id: string; locale: string; state: string; status: number | null; url: string }[]): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "unserved-"));
  for (const entry of entries) {
    await mkdir(path.join(dir, entry.id, entry.locale, entry.state), { recursive: true });
  }
  await writeFile(path.join(dir, "index.jsonl"), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  return dir;
}

async function index(dir: string): Promise<string[]> {
  return (await readFile(path.join(dir, "index.jsonl"), "utf-8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const entry = JSON.parse(line) as { id: string; locale: string; state: string };
      return `${entry.id} ${entry.locale} ${entry.state}`;
    });
}

describe("dropUnservedCaptures", () => {
  it("should leave captures CaTH redirected or answered with an error out of the index and the folder", async () => {
    // Arrange
    const dir = await captured([
      { id: "list", locale: "en", state: "default", status: 200, url: `${CATH}/list` },
      { id: "list", locale: "cy", state: "default", status: 500, url: `${CATH}/list` },
      { id: "account", locale: "en", state: "default", status: 200, url: `${CATH}/sign-in` }
    ]);
    const targets = [
      { id: "list", url: `${CATH}/list?artefactId=1`, locales: ["en", "cy"] },
      { id: "account", url: `${CATH}/account-home` }
    ];

    // Act
    const dropped = await dropUnservedCaptures(dir, targets);

    // Assert
    expect(dropped).toEqual(["list cy: CaTH answered 500", "account en: CaTH redirected to /sign-in"]);
    expect(await index(dir)).toEqual(["list en default"]);
    expect(existsSync(path.join(dir, "list/cy/default"))).toBe(false);
    expect(existsSync(path.join(dir, "list/en/default"))).toBe(true);
  });

  it("should leave out only the state CaTH did not serve, keeping the page's others", async () => {
    // Arrange
    const dir = await captured([
      { id: "list", locale: "en", state: "default", status: 200, url: `${CATH}/list` },
      { id: "list", locale: "en", state: "mobile", status: 502, url: `${CATH}/list` }
    ]);

    // Act
    const dropped = await dropUnservedCaptures(dir, [{ id: "list", url: `${CATH}/list`, locales: ["en"] }]);

    // Assert
    expect(dropped).toEqual(["list en (mobile): CaTH answered 502"]);
    expect(await index(dir)).toEqual(["list en default"]);
  });

  it("should keep a page asked for as an error when it answers with that error", async () => {
    // Arrange
    const dir = await captured([{ id: "page--not-found-address", locale: "en", state: "default", status: 404, url: `${CATH}/missing` }]);

    // Act
    const dropped = await dropUnservedCaptures(dir, [{ id: "page--not-found-address", url: `${CATH}/missing`, source: { expectedStatus: 404 } }]);

    // Assert
    expect(dropped).toEqual([]);
    expect(await index(dir)).toEqual(["page--not-found-address en default"]);
  });

  it("should do nothing when nothing was captured", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "unserved-"));

    // Act
    const dropped = await dropUnservedCaptures(dir, [{ id: "list", url: `${CATH}/list` }]);

    // Assert
    expect(dropped).toEqual([]);
  });
});
