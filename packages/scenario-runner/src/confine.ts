import type { BrowserContext, Page } from "playwright-core";
import type { OriginAllowlist } from "./origins.ts";

type Guard = (url: string) => Promise<void>;

async function permitted(url: string, allowed: OriginAllowlist, guard: Guard): Promise<boolean> {
  return (
    allowed.allows(url) &&
    (await guard(url).then(
      () => true,
      () => false
    ))
  );
}

/**
 * Refuses, in the browser itself, whatever the allowlist does not name or the guard does not clear. Playwright's own
 * routing sees only the first request of a redirect chain, so this covers every request that starts one; the hops
 * after it are covered by `openPage`. A page that something else opened is closed, since it would have only this.
 */
export async function confine(context: BrowserContext, allowed: OriginAllowlist, guard: Guard): Promise<void> {
  await context.route("**/*", async (route) => {
    if (await permitted(route.request().url(), allowed, guard)) {
      await route.continue();
    } else {
      await route.abort("blockedbyclient");
    }
  });
  context.on("page", (page) => {
    void page.opener().then((opener) => (opener === null ? undefined : page.close()));
  });
}

/**
 * A page whose every request, redirect hops included, is held to the allowlist and the guard. The browser follows a
 * redirect without asking Playwright's routing, so the check is a second, protocol-level interception that answers
 * for each request the page makes, before it is sent.
 */
export async function openPage(context: BrowserContext, allowed: OriginAllowlist, guard: Guard): Promise<Page> {
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  session.on("Fetch.requestPaused", async ({ requestId, request }) => {
    const reply = (await permitted(request.url, allowed, guard))
      ? session.send("Fetch.continueRequest", { requestId })
      : session.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    await reply.catch(() => undefined);
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  return page;
}
