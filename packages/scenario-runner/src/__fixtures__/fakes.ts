import type { APIRequestContext, BrowserContext, Page } from "playwright-core";

export type Call = [string, ...unknown[]];

/** A locator that records what was done to it, and fails the actions named in `failing`. */
export class FakeLocator {
  readonly calls: Call[];
  readonly label: string;
  readonly #failing: ReadonlySet<string>;
  readonly #count: number;
  readonly #text: string;

  constructor(calls: Call[], label: string, failing: ReadonlySet<string>, count = 1, text = "") {
    this.calls = calls;
    this.label = label;
    this.#failing = failing;
    this.#count = count;
    this.#text = text;
  }

  #act(name: string, ...args: unknown[]): Promise<void> {
    this.calls.push([name, this.label, ...args]);
    return this.#failing.has(name) ? Promise.reject(new Error(`${name} timed out\nCall log: more`)) : Promise.resolve();
  }

  first() {
    return this;
  }
  or(other: FakeLocator) {
    return new FakeLocator(this.calls, `${this.label}|${other.label}`, this.#failing, this.#count, this.#text);
  }
  filter(options: { hasText?: string; visible?: boolean }) {
    if (options.hasText === undefined) {
      return this;
    }
    return new FakeLocator(this.calls, `${this.label}[${options.hasText}]`, this.#failing, this.#count, this.#text);
  }
  count() {
    return Promise.resolve(this.#count);
  }
  textContent() {
    return Promise.resolve(this.#text);
  }
  fill = (value: string) => this.#act("fill", value);
  check = () => this.#act("check");
  selectOption = (value: string) => this.#act("select", value);
  click = () => this.#act("click");
  waitFor = () => this.#act("waitFor");
}

export interface PageOptions {
  failing?: string[];
  counts?: Record<string, number>;
  text?: string;
  url?: string;
}

export function fakePage(options: PageOptions = {}): { page: Page; calls: Call[] } {
  const calls: Call[] = [];
  const failing = new Set(options.failing ?? []);
  const make = (label: string) => new FakeLocator(calls, label, failing, options.counts?.[label] ?? 1, options.text);
  const page = {
    goto: (url: string) => {
      calls.push(["goto", url]);
      return failing.has("goto") ? Promise.reject(new Error("goto failed")) : Promise.resolve();
    },
    url: () => options.url ?? "http://target.test/",
    locator: (selector: string) => make(selector),
    getByRole: (role: string, { name }: { name: string }) => make(`${role}:${name}`),
    getByText: (text: string) => make(`text:${text}`)
  };
  return { page: page as unknown as Page, calls };
}

export interface FakeResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export function fakeRequest(responses: FakeResponse[]): { request: APIRequestContext; seen: { url: string; options: Record<string, unknown> }[] } {
  const seen: { url: string; options: Record<string, unknown> }[] = [];
  const queue = [...responses];
  const request = {
    fetch: (url: string, options: Record<string, unknown>) => {
      seen.push({ url, options });
      const next = queue.shift() ?? { status: 200 };
      return Promise.resolve({ status: () => next.status, headers: () => next.headers ?? {}, text: () => Promise.resolve(next.body ?? "") });
    }
  };
  return { request: request as unknown as APIRequestContext, seen };
}

export interface FakeContextOptions extends PageOptions {
  responses?: FakeResponse[];
  cookies?: Record<string, unknown[]>;
  hangOnNewPage?: boolean;
}

export function fakeContext(options: FakeContextOptions = {}) {
  const { page, calls } = fakePage(options);
  const { request, seen } = fakeRequest(options.responses ?? []);
  const state = {
    closed: false,
    routed: undefined as ((route: unknown) => unknown) | undefined,
    closes: 0,
    sent: [] as [string, unknown][],
    paused: undefined as ((event: unknown) => unknown) | undefined,
    popup: undefined as ((page: unknown) => unknown) | undefined
  };
  const session = {
    on: (_event: string, handler: (event: unknown) => unknown) => {
      state.paused = handler;
    },
    send: (method: string, params: unknown) => {
      state.sent.push([method, params]);
      return Promise.resolve();
    }
  };
  const context = {
    request,
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    route: (_pattern: string, handler: (route: unknown) => unknown) => {
      state.routed = handler;
      return Promise.resolve();
    },
    on: (_event: string, handler: (page: unknown) => unknown) => {
      state.popup = handler;
    },
    newCDPSession: () => Promise.resolve(session),
    newPage: () => (options.hangOnNewPage ? new Promise<Page>(() => undefined) : Promise.resolve(page)),
    cookies: (origin: string) => Promise.resolve(options.cookies?.[origin] ?? []),
    close: () => {
      state.closed = true;
      state.closes += 1;
      return Promise.resolve();
    }
  };
  return { context: context as unknown as BrowserContext, calls, seen, state };
}

export const COOKIE = {
  name: "session",
  value: "abc",
  domain: "target.test",
  path: "/",
  expires: -1,
  httpOnly: true,
  secure: false,
  sameSite: "Lax",
  extra: "dropped"
};
