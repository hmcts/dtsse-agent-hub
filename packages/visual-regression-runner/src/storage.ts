import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { HubClient } from "./hub.ts";

/**
 * Moving a run's files to and from the hub's Blob Storage. The runner has no Azure identity: the hub signs an address
 * for each file under the run's own folder, and the runner puts and gets the bytes itself.
 */

/** Addresses asked for at once, and files moved at once. */
const SIGN_BATCH = 200;
const CONCURRENCY = 8;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".gz": "application/gzip",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
};

export function contentTypeOf(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Every file under `dir`, as paths relative to it with `/` between parts, in code-point order. */
export async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort(byCodePoint);
}

function byCodePoint(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

async function inTurn<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await work(item as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

/** Uploads everything under `dir` to `prefix` in the run's folder, and answers how many files went. */
export async function uploadDirectory(hub: HubClient, dir: string, prefix: string, send: typeof fetch = fetch): Promise<number> {
  const files = await filesUnder(dir);
  for (let start = 0; start < files.length; start += SIGN_BATCH) {
    const batch = files.slice(start, start + SIGN_BATCH);
    const urls = await hub.uploadUrls(batch.map((file) => `${prefix}/${file}`));
    await inTurn(batch, async (file) => {
      const url = urls[`${prefix}/${file}`];
      if (url === undefined) {
        throw new Error(`the hub signed no address for ${prefix}/${file}`);
      }
      const response = await send(url, {
        method: "PUT",
        headers: { "x-ms-blob-type": "BlockBlob", "content-type": contentTypeOf(file) },
        body: await readFile(path.join(dir, file))
      });
      if (!response.ok) {
        throw new Error(`uploading ${prefix}/${file} answered ${response.status}`);
      }
    });
  }
  return files.length;
}

/** Downloads the baseline's captured files into `dir`, keeping their paths, and answers how many came. */
export async function downloadBaseline(hub: HubClient, dir: string, send: typeof fetch = fetch): Promise<number> {
  let cursor: string | null = null;
  let count = 0;
  do {
    const page = await hub.baselineFiles(cursor);
    await inTurn(page.files, async (file) => {
      const target = path.resolve(dir, file.path);
      if (!target.startsWith(`${path.resolve(dir)}${path.sep}`)) {
        throw new Error(`the baseline holds a file outside its folder: ${file.path}`);
      }
      const response = await send(file.url);
      if (!response.ok) {
        throw new Error(`downloading the baseline's ${file.path} answered ${response.status}`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, new Uint8Array(await response.arrayBuffer()));
    });
    count += page.files.length;
    cursor = page.next;
  } while (cursor !== null);
  return count;
}
