// src/printing/discovery.ts

import * as net from "node:net";
import * as os from "node:os";
import { logger } from "../monitoring/logger.js";

const DEFAULT_PORT = 9100;
const DEFAULT_TIMEOUT_MS = 200;
const DEFAULT_CONCURRENCY = 50;
const MAX_HOSTS_PER_INTERFACE = 1024;

export interface DiscoveredPrinter {
  ip: string;
  port: number;
  interfaceName: string;
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// NETWORK INTERFACE HELPERS
// ---------------------------------------------------------------------------

interface InterfaceSubnet {
  interfaceName: string;
  localIp: string;
  subnet: string; // e.g. "10.153.160.7/24"
  hostsToProbe: string[];
}

/**
 * Convert an IPv4 address + netmask to a CIDR suffix (0-32).
 */
function maskToCidr(netmask: string): number {
  return netmask
    .split(".")
    .map((o) => Number(o).toString(2).padStart(8, "0"))
    .join("")
    .split("")
    .filter((b) => b === "1").length;
}

/**
 * Given an IPv4 address (decimal) and a CIDR suffix, return the list of
 * probe-able host addresses (excluding network and broadcast).
 */
function hostsInSubnet(ipStr: string, cidr: number): string[] {
  const parts = ipStr.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p) || p < 0 || p > 255)) {
    return [];
  }
  const ipInt = ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
  const mask = cidr === 0 ? 0 : (~((1 << (32 - cidr)) - 1)) >>> 0;
  const network = (ipInt & mask) >>> 0;
  const broadcast = (network + (cidr === 0 ? 0xffffffff : (1 << (32 - cidr)) - 1)) >>> 0;

  const totalHosts = cidr === 0 ? 0xffffffff : broadcast - network - 1;
  if (totalHosts <= 0) return [];

  const hosts: string[] = [];
  const start = network + 1;
  const end = broadcast - 1;

  // Cap — if the subnet is huge (e.g. /16), scan only the /24 around localIp
  let rangeStart = start;
  let rangeEnd = end;

  if (totalHosts > MAX_HOSTS_PER_INTERFACE) {
    // Shrink to the /24 that contains localIp
    const localParts = ipStr.split(".").map(Number);
    const localClassC = ((localParts[0] << 16) + (localParts[1] << 8) + localParts[2]) << 8;
    rangeStart = (localClassC | 1) >>> 0;
    rangeEnd = (localClassC | 254) >>> 0;
  }

  for (let h = rangeStart; h <= rangeEnd; h++) {
    const a = (h >>> 24) & 0xff;
    const b = (h >>> 16) & 0xff;
    const c = (h >>> 8) & 0xff;
    const d = h & 0xff;
    hosts.push(`${a}.${b}.${c}.${d}`);
  }
  return hosts;
}

/**
 * Enumerate all IPv4 interfaces that are up and have a non-loopback address,
 * with their probe-able host lists. Skips loopback (127.x), link-local
 * (169.254.x), and interfaces without an IPv4 address.
 */
export function getLocalSubnets(): InterfaceSubnet[] {
  const ifaces = os.networkInterfaces();
  const out: InterfaceSubnet[] = [];

  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== "IPv4") continue;
      if (addr.internal) continue; // loopback
      const ip = addr.address;
      if (ip.startsWith("127.") || ip.startsWith("169.254.")) continue;

      const cidr = maskToCidr(addr.netmask);
      const hosts = hostsInSubnet(ip, cidr);
      if (hosts.length === 0) continue;

      out.push({
        interfaceName: name,
        localIp: ip,
        subnet: `${ip}/${cidr}`,
        hostsToProbe: hosts.filter((h) => h !== ip), // skip our own IP
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// TCP PROBE
// ---------------------------------------------------------------------------

/**
 * Try to TCP-connect to ip:port with a timeout. Returns the latency in ms on
 * success, or null on failure/timeout.
 */
function probeTcp(ip: string, port: number, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = new net.Socket();
    let settled = false;

    const finish = (result: number | null) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => {
      const latencyMs = Date.now() - start;
      finish(latencyMs);
    });
    socket.once("timeout", () => finish(null));
    socket.once("error", () => finish(null));

    try {
      socket.connect(port, ip);
    } catch {
      finish(null);
    }
  });
}

