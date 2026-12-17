import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileEntry, FileKind } from "@hmcts-cft/ui-baseline/src/index.ts";
import type { Browser } from "playwright";
import type { Cookie, DownloadSide, DownloadSpec } from "./fixtures/fixtures.ts";
import type { BrowserReach } from "./reach.ts";

/**
 * Fetches the files pip and CaTH answer with rather than a page (routes/downloads.json), each as the user it is for,
 * into <out>/<id>/ with an index.jsonl compareFileRuns reads. Each is fetched with that user's session cookies, so it
 * is the file a signed-in user gets. One that comes back as a page instead (a sign-in or error page) is reported as
 * not served, not stored as the file. The request is held to the side's own service: its address must pass the
 * guard, and a redirect is not followed, so it cannot lead anywhere else.
 */

const EXTENSIONS: Record<FileKind, string> = { pdf: "pdf", "pdf-welsh": "pdf", excel: "xlsx", csv: "csv", binary: "bin" };

export async function captureDownloads(options: CaptureDownloadsOptions): Promise<{ entries: FileEntry[]; notServed: string[] }> {
  await rm(options.out, { recursive: true, force: true });
  await mkdir(options.out, { recursive: true });
  const entries: FileEntry[] = [];
  const notServed: string[] = [];
  for (const spec of options.specs) {
    const side = spec[options.app];
    const url = urlFor(options.baseUrl, side, options.resolve);
    if ("missing" in url) {
      notServed.push(`${spec.id}: no value for ${url.missing}`);
      continue;
    }
    const cookies = side.as ? options.session(side.as) : [];
    if (!cookies) {
      notServed.push(`${spec.id}: ${side.as} could not be signed in`);
      continue;
    }
    const context = await options.browser.newContext({ ignoreHTTPSErrors: false });
    // One file that cannot be fetched is reported, and the rest are still fetched
    try {
      await options.reach.guard(url.href);
      if (cookies.length) {
        await context.addCookies(cookies.map((cookie) => ({ ...cookie, url: options.baseUrl })));
      }
      const response = await context.request.get(url.href, { maxRedirects: 0, timeout: options.timeoutMs ?? 60_000 });
      const type = response.headers()["content-type"] ?? "";
      if (!response.ok() || type.startsWith("text/html")) {
        notServed.push(`${spec.id}: ${options.app} answered ${response.status()} ${type.split(";")[0] || "with no content type"} rather than the file`);
        continue;
      }
      const data = await response.body();
      const file = `${spec.id}/${spec.kind}.${EXTENSIONS[spec.kind]}`;
      await mkdir(path.join(options.out, spec.id), { recursive: true });
      await writeFile(path.join(options.out, file), data);
      entries.push({
        id: spec.id,
        kind: spec.kind,
        file,
        blob: new URL(url.href).pathname,
        bytes: data.length,
        seededAt: options.seededAt ?? null,
        ...(options.runToken ? { runToken: options.runToken } : {})
      });
    } catch (error) {
      notServed.push(`${spec.id}: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      await context.close();
    }
  }
  await writeFile(path.join(options.out, "index.jsonl"), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  return { entries, notServed };
}

/** A route's address with each [param] and query value filled in, or the value that could not be. */
function urlFor(baseUrl: string, side: DownloadSide, resolve: (value: string) => string | null): { href: string } | { missing: string } {
  const value = (raw: string) => (raw.includes(":") ? resolve(raw) : raw);
  let routePath = side.path;
  for (const [name, raw] of Object.entries(side.params ?? {})) {
    const resolved = value(raw);
    if (resolved === null) {
      return { missing: raw };
    }
    routePath = routePath.replace(`[${name}]`, encodeURIComponent(resolved));
  }
  const query = new URLSearchParams();
  for (const [name, raw] of Object.entries(side.query ?? {})) {
    const resolved = value(raw);
    if (resolved === null) {
      return { missing: raw };
    }
    query.set(name, resolved);
  }
  return { href: `${baseUrl}${routePath}${query.size ? `?${query}` : ""}` };
}

/** "publication:<fixture>" and "record:<record>.<field>" from an app's seed results. */
export function seedResolver(publications: Record<string, { artefactId: string }>, records: Record<string, Record<string, string>> | undefined) {
  return (raw: string): string | null => {
    const [source, reference] = [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1)];
    if (source === "publication") {
      return publications[reference]?.artefactId ?? null;
    }
    if (source === "record") {
      const [record = "", field = ""] = reference.split(".");
      return records?.[record]?.[field] ?? null;
    }
    return null;
  };
}

export interface CaptureDownloadsOptions {
  browser: Browser;
  app: "pip" | "cath";
  baseUrl: string;
  reach: BrowserReach;
  specs: DownloadSpec[];
  resolve: (value: string) => string | null;
  /** The session cookies of a fixture user, or null when the user could not be signed in. */
  session: (userId: string) => Cookie[] | null;
  out: string;
  seededAt?: string | null;
  runToken?: string | null;
  timeoutMs?: number;
}
