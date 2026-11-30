import { promises as dns } from "node:dns";
import { BlockList, isIP } from "node:net";

/**
 * The addresses a run may connect to. A run loads pages a link's owner chose, from inside the cluster, so every hop
 * must resolve to the public internet: a name the origin allowlist accepts can still point at the cluster, the node
 * or the cloud's metadata service. The ranges are those of the hub's `feedback/targets.ts`, which this package
 * cannot import.
 */

function privateRanges(): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.0.2.0", 24],
    ["192.88.99.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["198.51.100.0", 24],
    ["203.0.113.0", 24],
    ["224.0.0.0", 4],
    ["240.0.0.0", 4]
  ] as const) {
    list.addSubnet(network, prefix, "ipv4");
  }
  list.addAddress("168.63.129.16", "ipv4");
  for (const [network, prefix] of [
    ["::", 96],
    ["::1", 128],
    ["64:ff9b::", 96],
    ["64:ff9b:1::", 48],
    ["100::", 64],
    ["2001::", 23],
    ["2001:db8::", 32],
    ["2002::", 16],
    ["fc00::", 7],
    ["fe80::", 10],
    ["fec0::", 10],
    ["ff00::", 8]
  ] as const) {
    list.addSubnet(network, prefix, "ipv6");
  }
  return list;
}

const PRIVATE = privateRanges();

/** Whether an IP address is outside the public internet; an IPv4-mapped IPv6 address is judged as the IPv4 address it carries. */
export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(address);
  if (mapped !== null) {
    const high = Number.parseInt(mapped[2] ?? "0", 16);
    const low = Number.parseInt(mapped[3] ?? "0", 16);
    return isPrivateAddress(mapped[1] ?? [high >> 8, high & 255, low >> 8, low & 255].join("."));
  }
  const family = isIP(address);
  return family === 0 || PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

export type Resolver = (hostname: string) => Promise<string[]>;

const systemResolver: Resolver = async (hostname) => (await dns.lookup(hostname, { all: true })).map(({ address }) => address);

export interface AddressGuardOptions {
  env?: NodeJS.ProcessEnv;
  resolve?: Resolver;
}

/**
 * `SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS=true`, for trying a prototype on the developer's own machine. The
 * runner-side twin of the hub's `FEEDBACK_ALLOW_PRIVATE_TARGETS`.
 */
export function allowPrivateTargets(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SCENARIO_RUNNER_ALLOW_PRIVATE_TARGETS === "true";
}

/**
 * A check, for one run, that a URL's host is on the public internet: an IP literal as written, a name by every
 * address it resolves to. Each host is resolved once per run. Rejects with why the URL is refused.
 */
export function createAddressGuard(options: AddressGuardOptions = {}): (url: string) => Promise<void> {
  if (allowPrivateTargets(options.env)) {
    return async () => undefined;
  }
  const resolve = options.resolve ?? systemResolver;
  const verdicts = new Map<string, Promise<void>>();

  async function judge(hostname: string): Promise<void> {
    const addresses = isIP(hostname) === 0 ? await resolve(hostname).catch(() => []) : [hostname];
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      throw new Error(`${hostname} is not on the public internet`);
    }
  }

  return async (url) => {
    const hostname = new URL(url).hostname
      .replace(/^\[(.*)\]$/, "$1")
      .replace(/\.$/, "")
      .toLowerCase();
    let verdict = verdicts.get(hostname);
    if (verdict === undefined) {
      verdict = judge(hostname);
      verdicts.set(hostname, verdict);
    }
    await verdict;
  };
}
