import { lookup } from "node:dns/promises";
import { Agent as HttpsAgent } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import nodeFetch, { type Response as NodeFetchResponse } from "node-fetch";
import { SocksProxyAgent } from "socks-proxy-agent";

/**
 * Special-purpose ranges from the IANA IPv4/IPv6 registries that must never be
 * reachable from the webpage tool: loopback, private, link-local, CGNAT,
 * benchmarking, documentation, multicast, reserved, and IPv6 transition
 * prefixes that can embed an arbitrary (possibly private) IPv4 address.
 */
const NON_PUBLIC_SUBNETS: ReadonlyArray<[string, number, "ipv4" | "ipv6"]> = [
  ["0.0.0.0", 8, "ipv4"],
  ["10.0.0.0", 8, "ipv4"],
  ["100.64.0.0", 10, "ipv4"],
  ["127.0.0.0", 8, "ipv4"],
  ["169.254.0.0", 16, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.0.0.0", 24, "ipv4"],
  ["192.0.2.0", 24, "ipv4"],
  ["192.88.99.0", 24, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["198.18.0.0", 15, "ipv4"],
  ["198.51.100.0", 24, "ipv4"],
  ["203.0.113.0", 24, "ipv4"],
  ["224.0.0.0", 4, "ipv4"],
  ["240.0.0.0", 4, "ipv4"],
  ["::", 96, "ipv6"],
  ["::ffff:0:0", 96, "ipv6"],
  ["64:ff9b::", 96, "ipv6"],
  ["64:ff9b:1::", 48, "ipv6"],
  ["100::", 64, "ipv6"],
  ["2001::", 23, "ipv6"],
  ["2001:db8::", 32, "ipv6"],
  ["2002::", 16, "ipv6"],
  ["3fff::", 20, "ipv6"],
  ["5f00::", 16, "ipv6"],
  ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"],
  ["fec0::", 10, "ipv6"],
  ["ff00::", 8, "ipv6"]
];

// One list per family: BlockList matches IPv4 addresses against IPv6 rules via
// their IPv4-mapped form, so a shared list would let ::ffff:0:0/96 block every
// IPv4 address.
const nonPublicAddresses = (() => {
  const lists = { ipv4: new BlockList(), ipv6: new BlockList() };
  for (const [network, prefix, type] of NON_PUBLIC_SUBNETS) {
    lists[type].addSubnet(network, prefix, type);
  }
  return lists;
})();

/**
 * Returns false for IP literals inside a non-public range. Hostnames that are
 * not IP literals return true here; they are checked after DNS resolution.
 */
export function isPublicIpAddress(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  const version = isIP(normalized);
  if (version === 0) return true;
  const type = version === 4 ? "ipv4" : "ipv6";
  return !nonPublicAddresses[type].check(normalized, type);
}

export function normalizePublicWebUrl(value: string): string {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (url.protocol !== "https:") {
    throw new Error("网页读取仅支持 HTTPS URL");
  }
  if (url.username || url.password) {
    throw new Error("网页 URL 不能包含认证信息");
  }
  if (url.port && url.port !== "443") {
    throw new Error("网页 URL 仅允许标准 HTTPS 端口");
  }
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa") ||
    !isPublicIpAddress(hostname)
  ) {
    throw new Error("网页读取仅允许公开互联网地址");
  }
  url.hash = "";
  return url.toString();
}

export type WebHostResolver = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export const defaultWebHostResolver: WebHostResolver = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

/**
 * DNS lookup used by the socket itself, so the address that is validated is
 * exactly the address that is connected to. A separate pre-check followed by
 * the HTTP client's own resolution would allow DNS rebinding.
 */
export function createPublicWebLookup(
  resolve: WebHostResolver = defaultWebHostResolver
): LookupFunction {
  return ((hostname, options, callback) => {
    const wantsAll =
      typeof options === "object" && options !== null && options.all === true;
    resolve(hostname).then(
      (addresses) => {
        if (
          addresses.length === 0 ||
          addresses.some((address) => !isPublicIpAddress(address.address))
        ) {
          callback(
            Object.assign(new Error("网页域名解析到了非公开网络地址"), {
              code: "ENOTFOUND"
            }),
            ""
          );
          return;
        }
        if (wantsAll) {
          (callback as unknown as (
            error: null,
            addresses: Array<{ address: string; family: number }>
          ) => void)(null, addresses);
          return;
        }
        const [first] = addresses;
        callback(null, first!.address, first!.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, "")
    );
  }) as LookupFunction;
}

/**
 * Agent for webpage reads. With a SOCKS proxy, `socks5h` would let the proxy
 * resolve the hostname unchecked, so resolution is forced client-side through
 * the validating lookup and the proxy only receives the checked IP.
 */
export function createWebpageAgent(
  proxyUrl: string,
  publicLookup: LookupFunction = createPublicWebLookup()
): HttpsAgent | SocksProxyAgent {
  if (!proxyUrl) return new HttpsAgent({ lookup: publicLookup });
  const url = new URL(proxyUrl);
  if (url.protocol === "socks5h:") url.protocol = "socks5:";
  return new SocksProxyAgent(url, { lookup: publicLookup });
}

export async function toWebResponse(
  response: NodeFetchResponse
): Promise<Response> {
  const buffer = await response.arrayBuffer();
  const body =
    buffer.byteLength === 0 ? null : new Uint8Array(buffer);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: Object.fromEntries(response.headers.entries())
  });
}

export function createProxyFetch(proxyUrl: string): typeof fetch {
  const proxyAgent = new SocksProxyAgent(proxyUrl);
  return (async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1]
  ) => {
    // A Request object carries its own method, headers and body; without
    // copying them the proxied call would silently become a bare GET.
    const request =
      typeof input === "string" || input instanceof URL
        ? undefined
        : input;
    const target = request ? request.url : input.toString();
    const fromRequest = request
      ? {
          method: request.method,
          headers: Object.fromEntries(request.headers.entries()),
          ...(request.body ? { body: Buffer.from(await request.arrayBuffer()) } : {}),
          signal: request.signal
        }
      : {};
    const response = await nodeFetch(target, {
      ...fromRequest,
      ...init,
      agent: proxyAgent
    } as Parameters<typeof nodeFetch>[1]);
    return toWebResponse(response);
  }) as typeof fetch;
}
