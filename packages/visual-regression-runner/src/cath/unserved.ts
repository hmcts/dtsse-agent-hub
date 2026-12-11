import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * A capture of an error page, or of the page CaTH redirected to (sign-in, say, because a pip id in the URL means
 * nothing to CaTH), is not the page that was asked for. Leaving it out of the index makes the comparison report it as
 * not captured, rather than as a difference from pip. Each state (as first seen, expanded, on mobile) is its own load
 * of the page, so only that state is left out. Answers what was left out, with why.
 */
export async function dropUnservedCaptures(
  dir: string,
  targets: { id: string; url: string; locales?: string[]; source?: Record<string, unknown> }[]
): Promise<string[]> {
  const indexFile = path.join(dir, "index.jsonl");
  if (!existsSync(indexFile)) {
    return [];
  }
  const requested = new Map(targets.flatMap((t) => (t.locales ?? ["en"]).map((locale): [string, string] => [`${t.id} ${locale}`, new URL(t.url).pathname])));
  // A page asked for as an error (the not-found page) is served when it answers with that error
  const expected = new Map(targets.map((t) => [t.id, t.source?.expectedStatus]));
  const unserved = new Map<string, string>();
  const entries = (await readFile(indexFile, "utf-8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CaptureEntry);
  const stateKey = (entry: CaptureEntry) => `${entry.id} ${entry.locale} ${entry.state}`;
  for (const entry of entries) {
    const page = `${entry.id} ${entry.locale}`;
    const label = `${page}${entry.state === "default" ? "" : ` (${entry.state})`}`;
    const servedPath = new URL(entry.url).pathname;
    if (entry.status !== null && entry.status >= 400 && expected.get(entry.id) !== entry.status) {
      unserved.set(stateKey(entry), `${label}: CaTH answered ${entry.status}`);
    } else if (requested.has(page) && servedPath !== requested.get(page)) {
      unserved.set(stateKey(entry), `${label}: CaTH redirected to ${servedPath}`);
    }
  }
  if (!unserved.size) {
    return [];
  }
  const kept = entries.filter((entry) => !unserved.has(stateKey(entry)));
  await writeFile(indexFile, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  for (const entry of entries.filter((candidate) => unserved.has(stateKey(candidate)))) {
    await rm(path.join(dir, entry.id, entry.locale, entry.state), { recursive: true, force: true });
  }
  return [...unserved.values()];
}

interface CaptureEntry {
  id: string;
  locale: string;
  state: string;
  status: number | null;
  url: string;
}
