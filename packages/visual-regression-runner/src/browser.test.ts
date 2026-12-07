import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { launchChromium } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { downloadFiles, journeySuite, pageTargets, pageUrl } from "./captures.ts";
import { type FakeIdentityProvider, type FakeService, specFor, startFakeIdentityProvider, startFakeService } from "./service.test-helper.ts";
import { cookiesFor, sideRuntime, signInAll } from "./side.ts";
import type { RunSpec } from "./spec.ts";
import { playSteps, StepFailed } from "./steps.ts";

/**
 * The runner's own parts against a real Chromium and a service on this machine: playing steps, signing in, and turning
 * the spec into what the engine captures. The service is on a private address, which the tests allow.
 */

const PRIVATE = { env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" } };

let browser: Browser;
let service: FakeService;
let idp: FakeIdentityProvider;

beforeAll(async () => {
  browser = await launchChromium();
  service = await startFakeService();
  idp = await startFakeIdentityProvider();
});

afterAll(async () => {
  await browser.close();
  await service.close();
  await idp.close();
});

beforeEach(() => {
  service.requests.length = 0;
  service.seeded.clear();
  idp.requests.length = 0;
});

/** A sign-in that leaves for the identity provider and comes back signed in, as a CaTH sign-in goes through AAT IDAM. */
function throughIdp(): RunSpec["sign_ins"] {
  const actions = [
    { goto: `/cft-login?idp=${encodeURIComponent(idp.url)}` },
    { fill: "#password", value: "{{secret:password}}" },
    { click: "#continue" },
    { expect: "h1", text: "Your account" }
  ];
  return [{ name: "verified", reference: actions, target: actions }];
}

describe("playSteps", () => {
  it("should play HTTP steps in order, each able to use what an earlier one captured", async () => {
    // Arrange
    const spec = specFor(service.url);
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    const context = await browser.newContext();

    // Act
    await playSteps(context, spec.set_up.reference, runtime);
    const seeded = [...service.seeded];
    await playSteps(context, spec.clean_up.reference, runtime);
    await context.close();

    // Assert
    expect(seeded).toEqual(["pub-1"]);
    expect(runtime.scope.render("{{publication}}")).toBe("pub-1");
    expect(service.seeded.size).toBe(0);
  });

  it("should stop at a failing step, naming it and repeating no secret", async () => {
    // Arrange
    const spec = specFor(service.url, { secrets: { password: "hunter2" } });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    const context = await browser.newContext();
    const failing = [{ label: "Fill a field that is not there", browser: [{ goto: "/" }, { fill: "#nowhere-hunter2", value: "{{secret:password}}" }] }];

    // Act
    const work = playSteps(context, failing, runtime);

    // Assert
    const error = await work.catch((caught: unknown) => caught);
    await context.close();
    expect(error).toBeInstanceOf(StepFailed);
    expect((error as StepFailed).label).toBe("Fill a field that is not there");
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("should refuse a step that leaves its side's service", async () => {
    // Arrange
    const runtime = sideRuntime(specFor(service.url), "reference", PRIVATE, 2_000);
    const context = await browser.newContext();

    // Act
    const work = playSteps(context, [{ label: "Elsewhere", http: { method: "GET", url: "https://elsewhere.test/" } }], runtime);

    // Assert
    await expect(work).rejects.toThrow(/^Elsewhere: /);
    await context.close();
    expect(service.requests).toEqual([]);
  });

  it("should not let a browser step follow a redirect to another service, even a sign-in service", async () => {
    // Arrange
    const step = { label: "Sign in by the back door", browser: [{ goto: `/cft-login?idp=${encodeURIComponent(idp.url)}` }] };
    const spec = specFor(service.url, { sign_in_origins: [idp.url], set_up: { reference: [step], target: [] } });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    const context = await browser.newContext();

    // Act
    const work = playSteps(context, spec.set_up.reference, runtime);

    // Assert
    await expect(work).rejects.toThrow(StepFailed);
    await context.close();
    expect(idp.requests).toEqual([]);
  });

  it("should refuse a service on a private address unless private addresses are allowed", async () => {
    // Arrange
    const runtime = sideRuntime(specFor(service.url), "reference", { env: {} }, 2_000);
    const context = await browser.newContext();

    // Act
    const work = playSteps(context, specFor(service.url).set_up.reference, runtime);

    // Assert
    await expect(work).rejects.toThrow(/^Seed a publication: /);
    await context.close();
    expect(service.requests).toEqual([]);
  });
});

describe("signInAll and cookiesFor", () => {
  it("should sign in as each sign-in and keep the cookies it left the browser with", async () => {
    // Arrange
    const spec = specFor(service.url);
    const runtime = sideRuntime(spec, "target", PRIVATE, 2_000);

    // Act
    const signIns = await signInAll(browser, spec, "target", runtime);

    // Assert
    expect(cookiesFor(signIns, "verified").map((cookie) => `${cookie.name}=${cookie.value}`)).toEqual(["session=ok"]);
    expect(cookiesFor(signIns, undefined)).toEqual([]);
    expect(() => cookiesFor(signIns, "admin")).toThrow(/there is no sign-in called admin/);
  });

  it("should sign in through a sign-in service the spec names, on its way back to the side's service", async () => {
    // Arrange
    const spec = specFor(service.url, { sign_in_origins: [idp.url], sign_ins: throughIdp() });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 5_000);

    // Act
    const signIns = await signInAll(browser, spec, "reference", runtime);

    // Assert
    expect(cookiesFor(signIns, "verified").map((cookie) => `${cookie.name}=${cookie.value}`)).toEqual(["session=ok"]);
    expect(idp.requests).toEqual(["GET /login", "POST /login"]);
  });

  it("should not let a sign-in follow a redirect to a service the spec does not name", async () => {
    // Arrange
    const spec = specFor(service.url, { sign_ins: throughIdp() });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);

    // Act
    const work = signInAll(browser, spec, "reference", runtime);

    // Assert
    await expect(work).rejects.toThrow(/^signing in as verified on the reference service failed: /);
    expect(idp.requests).toEqual([]);
  });

  it("should fail when a sign-in cannot be played", async () => {
    // Arrange
    const spec = specFor(service.url, { sign_ins: [{ name: "broken", reference: [{ goto: "/sign-in" }, { click: "#missing" }], target: [] }] });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);

    // Act
    const work = signInAll(browser, spec, "reference", runtime);

    // Assert
    await expect(work).rejects.toThrow(/^signing in as broken on the reference service failed: /);
  });
});

