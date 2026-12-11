import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchChromium } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureDownloads, seedResolver } from "./downloads.ts";
import type { DownloadSpec } from "./fixtures/fixtures.ts";
import { browserReach } from "./reach.ts";
import { type FakeSite, startFakeIdentityProvider, startFakeSite } from "./service.test-helper.ts";

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };
const SESSION = [{ name: "session", value: "ok" }];

describe("seedResolver", () => {
  it("should give a fixture's artefact id and a record's field from an app's seed", () => {
    // Arrange
    const resolve = seedResolver({ "sjp-press-list": { artefactId: "a1" } }, { "pending-application": { applicantId: "m1", imageId: "i1" } });

    // Act and assert
    expect(resolve("publication:sjp-press-list")).toBe("a1");
    expect(resolve("record:pending-application.imageId")).toBe("i1");
  });

  it("should give null for anything the seed does not have", () => {
    // Arrange
    const resolve = seedResolver({}, undefined);

    // Act and assert
    expect(resolve("publication:missing")).toBeNull();
    expect(resolve("record:pending-application.imageId")).toBeNull();
    expect(resolve("record:")).toBeNull();
    expect(resolve("other:thing")).toBeNull();
  });
});

describe("captureDownloads", () => {
  let browser: Browser;
  let idp: FakeSite;
  let site: FakeSite;

  beforeAll(async () => {
    browser = await launchChromium();
    idp = await startFakeIdentityProvider();
    site = await startFakeSite({
      idp: idp.url,
      files: {
        // The path as the request has it, encoded
        "/download/a%201": { type: "application/pdf", body: "%PDF" },
        "/data.csv": { type: "text/csv", body: "a,b" }
      },
      pages: { "/page": "<html></html>" }
    });
  });

  afterAll(async () => {
    await browser.close();
    await site.close();
    await idp.close();
  });

  const outDir = () => mkdtemp(path.join(tmpdir(), "downloads-"));
  const options = (out: string) => ({ browser, baseUrl: site.url, reach: browserReach(site.url, [], PRIVATE), out });

  it("should fetch each file as its user, filling in route and query values, and index it", async () => {
    // Arrange
    const out = await outDir();
    await writeFile(path.join(out, "stale.txt"), "old");
    const asked: string[] = [];
    const spec: DownloadSpec = {
      id: "list-pdf",
      kind: "pdf",
      pip: { path: "/download/[id]", params: { id: "publication:civil" }, query: { type: "pdf", lang: "record:user.locale" }, as: "verified-media" },
      cath: { path: "/unused" }
    };

    // Act
    const result = await captureDownloads({
      ...options(out),
      app: "pip",
      specs: [spec],
      resolve: seedResolver({ civil: { artefactId: "a 1" } }, { user: { locale: "cy" } }),
      session: (userId) => {
        asked.push(userId);
        return SESSION;
      },
      seededAt: "2026-10-01T00:00:00Z",
      runToken: "uib0a1b2c"
    });

    // Assert
    expect(site.requests).toContain("GET /download/a%201?type=pdf&lang=cy");
    expect(asked).toEqual(["verified-media"]);
    const entry = {
      id: "list-pdf",
      kind: "pdf",
      file: "list-pdf/pdf.pdf",
      blob: "/download/a%201",
      bytes: 4,
      seededAt: "2026-10-01T00:00:00Z",
      runToken: "uib0a1b2c"
    };
    expect(result).toEqual({ entries: [entry], notServed: [] });
    expect(await readFile(path.join(out, "list-pdf/pdf.pdf"), "utf-8")).toBe("%PDF");
    expect(await readFile(path.join(out, "index.jsonl"), "utf-8")).toBe(`${JSON.stringify(entry)}\n`);
    await expect(readFile(path.join(out, "stale.txt"))).rejects.toThrow();
  });

  it("should send no session for a file no user is named for, and record no seed time when none is given", async () => {
    // Arrange
    const out = await outDir();
    const asked: string[] = [];

    // Act
    const result = await captureDownloads({
      ...options(out),
      app: "cath",
      specs: [{ id: "data", kind: "csv", pip: { path: "/unused" }, cath: { path: "/data.csv" } }],
      resolve: () => null,
      session: (userId) => {
        asked.push(userId);
        return SESSION;
      }
    });

    // Assert
    expect(asked).toEqual([]);
    expect(result).toEqual({ entries: [], notServed: ["data: cath answered 403 text/html rather than the file"] });
  });

  it("should report each file it could not fetch, and still fetch the rest", async () => {
    // Arrange
    const out = await outDir();
    const side = (routePath: string, extra: Partial<DownloadSpec["cath"]> = {}) => ({ path: routePath, ...extra });
    const specs: DownloadSpec[] = [
      { id: "no-param", kind: "pdf", pip: side("/x"), cath: side("/x/[id]", { params: { id: "publication:missing" } }) },
      { id: "no-query", kind: "pdf", pip: side("/x"), cath: side("/x", { query: { id: "record:missing.id" } }) },
      { id: "no-session", kind: "pdf", pip: side("/x"), cath: side("/x", { as: "system-admin" }) },
      { id: "page", kind: "excel", pip: side("/x"), cath: side("/page", { as: "verified-media" }) },
      { id: "redirect", kind: "excel", pip: side("/x"), cath: side("/cft-login", { as: "verified-media" }) },
      { id: "image", kind: "binary", pip: side("/x"), cath: side("/download/[id]", { params: { id: "a 1" }, as: "verified-media" }) }
    ];

    // Act
    const result = await captureDownloads({
      ...options(out),
      app: "cath",
      specs,
      resolve: () => null,
      session: (userId) => (userId === "verified-media" ? SESSION : null)
    });

    // Assert
    expect(result.notServed).toEqual([
      "no-param: no value for publication:missing",
      "no-query: no value for record:missing.id",
      "no-session: system-admin could not be signed in",
      "page: cath answered 200 text/html rather than the file",
      "redirect: cath answered 302 with no content type rather than the file"
    ]);
    expect(result.entries.map((entry) => entry.file)).toEqual(["image/binary.bin"]);
  });

  it("should not fetch a file whose address the guard refuses", async () => {
    // Arrange
    const out = await outDir();
    const reach = browserReach(site.url, [], { env: {} });
    const before = site.requests.length;

    // Act
    const result = await captureDownloads({
      ...options(out),
      reach,
      app: "cath",
      specs: [{ id: "data", kind: "csv", pip: { path: "/x" }, cath: { path: "/data.csv", as: "verified-media" } }],
      resolve: () => null,
      session: () => SESSION
    });

    // Assert
    expect(result.entries).toEqual([]);
    expect(result.notServed).toHaveLength(1);
    expect(result.notServed[0]).toMatch(/^data: /);
    expect(site.requests.length).toBe(before);
  });
});
