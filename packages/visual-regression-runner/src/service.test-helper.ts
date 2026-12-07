import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { RunSpec } from "./spec.ts";

/**
 * A service a run plays against in the tests: a sign-in form that sets a session cookie, an API that seeds and removes
 * a publication, pages that say whether the browser is signed in, and a file that only a signed-in browser gets.
 */
export interface FakeService {
  url: string;
  /** Every request the service was sent, as "METHOD /path". */
  requests: string[];
  /** Publications seeded and not yet removed. */
  seeded: Set<string>;
  close: () => Promise<void>;
}

const PDF = readFileSync(new URL("../../ui-baseline/src/compare/test-files/plain.pdf", import.meta.url));

function signedIn(request: IncomingMessage): boolean {
  return (request.headers.cookie ?? "").includes("session=ok");
}

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

export async function startFakeService(): Promise<FakeService> {
  const requests: string[] = [];
  const seeded = new Set<string>();
  let next = 1;
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://service.test");
      requests.push(`${request.method} ${url.pathname}`);
      const html = (status: number, content: string, headers: Record<string, string> = {}) => {
        response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
        response.end(content);
      };
      if (url.pathname === "/sign-in" && request.method === "GET") {
        html(200, page("Sign in", '<form method="post" action="/sign-in"><input id="password" name="password"><button id="continue">Continue</button></form>'));
      } else if (url.pathname === "/sign-in" && request.method === "POST") {
        const password = new URLSearchParams(await bodyOf(request)).get("password");
        if (password === "hunter2") {
          html(302, "", { location: "/account", "set-cookie": "session=ok; Path=/; HttpOnly" });
        } else {
          html(200, page("Sign in", "<p>Wrong password</p>"));
        }
      } else if (url.pathname === "/cft-login") {
        html(302, "", { location: `${url.searchParams.get("idp")}/login?return=${encodeURIComponent(`http://${request.headers.host}/callback`)}` });
      } else if (url.pathname === "/callback") {
        html(302, "", { location: "/account", "set-cookie": "session=ok; Path=/; HttpOnly" });
      } else if (url.pathname === "/account") {
        html(200, page(signedIn(request) ? "Your account" : "Signed out", ""));
      } else if (url.pathname === "/api/publication" && request.method === "POST") {
        const id = `pub-${next++}`;
        seeded.add(id);
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ id }));
      } else if (url.pathname.startsWith("/api/publication/") && request.method === "DELETE") {
        seeded.delete(url.pathname.slice("/api/publication/".length));
        response.writeHead(204);
        response.end();
      } else if (url.pathname.startsWith("/list/")) {
        html(200, page("Hearing list", "<p>A hearing</p>"));
      } else if (url.pathname === "/files/list.pdf") {
        if (signedIn(request)) {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end(PDF);
        } else {
          html(403, page("Forbidden", ""));
        }
      } else if (url.pathname === "/") {
        html(200, page("Home", '<a id="go" href="/account">Account</a>'));
      } else {
        html(404, page("Not found", ""));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    seeded,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  };
}

/**
 * An identity provider on an origin of its own, as AAT IDAM is to a service: its sign-in form sends the browser back
 * to the address it was given, which the fake service's `/cft-login?idp=<origin>` and `/callback` complete.
 */
export interface FakeIdentityProvider {
  url: string;
  requests: string[];
  close: () => Promise<void>;
}

export async function startFakeIdentityProvider(): Promise<FakeIdentityProvider> {
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://idp.test");
      requests.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/login" && request.method === "GET") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        const back = url.searchParams.get("return") ?? "";
        response.end(
          page(
            "Identity provider",
            `<form method="post" action="/login?return=${encodeURIComponent(back)}"><input id="password" name="password"><button id="continue">Continue</button></form>`
          )
        );
      } else if (url.pathname === "/login" && request.method === "POST") {
        const password = new URLSearchParams(await bodyOf(request)).get("password");
        response.writeHead(password === "hunter2" ? 302 : 200, password === "hunter2" ? { location: url.searchParams.get("return") ?? "/" } : {});
        response.end(password === "hunter2" ? "" : page("Identity provider", "<p>Wrong password</p>"));
      } else {
        response.writeHead(404);
        response.end();
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

/** A spec for `url` that seeds a publication, signs in, captures its list page and file, and removes what it seeded. */
export function specFor(url: string, overrides: Partial<RunSpec> = {}): RunSpec {
  const seed = {
    label: "Seed a publication",
    http: { method: "POST" as const, url: "{{target}}/api/publication", json: { court: "{{court}}" } },
    capture: { publication: { json: "id" } }
  };
  const remove = { label: "Remove it", http: { method: "DELETE" as const, url: "{{target}}/api/publication/{{publication}}" } };
  const signIn = [{ goto: "/sign-in" }, { fill: "#password", value: "{{secret:password}}" }, { click: "#continue" }, { waitFor: "h1" }];
  return {
    run_id: "r1",
    verification_id: "v1",
    kind: "baseline",
    reference_url: url,
    target_url: url,
    sign_in_origins: [],
    scope: "all",
    scope_value: null,
    setup_version: 1,
    vars: { court: "1" },
    sign_ins: [{ name: "verified", reference: signIn, target: signIn }],
    set_up: { reference: [seed], target: [seed] },
    clean_up: { reference: [remove], target: [remove] },
    pages: [
      { id: "home", reference: "/", target: "/" },
      { id: "list", reference: "/list/{{publication}}", target: "/list/{{publication}}", view_as: "verified", viewports: ["desktop", "mobile"] }
    ],
    journeys: [
      {
        id: "to-account",
        description: "Home to the account page",
        view_as: "verified",
        reference: [{ goto: "/" }, { checkpoint: "home" }, { click: "#go" }, { checkpoint: "account" }],
        target: [{ goto: "/" }, { checkpoint: "home" }, { click: "#go" }, { checkpoint: "account" }]
      }
    ],
    files: [{ id: "list-pdf", kind: "pdf", page: "list", reference: "/files/list.pdf", target: "/files/list.pdf" }],
    secrets: { password: "hunter2" },
    baseline: null,
    limit_seconds: 3600,
    ...overrides
  };
}
