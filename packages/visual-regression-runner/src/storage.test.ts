import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { HubClient, SignedFile } from "./hub.ts";
import { contentTypeOf, downloadBaseline, filesUnder, uploadDirectory } from "./storage.ts";

async function folderWith(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "vr-storage-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}

function hubSigning(overrides: Partial<HubClient> = {}): HubClient & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    spec: async () => {
      throw new Error("not asked for");
    },
    progress: async () => ({ cancelRequested: false }),
    end: async () => undefined,
    uploadUrls: async (paths) => {
      asked.push([...paths]);
      return Object.fromEntries(paths.map((name) => [name, `https://blob.test/${name}`]));
    },
    baselineFiles: async () => ({ files: [], next: null }),
    seeds: async () => undefined,
    ...overrides
  };
}

describe("contentTypeOf", () => {
  it("should name the type of a file the report or a capture holds, whatever the case of its extension", () => {
    expect(contentTypeOf("report/index.HTML")).toBe("text/html; charset=utf-8");
    expect(contentTypeOf("pages/home.png")).toBe("image/png");
    expect(contentTypeOf("files/list.xlsx")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  });

  it("should treat a file it does not know as bytes", () => {
    expect(contentTypeOf("trace.zip")).toBe("application/octet-stream");
    expect(contentTypeOf("README")).toBe("application/octet-stream");
  });
});

describe("filesUnder", () => {
  it("should list every file under the folder, nested ones too, in code-point order", async () => {
    // Arrange
    const dir = await folderWith({ "b.txt": "", "a/z.txt": "", "B.txt": "", "a/b/c.txt": "" });

    // Act
    const files = await filesUnder(dir);

    // Assert
    expect(files).toEqual(["B.txt", "a/b/c.txt", "a/z.txt", "b.txt"]);
  });
});

describe("uploadDirectory", () => {
  it("should put each file as a block blob of its type at the address the hub signed for it", async () => {
    // Arrange
    const dir = await folderWith({ "index.html": "<p>report</p>", "assets/report.css": "p{}" });
    const hub = hubSigning();
    const put: { url: string; headers: unknown; body: string }[] = [];
    const send: typeof fetch = async (url, init) => {
      put.push({ url: String(url), headers: init?.headers, body: Buffer.from(init?.body as Buffer).toString("utf-8") });
      return new Response(null, { status: 201 });
    };

    // Act
    const count = await uploadDirectory(hub, dir, "report", send);

    // Assert
    expect(count).toBe(2);
    expect(hub.asked).toEqual([["report/assets/report.css", "report/index.html"]]);
    expect(put).toContainEqual({
      url: "https://blob.test/report/index.html",
      headers: { "x-ms-blob-type": "BlockBlob", "content-type": "text/html; charset=utf-8" },
      body: "<p>report</p>"
    });
  });

  it("should ask the hub for addresses two hundred files at a time", async () => {
    // Arrange
    const dir = await folderWith(Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`${String(index).padStart(3, "0")}.png`, ""])));
    const hub = hubSigning();

    // Act
    await uploadDirectory(hub, dir, "capture", async () => new Response(null, { status: 201 }));

    // Assert
    expect(hub.asked.map((batch) => batch.length)).toEqual([200, 1]);
  });

  it("should fail when the hub signs no address for a file, or the store refuses it", async () => {
    // Arrange
    const dir = await folderWith({ "index.html": "" });
    const unsigned = hubSigning({ uploadUrls: async () => ({}) });

    // Act
    const first = uploadDirectory(unsigned, dir, "report", async () => new Response(null, { status: 201 }));
    const second = uploadDirectory(hubSigning(), dir, "report", async () => new Response(null, { status: 403 }));

    // Assert
    await expect(first).rejects.toThrow("the hub signed no address for report/index.html");
    await expect(second).rejects.toThrow("uploading report/index.html answered 403");
  });
});

describe("downloadBaseline", () => {
  /** A baseline served a page at a time, each `pages` entry a page of files. */
  function baselineOf(pages: SignedFile[][]): HubClient & { cursors: (string | null)[] } {
    const cursors: (string | null)[] = [];
    return {
      ...hubSigning(),
      cursors,
      baselineFiles: async (cursor) => {
        cursors.push(cursor);
        const index = cursor === null ? 0 : Number(cursor);
        return { files: pages[index] ?? [], next: index + 1 < pages.length ? String(index + 1) : null };
      }
    };
  }

  it("should download every page of the baseline into the folder, keeping each file's path", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "vr-baseline-"));
    const hub = baselineOf([[{ path: "pages/index.jsonl", url: "https://blob.test/1" }], [{ path: "files/list.pdf", url: "https://blob.test/2" }]]);
    const send: typeof fetch = async (url) => new Response(`from ${String(url)}`);

    // Act
    const count = await downloadBaseline(hub, dir, send);

    // Assert
    expect(count).toBe(2);
    expect(hub.cursors).toEqual([null, "1"]);
    expect(await readFile(path.join(dir, "pages/index.jsonl"), "utf-8")).toBe("from https://blob.test/1");
    expect(await readFile(path.join(dir, "files/list.pdf"), "utf-8")).toBe("from https://blob.test/2");
  });

  it("should refuse a file whose path leads out of the folder", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "vr-baseline-"));
    const hub = baselineOf([[{ path: "../escaped.txt", url: "https://blob.test/1" }]]);

    // Act
    const work = downloadBaseline(hub, dir, async () => new Response("x"));

    // Assert
    await expect(work).rejects.toThrow("the baseline holds a file outside its folder: ../escaped.txt");
  });

  it("should fail when the store does not give a file", async () => {
    // Arrange
    const dir = await mkdtemp(path.join(tmpdir(), "vr-baseline-"));
    const hub = baselineOf([[{ path: "pages/a.png", url: "https://blob.test/1" }]]);

    // Act
    const work = downloadBaseline(hub, dir, async () => new Response(null, { status: 404 }));

    // Assert
    await expect(work).rejects.toThrow("downloading the baseline's pages/a.png answered 404");
  });
});
