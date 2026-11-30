import type { Page } from "playwright-core";
import type { Capture } from "./protocol.ts";

/** What a capture reads from: the page a browser step drove, or the last response of an http step. */
export interface CaptureSource {
  url: string;
  json?: unknown;
  page?: Page;
  timeoutMs: number;
}

function firstGroup(pattern: string, text: string, what: string): string {
  const match = new RegExp(pattern).exec(text);
  if (match === null) {
    throw new Error(`${what} does not match /${pattern}/`);
  }
  return match[1] ?? match[0];
}

/** `path` into `value`, dotted, with array positions as numbers: `case.parties.0.id`. */
export function readJsonPath(value: unknown, path: string): string {
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, part)) {
      throw new Error(`the response has nothing at ${path}`);
    }
    current = (current as Record<string, unknown>)[part];
  }
  if (typeof current === "string" || typeof current === "number" || typeof current === "boolean") {
    return String(current);
  }
  throw new Error(`${path} is not a string, number or boolean`);
}

/** Reads one capture from `source`, its selector, pattern and path rendered first so they can use the run's names. */
export async function readCapture(capture: Capture, source: CaptureSource, render: (value: string) => string = (value) => value): Promise<string> {
  if (capture.url !== undefined) {
    const { pathname } = new URL(source.url);
    return firstGroup(render(capture.url), source.url, `the address ${pathname}`);
  }
  if (capture.json !== undefined) {
    if (!("json" in source)) {
      throw new Error("a json capture needs an http step");
    }
    return readJsonPath(source.json, render(capture.json));
  }
  const wanted = capture.text;
  if (wanted === undefined || source.page === undefined) {
    throw new Error("a text capture needs a browser step");
  }
  const selector = render(wanted.selector);
  const text = ((await source.page.locator(selector).first().textContent({ timeout: source.timeoutMs })) ?? "").trim();
  return wanted.regex === undefined ? text : firstGroup(render(wanted.regex), text, `the text of ${selector}`);
}
