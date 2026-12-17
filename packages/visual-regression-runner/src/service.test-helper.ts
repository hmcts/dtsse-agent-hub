import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BlobContainer } from "@hmcts-cft/ui-baseline/src/index.ts";
import { type RunSpec, SECRET_NAMES, type SecretName } from "./spec.ts";

/**
 * What the run reaches, faked for the tests: a spec naming pip, CaTH and their APIs; the APIs as an injected fetch
 * that answers from routes the test gives; Blob Storage containers in memory; and, for the tests that drive Chromium,
 * a service on a local port that signs people in through an identity provider on another, as pip and CaTH do through
 * CFT IDAM. Nothing here reaches a real pip, CaTH, IDAM or Azure.
 */

export const API = {
  cath: "https://cath-api.test",
  pipData: "https://pip-data.test",
  pipAccount: "https://pip-account.test"
};

/** Each secret named after itself, so a test can tell which one was sent and the log can be checked for none. */
export const SECRETS = Object.fromEntries(SECRET_NAMES.map((name) => [name, `secret-${name}`])) as Record<SecretName, string>;

export function specFor(overrides: Partial<RunSpec> = {}): RunSpec {
  return {
    run_id: "r1",
    verification_id: "v1",
    kind: "baseline",
    reference_url: "https://pip.test",
    target_url: "https://cath.test",
    endpoints: { cath_api: API.cath, pip_data_management: API.pipData, pip_account_management: API.pipAccount },
    sign_in_origins: [],
    scope: "all",
    scope_value: null,
    secrets: { ...SECRETS },
    seeds: { leftover: [], active: [] },
    baseline: null,
    limit_seconds: 3600,
    ...overrides
  };
}

/** One request the fake APIs were sent. */
export interface SentRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string | FormData | null;
}

/** Answers a request, or undefined to leave it to the next route. */
export type Route = (request: SentRequest) => Response | undefined | Promise<Response | undefined>;

export interface FakeApis {
  fetch: typeof fetch;
  sent: SentRequest[];
  /** "METHOD url-without-origin" of every request, for asserting on order. */
  calls: () => string[];
}

/** `fetch` answering from `routes`, first match wins; a request no route answers gets 404, so nothing is assumed. */
export function fakeApis(...routes: Route[]): FakeApis {
  const sent: SentRequest[] = [];
  const send: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body =
      init?.body instanceof FormData
        ? init.body
        : init?.body === undefined || init.body === null
          ? null
          : typeof init.body === "string"
            ? init.body
            : await request.text();
    const entry: SentRequest = { method: request.method, url: new URL(request.url), headers: request.headers, body };
    sent.push(entry);
    for (const route of routes) {
      const answer = await route(entry);
      if (answer) {
        return answer;
      }
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: send, sent, calls: () => sent.map((r) => `${r.method} ${r.url.origin}${r.url.pathname}${r.url.search}`) };
}

export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

/** A route for one method and address, with the path matched exactly or by a pattern. */
export function on(method: string, origin: string, path: string | RegExp, answer: (request: SentRequest) => Response | Promise<Response>): Route {
  return (request) => {
    if (request.method !== method || request.url.origin !== origin) {
      return undefined;
    }
    const matches = typeof path === "string" ? request.url.pathname === path : path.test(request.url.pathname);
    return matches ? answer(request) : undefined;
  };
}

/** Entra ID's token endpoint, for every tenant: a token named after the client asked for. */
export const entraTokens: Route = (request) => {
  if (request.url.origin !== "https://login.microsoftonline.com" || request.method !== "POST") {
    return undefined;
  }
  const form = new URLSearchParams(typeof request.body === "string" ? request.body : "");
  return json({ access_token: `token-${form.get("client_id")}` });
};

/** Every other request answered 200 with an empty body: deletes and creates the test does not look at. */
export const accepted: Route = () => json({});

export interface FakeContainer extends BlobContainer {
  blobs: Map<string, Buffer>;
  deleted: string[];
}

export function fakeContainer(name: string, blobs: Record<string, Buffer | string> = {}): FakeContainer {
  const stored = new Map<string, Buffer>(Object.entries(blobs).map(([key, value]): [string, Buffer] => [key, Buffer.from(value)]));
  const deleted: string[] = [];
  return {
    name,
    blobs: stored,
    deleted,
    download: async (blob) => stored.get(blob) ?? null,
    downloadVersioned: async (blob) => {
      const data = stored.get(blob);
      return data ? { data, etag: "1" } : null;
    },
    size: async (blob) => stored.get(blob)?.length ?? null,
    upload: async (blob, data) => {
      stored.set(blob, data);
    },
    uploadIfUnchanged: async (blob, data) => {
      stored.set(blob, data);
      return true;
    },
    uploadFile: async () => undefined,
    downloadToFile: async () => undefined,
    list: async (prefix) => [...stored.keys()].filter((key) => key.startsWith(prefix)).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    delete: async (blob) => {
      deleted.push(blob);
      stored.delete(blob);
    }
  };
}

