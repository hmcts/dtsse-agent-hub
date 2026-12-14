/** What an upload's client-chosen key may look like, and how an upload's JSON is measured: shared by every batch an agent sends. */

export const MAX_ENTRY_KEY = 200;
export const ENTRY_KEY_PATTERN = /^[A-Za-z0-9:_-]+$/;

/** `content` as JSON, in UTF-8 bytes. */
export function contentBytes(content: unknown): number {
  return new TextEncoder().encode(JSON.stringify(content)).byteLength;
}
