/**
 * Which origins a run may talk to: the prototype and the sign-in services it was given, over http or https and
 * nowhere else. Everything a run requests, browser or API, is checked against this.
 */

/** The origin of an http(s) URL, or `undefined` for anything else, including a string that is not a URL. */
export function originOf(value: string): string | undefined {
  if (!URL.canParse(value)) {
    return undefined;
  }
  const url = new URL(value);
  return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
}

export interface OriginAllowlist {
  allows(url: string): boolean;
}

export function createOriginAllowlist(origins: Iterable<string>): OriginAllowlist {
  const held = new Set(origins);
  return {
    allows(url) {
      const origin = originOf(url);
      return origin !== undefined && held.has(origin);
    }
  };
}

/** `value` against `target` when it is relative, refused when it lands off the allowlist. */
export function resolveWithin(target: string, value: string, allowed: OriginAllowlist): string {
  const url = URL.canParse(value, target) ? new URL(value, target).href : value;
  if (!allowed.allows(url)) {
    throw new Error(`${originOf(url) ?? "that address"} is not an origin this run may reach`);
  }
  return url;
}