/**
 * A pip or CaTH frontend on a local port: `/cft-login` sends the browser to the identity provider, whose two-page form
 * (email, then password) sends it back to `/callback`, which sets the session. Pages are `pages`, by path, as HTML;
 * `/account-home` needs the session. Downloads are `files`, by path, served only to a signed-in browser.
 */
export interface FakeSite {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

export interface FakeSiteOptions {
  idp: string;
  pages?: Record<string, string>;
  files?: Record<string, { type: string; body: Buffer | string }>;
  /** A page for any other path, or undefined for a 404. */
  fallback?: (path: string) => string | undefined;
  /** The session cookie's name; the site answers as signed out without it. */
  cookie?: string;
  /** Has `/account-home` send even a signed-in browser away, as pip does a session without the role. */
  lacksRole?: boolean;
  /** Signs in without a session cookie, its pages open to anyone: a sign-in that leaves nothing to capture with. */
  noSession?: boolean;
}

function signedIn(request: IncomingMessage, cookie: string): boolean {
  return (request.headers.cookie ?? "").includes(`${cookie}=ok`);
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

export function page(title: string, body = ""): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

async function listen(
  host: string,
  handler: (request: IncomingMessage) => Promise<Reply>
): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server: Server = createServer((request, response) => {
    void handler(request).then((reply) => {
      response.writeHead(reply.status, reply.headers ?? {});
      response.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://${host}:${port}`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

interface Reply {
  status: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}

const HTML: Record<string, string> = { "content-type": "text/html; charset=utf-8" };

export async function startFakeSite(options: FakeSiteOptions): Promise<FakeSite> {
  const requests: string[] = [];
  const cookie = options.cookie ?? "session";
  // Named localhost, and the identity provider 127.0.0.1, so a sign-in can tell the two apart by host as it does in AAT
  const site = await listen("localhost", async (request): Promise<Reply> => {
    const url = new URL(request.url ?? "/", "http://site.test");
    requests.push(`${request.method} ${url.pathname}${url.search}`);
    if (url.pathname === "/cft-login") {
      const back = encodeURIComponent(`http://${request.headers.host}/callback`);
      return { status: 302, headers: { location: `${options.idp}/login?return=${back}` } };
    }
    if (url.pathname === "/callback") {
      return { status: 302, headers: options.noSession ? { location: "/" } : { location: "/", "set-cookie": `${cookie}=ok; Path=/; HttpOnly` } };
    }
    if (url.pathname === "/account-home") {
      return (signedIn(request, cookie) || options.noSession) && !options.lacksRole
        ? { status: 200, headers: HTML, body: page("Your account") }
        : { status: 302, headers: { location: "/sign-in" } };
    }
    const file = options.files?.[url.pathname];
    if (file) {
      return signedIn(request, cookie)
        ? { status: 200, headers: { "content-type": file.type }, body: file.body }
        : { status: 403, headers: HTML, body: page("Forbidden") };
    }
    const content = options.pages?.[url.pathname] ?? options.fallback?.(url.pathname) ?? (url.pathname === "/" ? page("Home") : undefined);
    if (content !== undefined) {
      return { status: 200, headers: HTML, body: content };
    }
    return { status: 404, headers: HTML, body: page("Not found") };
  });
  return { ...site, requests };
}

/** An identity provider like CFT IDAM's new UI: the email on one page, then the password, then back to the service. */
/** `classic` asks for both on one page, as CFT IDAM's older UI does. */
export async function startFakeIdentityProvider(password = SECRETS.idam_password, form: "modern" | "classic" = "modern"): Promise<FakeSite> {
  const requests: string[] = [];
  const idp = await listen("127.0.0.1", async (request): Promise<Reply> => {
    const url = new URL(request.url ?? "/", "http://idp.test");
    requests.push(`${request.method} ${url.pathname}`);
    const back = url.searchParams.get("return") ?? "/";
    if (url.pathname === "/login" && request.method === "GET" && form === "classic") {
      return {
        status: 200,
        headers: HTML,
        body: page(
          "Sign in",
          `<form method="post" action="/done?return=${encodeURIComponent(back)}"><input type="text" id="username" name="username"><input type="password" name="password"><input type="submit" value="Sign in"></form>`
        )
      };
    }
    if (url.pathname === "/login" && request.method === "GET") {
      return {
        status: 200,
        headers: HTML,
        body: page(
          "Sign in",
          `<form method="post" action="/password?return=${encodeURIComponent(back)}"><input id="email" name="email"><button type="submit">Continue</button></form>`
        )
      };
    }
    if (url.pathname === "/password" && request.method === "POST") {
      await bodyOf(request);
      return {
        status: 200,
        headers: HTML,
        body: page(
          "Password",
          `<form method="post" action="/done?return=${encodeURIComponent(back)}"><input type="password" name="password"><button type="submit">Continue</button></form>`
        )
      };
    }
    if (url.pathname === "/done" && request.method === "POST") {
      const given = new URLSearchParams(await bodyOf(request)).get("password");
      return given === password ? { status: 302, headers: { location: back } } : { status: 200, headers: HTML, body: page("Wrong password") };
    }
    return { status: 404 };
  });
  return { ...idp, requests };
}
