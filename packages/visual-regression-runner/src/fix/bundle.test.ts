import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CompareSummary, PairResult } from "@hmcts-cft/ui-baseline/src/index.ts";
import { describe, expect, it } from "vitest";
import type { PublicationFixture } from "../fixtures/fixtures.ts";
import { writeFixBundles } from "./bundle.ts";

const execFileAsync = promisify(execFile);

const FIXTURES = {
  manifest: {
    publications: [
      { id: "civil-daily", listType: "CIVIL_DAILY_CAUSE_LIST", cathListType: null, paths: { pip: "/civil", cath: "/civil-daily" } },
      { id: "crown-daily", listType: "CROWN_DAILY_LIST", cathListType: null, paths: { pip: "/crown", cath: "/crown-daily" } }
    ] as PublicationFixture[]
  },
  routeMap: []
} as unknown as Parameters<typeof writeFixBundles>[0]["fixtures"];

describe("writeFixBundles", () => {
  it("should write a bundle per target with its findings, its pairs and both sides' captures, and a list of the targets", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "vr-fix-"));
    const reference = path.join(dir, "reference");
    const target = path.join(dir, "target");
    await capture(reference, "lists/civil-daily/en/default", "pip civil");
    await capture(target, "lists/civil-daily/en/expanded", "cath civil");
    await capture(reference, "lists/crown-daily/en/default", "pip crown");
    await capture(target, "lists/crown-daily/en/default", "cath crown");
    const lists = summary([
      { ...pair("civil-daily", [{ category: "text", change: "extra", detail: "Civil" }]), targetState: "expanded" },
      pair("crown-daily", [{ category: "text", change: "extra", detail: "Crown" }])
    ]);
    const out = path.join(dir, "fix");

    // Act
    const targets = await writeFixBundles({ runId: "r1", verificationId: "v1", compared: { lists, pages: null }, fixtures: FIXTURES, reference, target, out });

    // Assert
    expect(targets.map((t) => t.slug)).toEqual(["civil-daily-cause-list", "crown-daily-list"]);
    expect(new Set(await readdir(out))).toEqual(new Set(["civil-daily-cause-list.tar.gz", "crown-daily-list.tar.gz", "targets.json"]));
    const listed = JSON.parse(await readFile(path.join(out, "targets.json"), "utf-8")) as { targets: { id: string }[] };
    expect(listed.targets.map((t) => t.id)).toEqual(["CIVIL_DAILY_CAUSE_LIST", "CROWN_DAILY_LIST"]);

    const unpacked = path.join(dir, "unpacked");
    await mkdir(unpacked);
    const archive = path.join(out, "civil-daily-cause-list.tar.gz");
    const { stdout } = await execFileAsync("tar", ["-tzf", archive]);
    expect(
      stdout
        .split("\n")
        .filter(Boolean)
        .every((member) => /^(findings\.json|results\.json|pages(\/.*)?)$/.test(member))
    ).toBe(true);
    await execFileAsync("tar", ["-xzf", archive, "-C", unpacked]);
    const findings = JSON.parse(await readFile(path.join(unpacked, "findings.json"), "utf-8"));
    expect(findings).toMatchObject({ runId: "r1", verificationId: "v1", targets: [{ id: "CIVIL_DAILY_CAUSE_LIST" }] });
    expect(findings.targets).toHaveLength(1);
    expect(JSON.parse(await readFile(path.join(unpacked, "results.json"), "utf-8"))).toEqual([
      { area: "lists", id: "civil-daily", locale: "en", state: "default", targetState: "expanded", verdict: "differs" }
    ]);
    const page = path.join(unpacked, "pages/lists/civil-daily/en/default");
    expect(await readFile(path.join(page, "pip/page.html"), "utf-8")).toBe("pip civil");
    expect(await readFile(path.join(page, "cath/page.html"), "utf-8")).toBe("cath civil");
    expect(existsSync(path.join(unpacked, "pages/lists/crown-daily"))).toBe(false);
  });

  it("should write nothing, and clear what an earlier attempt left, when the check found nothing to fix", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "vr-fix-"));
    const out = path.join(dir, "fix");
    await mkdir(out);
    await writeFile(path.join(out, "stale.tar.gz"), "");

    // Act
    const targets = await writeFixBundles({
      runId: "r1",
      verificationId: "v1",
      compared: { lists: summary([{ ...pair("civil-daily", []), verdict: "match" }]), pages: null },
      fixtures: FIXTURES,
      reference: path.join(dir, "reference"),
      target: path.join(dir, "target"),
      out
    });

    // Assert
    expect(targets).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });
});

async function capture(root: string, relative: string, html: string): Promise<void> {
  const dir = path.join(root, relative);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "page.html"), html);
}

function pair(id: string, findings: PairResult["findings"]): PairResult {
  return { id, locale: "en", state: "default", verdict: "differs", findings };
}

function summary(results: PairResult[]): CompareSummary {
  return {
    source: "pip",
    target: "cath",
    comparedAt: "2026-12-18T00:00:00.000Z",
    patterns: [],
    totals: { pairs: results.length, match: 0, differs: results.length, notCaptured: 0 },
    results
  };
}