// ---------------------------------------------------------------------------
// CONCURRENCY-LIMITED MAP
// ---------------------------------------------------------------------------

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function runner(): Promise<void> {
    while (true) {
      const i = nextIndex++;
      if (i >= items.length) return;
      results[i] = await worker(items[i]);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, runner);
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------------------
// PUBLIC API
// ---------------------------------------------------------------------------

export interface DiscoveryOptions {
  port?: number;
  timeoutMs?: number;
  concurrency?: number;
  /** Optional — restrict scan to a single subnet (CIDR, e.g. "192.168.100.0/24"). */
  subnetOverride?: string;
}

export interface DiscoveryResult {
  scannedSubnets: string[];
  candidates: DiscoveredPrinter[];
  durationMs: number;
}

/**
 * Scan the local network(s) for hosts with port 9100 (or `opts.port`) open.
 * These are almost always raw ESC/POS printers.
 *
 * Scans every active IPv4 interface subnet — so if the PC has a printer on
 * Ethernet (192.168.100.x) and the office LAN on Ethernet 2 (10.153.160.x),
 * both are scanned.
 *
 * Caps:
 *   - 1024 hosts per interface (shrinks to the local /24 if bigger)
 *   - 50 concurrent probes
 *   - 200 ms TCP timeout
 *
 * Never touches loopback, link-local, or private-network-only checks — the
 * scan is scoped to the machine's own interfaces.
 */
export async function discoverPrintersOnLan(
  opts: DiscoveryOptions = {}
): Promise<DiscoveryResult> {
  const port = opts.port ?? DEFAULT_PORT;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const concurrency = opts.concurrency ?? DEFAULT_CONCURRENCY;

  const startTime = Date.now();
  let subnets = getLocalSubnets();

  if (opts.subnetOverride) {
    // Optional override — parse "a.b.c.d/24" and build hosts
    const [ip, cidrStr] = opts.subnetOverride.split("/");
    const cidr = Number(cidrStr);
    if (ip && Number.isFinite(cidr)) {
      const hosts = hostsInSubnet(ip, cidr);
      subnets = [
        {
          interfaceName: "manual",
          localIp: ip,
          subnet: opts.subnetOverride,
          hostsToProbe: hosts,
        },
      ];
    }
  }

  if (subnets.length === 0) {
    logger.warn("discovery", "No active IPv4 interfaces to scan");
    return { scannedSubnets: [], candidates: [], durationMs: Date.now() - startTime };
  }

  logger.info(
    "discovery",
    `Scanning ${subnets.length} subnet(s): ${subnets
      .map((s) => `${s.subnet} (${s.hostsToProbe.length} hosts)`)
      .join(", ")}`
  );

  const candidates: DiscoveredPrinter[] = [];

  // Scan each subnet sequentially, but probe hosts within a subnet concurrently.
  // Sequential per-subnet keeps the log readable; concurrency inside keeps
  // the scan fast.
  for (const subnet of subnets) {
    const hosts = subnet.hostsToProbe;
    if (hosts.length === 0) continue;

    const results = await mapWithConcurrency(hosts, concurrency, async (ip) => {
      const latency = await probeTcp(ip, port, timeoutMs);
      return latency === null ? null : { ip, latency };
    });

    for (const r of results) {
      if (r) {
        candidates.push({
          ip: r.ip,
          port,
          interfaceName: subnet.interfaceName,
          latencyMs: r.latency,
        });
      }
    }
  }

  const durationMs = Date.now() - startTime;
  logger.info(
    "discovery",
    `Scan complete — ${candidates.length} candidate(s) in ${durationMs} ms`
  );

  return {
    scannedSubnets: subnets.map((s) => s.subnet),
    candidates,
    durationMs,
  };
}