import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import playwrightPackage from "playwright/package.json" with { type: "json" };
import { acceptsUnverifiedCertificate } from "./browser.ts";
import { capturePage, expandAll } from "./capture-page.ts";
import { gotoSettled, settle, trackRequests } from "./settle.ts";

const PLAYWRIGHT_VERSION = playwrightPackage.version;
const DEFAULT_TIMEZONE = "Europe/London";
// Desktop as the baseline was first recorded; mobile at the narrowest width GOV.UK pages are tested at
const VIEWPORTS = { desktop: { width: 1280, height: 800 }, mobile: { width: 375, height: 812 } } as const;
// A server error is usually passing (a pod restarting, a gateway timing out), so it fails the
// capture, which is then retried, rather than being captured as the page
const SERVER_ERROR = 500;

// Captures one target into <outDir>/<id>/<locale>/<state>/ for each state the page has:
// "default" as users first see it, and "expanded" when there is collapsed content to open. A mobile
// target is captured as one state, "mobile", as the page first appears on a phone.
export async function captureTarget(browser: Browser, target: CaptureTarget, settings: CaptureSettings): Promise<CaptureResult[]> {
  const locale = target.locale ?? "en";
  const mobile = target.viewport === "mobile";
  const context = await browser.newContext(contextOptions(settings, mobile ? VIEWPORTS.mobile : VIEWPORTS.desktop, target.url));
  trackRequests(context);
  const page = await context.newPage();
  try {
    if (target.cookies?.length) {
      await context.addCookies(target.cookies.map((cookie) => ({ ...cookie, url: target.url })));
    }
    for (const setupUrl of target.setup ?? []) {
      await gotoSettled(page, setupUrl);
    }

    const response = await gotoSettled(page, withLocale(target.url, locale));
    await page.evaluate(() => document.fonts.ready);
    const status = response?.status() ?? null;

    const results = [await captureState(page, target, settings, locale, mobile ? "mobile" : "default", status)];
    if (!mobile && (await expandAll(page))) {
      await settle(page);
      results.push(await captureState(page, target, settings, locale, "expanded", status));
    }
    return results;
  } finally {
    await context.close();
  }
}

async function captureState(
  page: Page,
  target: CaptureTarget,
  settings: CaptureSettings,
  locale: string,
  state: string,
  status: number | null
): Promise<CaptureResult> {
  const outDir = path.join(settings.outDir, target.id, locale, state);
  const capturedAt = new Date().toISOString();
  try {
    if (status !== null && status >= SERVER_ERROR) {
      throw new Error(`the page answered ${status}`);
    }
    const meta = await capturePage(page, outDir, { region: settings.region, status });
    const provenance = {
      id: target.id,
      locale,
      state,
      status,
      url: meta.url,
      capturedAt,
      timezone: settings.timezone ?? DEFAULT_TIMEZONE,
      viewport: page.viewportSize(),
      playwright: PLAYWRIGHT_VERSION,
      source: target.source ?? null
    };
    await writeFile(path.join(outDir, "provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`);
    await appendFile(path.join(settings.outDir, "index.jsonl"), `${JSON.stringify(provenance)}\n`);
    return { ok: true, id: target.id, locale, state, outDir, status };
  } catch (error) {
    await mkdir(outDir, { recursive: true });
    await writeFile(path.join(outDir, "error.html"), await page.content());
    return { ok: false, id: target.id, locale, state, outDir, status, error: (error as Error).message };
  }
}

function contextOptions(settings: CaptureSettings, viewport: { width: number; height: number }, url: string): BrowserContextOptions {
  return {
    viewport,
    deviceScaleFactor: 1,
    locale: "en-GB",
    timezoneId: settings.timezone ?? DEFAULT_TIMEZONE,
    reducedMotion: "reduce",
    ignoreHTTPSErrors: acceptsUnverifiedCertificate(url)
  };
}

function withLocale(url: string, locale: string): string {
  if (locale === "en") {
    return url;
  }
  const parsed = new URL(url);
  parsed.searchParams.set("lng", locale);
  return parsed.toString();
}

export interface CaptureTarget {
  id: string;
  url: string;
  locale?: string;
  // Visited first in the same browser context, e.g. a sign-in URL
  setup?: string[];
  cookies?: { name: string; value: string }[];
  // desktop (the default) or mobile
  viewport?: "desktop" | "mobile";
  // Free-form record of how this page's data was produced (fixture, artefact, app commit, role)
  source?: Record<string, unknown>;
}

export interface CaptureSettings {
  outDir: string;
  region?: string;
  timezone?: string;
}

export interface CaptureResult {
  ok: boolean;
  id: string;
  locale: string;
  state: string;
  outDir: string;
  status: number | null;
  error?: string;
}
