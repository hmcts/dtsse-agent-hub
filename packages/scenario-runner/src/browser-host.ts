import type { Browser, BrowserContext } from "playwright-core";

/** The one browser the runner keeps warm, relaunched when it dies, handing each run a context of its own. */
export class BrowserHost {
  readonly #launch: () => Promise<Browser>;
  #browser: Promise<Browser> | undefined;
  #connected = false;

  constructor(launch: () => Promise<Browser>) {
    this.#launch = launch;
  }

  get connected(): boolean {
    return this.#connected;
  }

  /** Starts the browser now rather than at the first run. Failing to start is left for the next run, or the probe, to see. */
  async warm(): Promise<void> {
    await this.#current().then(
      () => undefined,
      () => undefined
    );
  }

  #current(): Promise<Browser> {
    this.#browser ??= this.#launch().then(
      (browser) => {
        this.#connected = true;
        browser.on("disconnected", () => {
          this.#connected = false;
          this.#browser = undefined;
          void this.warm();
        });
        return browser;
      },
      (error: unknown) => {
        this.#browser = undefined;
        throw error;
      }
    );
    return this.#browser;
  }

  async newContext(): Promise<BrowserContext> {
    return await (await this.#current()).newContext({ serviceWorkers: "block", acceptDownloads: false });
  }

  async close(): Promise<void> {
    const browser = this.#browser;
    this.#browser = undefined;
    this.#connected = false;
    await (await browser?.catch(() => undefined))?.close().catch(() => undefined);
  }
}
