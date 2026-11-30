import { EventEmitter } from "node:events";
import type { Browser } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import { createBrowserHost } from "./browser-host.ts";

class FakeBrowser extends EventEmitter {
  closed = false;
  newContext = vi.fn().mockResolvedValue({ id: "context" });
  close = vi.fn(() => {
    this.closed = true;
    return Promise.resolve();
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("BrowserHost", () => {
  it("should launch once and hand each run a context of its own with service workers blocked", async () => {
    const browser = new FakeBrowser();
    const launch = vi.fn().mockResolvedValue(browser);
    const host = createBrowserHost(launch as unknown as () => Promise<Browser>);
    expect(host.connected).toBe(false);
    await host.warm();
    expect(host.connected).toBe(true);
    await host.newContext();
    await host.newContext();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(browser.newContext).toHaveBeenCalledWith({ serviceWorkers: "block", acceptDownloads: false });
  });

  it("should relaunch when the browser disconnects", async () => {
    const first = new FakeBrowser();
    const second = new FakeBrowser();
    const launch = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const host = createBrowserHost(launch as unknown as () => Promise<Browser>);
    await host.warm();
    first.emit("disconnected");
    expect(host.connected).toBe(false);
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
    expect(host.connected).toBe(true);
    await host.newContext();
    expect(second.newContext).toHaveBeenCalled();
  });

  it("should not relaunch a browser that disconnects because the host is closing", async () => {
    const browser = new FakeBrowser();
    browser.close = vi.fn(() => {
      browser.emit("disconnected");
      return Promise.resolve();
    });
    const launch = vi.fn().mockResolvedValue(browser);
    const host = createBrowserHost(launch as unknown as () => Promise<Browser>);
    await host.warm();
    await host.close();
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("should leave a failed launch to the next run, which tries again", async () => {
    const browser = new FakeBrowser();
    const launch = vi.fn().mockRejectedValueOnce(new Error("no chromium")).mockResolvedValueOnce(browser);
    const host = createBrowserHost(launch as unknown as () => Promise<Browser>);
    await host.warm();
    expect(host.connected).toBe(false);
    await expect(host.newContext()).resolves.toEqual({ id: "context" });
    expect(host.connected).toBe(true);
  });

  it("should close the browser, and cope with there being none or one that will not close", async () => {
    const none = createBrowserHost(() => Promise.reject(new Error("x")));
    await none.close();
    const browser = new FakeBrowser();
    const host = createBrowserHost(() => Promise.resolve(browser as unknown as Browser));
    await host.warm();
    await host.close();
    expect(browser.closed).toBe(true);
    expect(host.connected).toBe(false);
    const stuck = new FakeBrowser();
    stuck.close = vi.fn(() => Promise.reject(new Error("gone")));
    const other = createBrowserHost(() => Promise.resolve(stuck as unknown as Browser));
    await other.warm();
    await expect(other.close()).resolves.toBeUndefined();
  });
});
