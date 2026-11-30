import type { Browser, BrowserContext } from "playwright-core";

export interface BrowserHost {
  readonly connected: boolean;
  /** Starts the browser now rather than at the first run. Failing to start is left for the next run, or the probe, to see. */
  warm(): Promise<void>;
  newContext(): Promise<BrowserContext>;
  close(): Promise<void>;
}

/** The one browser the runner keeps warm, relaunched when it dies, handing each run a context of its own. */
export function createBrowserHost(launch: () => Promise<Browser>): BrowserHost {
  let browser: Promise<Browser> | undefined;
  let connected = false;
  let closing = false;

  function current(): Promise<Browser> {
    browser ??= launch().then(
      (launched) => {
        connected = true;
        launched.on("disconnected", () => {
          connected = false;
          browser = undefined;
          if (!closing) {
            void host.warm();
          }
        });
        return launched;
      },
      (error: unknown) => {
        browser = undefined;
        throw error;
      }
    );
    return browser;
  }

  const host: BrowserHost = {
    get connected() {
      return connected;
    },
    async warm() {
      await current().then(
        () => undefined,
        () => undefined
      );
    },
    async newContext() {
      return await (await current()).newContext({ serviceWorkers: "block", acceptDownloads: false });
    },
    async close() {
      closing = true;
      const closed = browser;
      browser = undefined;
      connected = false;
      await (await closed?.catch(() => undefined))?.close().catch(() => undefined);
    }
  };
  return host;
}
