import type { APIRequestContext, APIResponse } from "playwright-core";
import { type OriginAllowlist, resolveWithin } from "./origins.ts";
import type { HttpStep } from "./protocol.ts";
import type { Scope } from "./template.ts";

const MAX_REDIRECTS = 10;

export interface HttpOutcome {
  url: string;
  status: number;
  json?: unknown;
}

async function bodyJson(response: APIResponse): Promise<unknown> {
  try {
    return JSON.parse(await response.text());
  } catch {
    return undefined;
  }
}

/**
 * One request through the browser context's own API client, so its cookies and the page's are the same jar. Redirects
 * are followed here, not by the client, so that each hop is held to the allowlist and to public addresses; the client would follow one to any
 * origin. A status of 400 or more fails the step.
 */
export async function runHttpStep(
  step: HttpStep,
  scope: Scope,
  target: string,
  allowed: OriginAllowlist,
  guard: (url: string) => Promise<void>,
  request: APIRequestContext,
  timeoutMs: number
): Promise<HttpOutcome> {
  let url = resolveWithin(target, scope.render(step.url), allowed);
  let method: string = step.method;
  const headers = Object.fromEntries(Object.entries(step.headers ?? {}).map(([name, value]) => [name, scope.render(value)]));
  let data: unknown = step.json === undefined ? undefined : scope.renderDeep(step.json);
  let form = step.form === undefined ? undefined : (scope.renderDeep(step.form) as Record<string, string>);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await guard(url);
    const response = await request.fetch(url, {
      method,
      headers,
      data: data as object | undefined,
      form,
      maxRedirects: 0,
      failOnStatusCode: false,
      timeout: timeoutMs
    });
    const location = response.headers().location;
    if (response.status() >= 300 && response.status() < 400 && location !== undefined) {
      url = resolveWithin(url, location, allowed);
      if (response.status() !== 307 && response.status() !== 308) {
        method = "GET";
        data = undefined;
        form = undefined;
      }
      continue;
    }
    if (response.status() >= 400) {
      throw new Error(`${step.method} ${new URL(url).pathname} answered ${response.status()}`);
    }
    return { url, status: response.status(), json: await bodyJson(response) };
  }
  throw new Error(`${step.method} ${new URL(url).pathname} redirected more than ${MAX_REDIRECTS} times`);
}
