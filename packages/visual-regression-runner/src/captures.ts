import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describeAction, runBrowserAction } from "@hmcts-cft/scenario-runner/src/actions.ts";
import { resolveWithin } from "@hmcts-cft/scenario-runner/src/origins.ts";
import type { BatchEntry, Journey, JourneySuite } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import { type Cookie, cookiesFor } from "./side.ts";
import { type RunSpec, type Side, type SpecJourney, withoutTrailingSlashes } from "./spec.ts";
import type { SideRuntime } from "./steps.ts";

/** A side's service with no trailing slash, as the engine joins paths onto it. */
function serviceRoot(runtime: SideRuntime): string {
  return withoutTrailingSlashes(runtime.baseUrl);
}

/** A page's path on `side`, its `{{name}}`s filled in, as an address on that side's service and nowhere else. */
export function pageUrl(runtime: SideRuntime, pagePath: string): string {
  return resolveWithin(runtime.baseUrl, runtime.scope.render(pagePath), runtime.allowed);
}

/**
 * What the engine captures of the spec's pages on `side`: each page once per viewport it asks for, in each of its
 * languages, as the sign-in it is viewed as.
 */
export function pageTargets(spec: RunSpec, side: Side, runtime: SideRuntime, signIns: ReadonlyMap<string, Cookie[]>): BatchEntry[] {
  return spec.pages.flatMap((page) =>
    (page.viewports ?? ["desktop"]).map((viewport) => ({
      id: page.id,
      url: pageUrl(runtime, page[side]),
      locales: page.locales ?? ["en"],
      viewport,
      cookies: cookiesFor(signIns, page.view_as).map(({ name, value }) => ({ name, value })),
      source: { page: page.id, viewAs: page.view_as ?? null, setupVersion: spec.setup_version }
    }))
  );
}

function journeyOf(entry: SpecJourney, side: Side, runtime: SideRuntime): Journey {
  return {
    id: entry.id,
    description: entry.description,
    viewAs: entry.view_as,
    run: async (context) => {
      for (const action of entry[side]) {
        if ("checkpoint" in action) {
          await context.checkpoint(action.checkpoint, action.note);
        } else if ("goto" in action) {
          const address = new URL(pageUrl(runtime, action.goto));
          await context.goto(`${address.pathname}${address.search}`);
        } else {
          await context.act(describeAction(action), () =>
            runBrowserAction(action, context.page, runtime.scope, runtime.baseUrl, runtime.allowed, runtime.timeoutMs)
          );
        }
      }
    }
  };
}

/** The spec's journeys on `side` as the engine runs them, each signed in by setting its sign-in's cookies. */
export function journeySuite(spec: RunSpec, side: Side, runtime: SideRuntime, signIns: ReadonlyMap<string, Cookie[]>): JourneySuite {
  return {
    app: side,
    baseUrl: serviceRoot(runtime),
    signIn: async (page, viewAs) => {
      await page.context().addCookies(cookiesFor(signIns, viewAs));
    },
    journeys: spec.journeys.map((entry) => journeyOf(entry, side, runtime))
  };
}

const EXTENSIONS = { pdf: "pdf", excel: "xlsx" } as const;

/**
 * Downloads the spec's files from `side` into `outDir`, each as the sign-in of the page that offers it, and writes the
 * `index.jsonl` the engine's file comparison reads. A file the service does not give is left out of the index, so the
 * comparison reports it missing rather than the run failing.
 */
export async function downloadFiles(
  browser: Browser,
  spec: RunSpec,
  side: Side,
  runtime: SideRuntime,
  signIns: ReadonlyMap<string, Cookie[]>,
  outDir: string
): Promise<{ downloaded: number; missing: string[] }> {
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "index.jsonl"), "");
  const viewAsOf = new Map(spec.pages.map((page) => [page.id, page.view_as]));
  const missing: string[] = [];
  let downloaded = 0;
  for (const file of spec.files) {
    const context = await browser.newContext();
    try {
      await context.addCookies(cookiesFor(signIns, file.page === undefined ? undefined : viewAsOf.get(file.page)));
      const url = pageUrl(runtime, file[side]);
      await runtime.guard(url);
      const response = await context.request.get(url, { timeout: runtime.timeoutMs, failOnStatusCode: false });
      if (!response.ok()) {
        missing.push(`${file.id} (${response.status()})`);
        continue;
      }
      const bytes = await response.body();
      const name = `${file.id}.${EXTENSIONS[file.kind]}`;
      await writeFile(path.join(outDir, name), bytes);
      await appendFile(path.join(outDir, "index.jsonl"), `${JSON.stringify({ id: file.id, kind: file.kind, file: name, blob: url, bytes: bytes.length })}\n`);
      downloaded += 1;
    } finally {
      await context.close();
    }
  }
  return { downloaded, missing };
}
