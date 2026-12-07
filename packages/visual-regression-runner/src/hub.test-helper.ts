import type { HubClient, RunProgressReport, SignedFile } from "./hub.ts";
import type { RunSpec } from "./spec.ts";

/**
 * The hub and its Blob Storage as a run sees them, in memory: the spec it serves, the progress it was told, and the
 * files it signed for, which `fetch` puts and gets. A check's baseline is the files a baseline run uploaded under
 * `capture/`.
 */
export interface FakeHub {
  hub: HubClient;
  fetch: typeof fetch;
  progress: RunProgressReport[];
  /** Files uploaded, by their path in the run's folder. */
  stored: Map<string, Uint8Array<ArrayBuffer>>;
  /** Set to have the next progress answer say the run has been cancelled. */
  cancel: () => void;
}

/** The address a fetch was asked for, whichever form it was given in. */
function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

export function fakeHub(spec: RunSpec, baseline: ReadonlyMap<string, Uint8Array<ArrayBuffer>> = new Map()): FakeHub {
  const progress: RunProgressReport[] = [];
  const stored = new Map<string, Uint8Array<ArrayBuffer>>();
  let cancelled = false;
  const UPLOAD = "https://blob.test/upload/";
  const DOWNLOAD = "https://blob.test/baseline/";

  const send: typeof fetch = async (input, init) => {
    const url = urlOf(input);
    if (url.startsWith(UPLOAD) && init?.method === "PUT") {
      stored.set(decodeURIComponent(url.slice(UPLOAD.length)), new Uint8Array(init.body as Buffer));
      return new Response(null, { status: 201 });
    }
    const file = baseline.get(decodeURIComponent(url.slice(DOWNLOAD.length)));
    return file === undefined ? new Response(null, { status: 404 }) : new Response(file);
  };

  const names = [...baseline.keys()].filter((name) => name.startsWith("capture/")).map((name) => name.slice("capture/".length));
  const hub: HubClient = {
    spec: async () => spec,
    progress: async (report) => {
      progress.push(report);
      return { cancelRequested: cancelled };
    },
    end: async () => undefined,
    uploadUrls: async (paths) => Object.fromEntries(paths.map((path) => [path, `${UPLOAD}${encodeURIComponent(path)}`])),
    baselineFiles: async () => ({
      files: names.map((name): SignedFile => ({ path: name, url: DOWNLOAD + encodeURIComponent(`capture/${name}`) })),
      next: null
    })
  };
  return {
    hub,
    fetch: send,
    progress,
    stored,
    cancel: () => {
      cancelled = true;
    }
  };
}
