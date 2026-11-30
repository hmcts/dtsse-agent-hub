import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { encodeEvent, runRequestSchema } from "./protocol.ts";
import { type NewContext, runRecipe } from "./run.ts";

const MAX_BODY_BYTES = 256 * 1024;

export interface RunnerDependencies {
  token: string;
  concurrency: number;
  newContext: NewContext;
  /** Whether the warm browser is up, for the probe. */
  ready: () => boolean;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares digests, so neither the length nor the content of the token shows in the time taken. */
export function tokenMatches(expected: string, header: string | undefined): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(digest(expected), digest(match?.[1] ?? ""));
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) {
      return undefined;
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** The runner's HTTP surface: `GET /health`, and `POST /runs`, which streams a run's events as NDJSON. */
export function createRunnerServer(deps: RunnerDependencies): Server {
  let active = 0;

  async function startRun(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readBody(request);
    if (body === undefined) {
      reply(response, 413, { error: "the request is too large" });
      return;
    }
    const parsed = runRequestSchema.safeParse(parseJson(body));
    if (!parsed.success) {
      reply(response, 400, { error: "the request is not a run", issues: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`) });
      return;
    }
    if (active >= deps.concurrency) {
      reply(response, 429, { error: "the runner is at its limit; try again shortly" });
      return;
    }
    active += 1;
    const gone = new AbortController();
    response.on("close", () => gone.abort());
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    try {
      await runRecipe(
        deps.newContext,
        parsed.data,
        (event) => {
          if (!response.destroyed) {
            response.write(encodeEvent(event));
          }
        },
        gone.signal
      );
    } finally {
      active -= 1;
      response.end();
    }
  }

  return createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://runner");
    if (request.method === "GET" && pathname === "/health") {
      reply(response, deps.ready() ? 200 : 503, { ok: deps.ready() });
      return;
    }
    if (request.method !== "POST" || pathname !== "/runs") {
      reply(response, 404, { error: "not found" });
      return;
    }
    if (!tokenMatches(deps.token, request.headers.authorization)) {
      reply(response, 401, { error: "unauthorised" });
      return;
    }
    startRun(request, response).catch(() => {
      if (!response.headersSent) {
        reply(response, 500, { error: "the run could not be started" });
      } else {
        response.end();
      }
    });
  });
}