describe("sideRuntime", () => {
  it("should refuse a service whose address is not http or https", () => {
    expect(() => sideRuntime(specFor("ftp://files.test"), "reference")).toThrow(/is not an http or https URL/);
  });
});

describe("pageTargets", () => {
  it("should capture each page per viewport in its languages, as its sign-in, at its path on the side's service", async () => {
    // Arrange
    const spec = specFor(service.url);
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    runtime.scope.set("publication", "pub-9");
    const signIns = new Map([
      ["verified", [{ name: "session", value: "ok", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" as const }]]
    ]);

    // Act
    const targets = pageTargets(spec, "reference", runtime, signIns);

    // Assert
    expect(targets).toEqual([
      expect.objectContaining({ id: "home", url: `${service.url}/`, locales: ["en"], viewport: "desktop", cookies: [] }),
      expect.objectContaining({ id: "list", url: `${service.url}/list/pub-9`, viewport: "desktop", cookies: [{ name: "session", value: "ok" }] }),
      expect.objectContaining({ id: "list", url: `${service.url}/list/pub-9`, viewport: "mobile" })
    ]);
  });

  it("should refuse a page whose path leads to another service", () => {
    // Arrange
    const runtime = sideRuntime(specFor(service.url), "reference", PRIVATE, 2_000);

    // Act
    const work = () => pageUrl(runtime, "//elsewhere.test/page");

    // Assert
    expect(work).toThrow();
  });
});

describe("journeySuite", () => {
  it("should play a journey's actions and checkpoints signed in as its sign-in", async () => {
    // Arrange
    const spec = specFor(service.url);
    const runtime = sideRuntime(spec, "target", PRIVATE, 2_000);
    const signIns = await signInAll(browser, spec, "target", runtime);
    const suite = journeySuite(spec, "target", runtime, signIns);
    const context = await browser.newContext();
    const page = await context.newPage();
    const checkpoints: string[] = [];
    const acts: string[] = [];
    const journey = suite.journeys[0];

    // Act
    await suite.signIn?.(page, "verified", "en");
    await journey?.run({
      page,
      locale: "en",
      data: {},
      goto: async (pagePath) => {
        await page.goto(`${suite.baseUrl}${pagePath}`);
      },
      act: async (description, action) => {
        acts.push(description);
        await action();
        await page.waitForLoadState();
      },
      checkpoint: async (name) => {
        checkpoints.push(`${name}: ${await page.title()}`);
      }
    });
    await context.close();

    // Assert
    expect(suite).toMatchObject({ app: "target", baseUrl: service.url });
    expect(checkpoints).toEqual(["home: Home", "account: Your account"]);
    expect(acts).toHaveLength(1);
  });
});

describe("downloadFiles", () => {
  it("should download each file as the sign-in of the page that offers it, and index it for the comparison", async () => {
    // Arrange
    const spec = specFor(service.url);
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    const signIns = await signInAll(browser, spec, "reference", runtime);
    const outDir = await mkdtemp(path.join(tmpdir(), "vr-files-"));

    // Act
    const result = await downloadFiles(browser, spec, "reference", runtime, signIns, outDir);

    // Assert
    expect(result).toEqual({ downloaded: 1, missing: [] });
    const [entry] = (await readFile(path.join(outDir, "index.jsonl"), "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(entry).toMatchObject({ id: "list-pdf", kind: "pdf", file: "list-pdf.pdf" });
    expect((await readFile(path.join(outDir, "list-pdf.pdf"), "latin1")).startsWith("%PDF")).toBe(true);
  });

  it("should leave a file the service does not give out of the index, saying why", async () => {
    // Arrange
    const spec = specFor(service.url, { files: [{ id: "excel", kind: "excel", reference: "/files/list.xlsx", target: "/files/list.xlsx" }] });
    const runtime = sideRuntime(spec, "reference", PRIVATE, 2_000);
    const outDir = await mkdtemp(path.join(tmpdir(), "vr-files-"));

    // Act
    const result = await downloadFiles(browser, spec, "reference", runtime, new Map(), outDir);

    // Assert
    expect(result).toEqual({ downloaded: 0, missing: ["excel (404)"] });
    expect(await readFile(path.join(outDir, "index.jsonl"), "utf-8")).toBe("");
  });
});
