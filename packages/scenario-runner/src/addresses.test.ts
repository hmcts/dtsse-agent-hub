import { describe, expect, it, vi } from "vitest";
import { allowPrivateTargets, createAddressGuard, isPrivateAddress } from "./addresses.ts";

describe("isPrivateAddress", () => {
  it.each([
    "10.1.2.3",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "168.63.129.16",
    "::1",
    "fd00::1",
    "fe80::1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "not an ip"
  ])("should treat %s as private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["20.0.0.1", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"])("should treat %s as public", (address) => {
    expect(isPrivateAddress(address)).toBe(false);
  });
});

describe("allowPrivateTargets", () => {
  it("should be on only when the variable is exactly true", () => {
    expect(allowPrivateTargets({ SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" })).toBe(true);
    expect(allowPrivateTargets({ SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "1" })).toBe(false);
    expect(allowPrivateTargets({})).toBe(false);
  });
});

describe("createAddressGuard", () => {
  it("should clear a name whose every address is public, resolving each host once", async () => {
    const resolve = vi.fn().mockResolvedValue(["20.0.0.1", "2606:4700::1111"]);
    const guard = createAddressGuard({ env: {}, resolve });
    await expect(guard("https://a.test/x")).resolves.toBeUndefined();
    await expect(guard("https://A.test./y")).resolves.toBeUndefined();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("should refuse a name with any private address, or none", async () => {
    await expect(createAddressGuard({ env: {}, resolve: () => Promise.resolve(["20.0.0.1", "10.0.0.1"]) })("https://a.test/")).rejects.toThrow(
      "a.test is not on the public internet"
    );
    await expect(createAddressGuard({ env: {}, resolve: () => Promise.resolve([]) })("https://a.test/")).rejects.toThrow("not on the public internet");
    await expect(createAddressGuard({ env: {}, resolve: () => Promise.reject(new Error("ENOTFOUND")) })("https://a.test/")).rejects.toThrow(
      "not on the public internet"
    );
  });

  it("should judge an IP literal as written, without resolving", async () => {
    const resolve = vi.fn();
    const guard = createAddressGuard({ env: {}, resolve });
    await expect(guard("http://169.254.169.254/latest")).rejects.toThrow("169.254.169.254 is not on the public internet");
    await expect(guard("http://[::1]:3000/")).rejects.toThrow("::1 is not on the public internet");
    await expect(guard("http://8.8.8.8/")).resolves.toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("should resolve with the system resolver when none is given", async () => {
    await expect(createAddressGuard({ env: {} })("http://localhost/")).rejects.toThrow("localhost is not on the public internet");
  });

  it("should clear everything when private targets are allowed", async () => {
    const resolve = vi.fn();
    await expect(createAddressGuard({ env: { SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS: "true" }, resolve })("http://127.0.0.1/")).resolves.toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });
});
