/**
 * Lenient Print network diagnostic.
 * Runs a sequence of checks and prints actionable guidance.
 */
import * as os from "node:os";
import * as net from "node:net";
import { execSync } from "node:child_process";
import { settings } from "../src/config/settings.js";
import { checkTcpReachable } from "../src/printing/networkPrinter.js";

const TARGET_IP = settings.printer.ip;
const TARGET_PORT = settings.printer.port;

function line(c = "-", n = 60) { console.log(c.repeat(n)); }
function hdr(t: string) { console.log(); line("="); console.log("  " + t); line("="); }

function tryExec(cmd: string): string {
  try { return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return ""; }
}

async function main() {
  console.log("Lenient Print - Network Diagnostic");
  console.log(`Target: ${TARGET_IP}:${TARGET_PORT}`);
  console.log(`Laptop hostname: ${os.hostname()}`);

  hdr("1. Local IPv4 addresses");
  const ifs = os.networkInterfaces();
  const locals: { name: string; addr: string; mask: string }[] = [];
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) {
        locals.push({ name, addr: a.address, mask: a.netmask });
        console.log(`  ${name.padEnd(30)} ${a.address.padEnd(16)} mask ${a.netmask}`);
      }
    }
  }
  if (locals.length === 0) {
    console.log("  NO external IPv4 addresses found - laptop may be offline.");
  }

  hdr("2. Subnet match check");
  const tParts = TARGET_IP.split(".").map(Number);
  let sameSubnet = false;
  for (const l of locals) {
    const mParts = l.mask.split(".").map(Number);
    const aParts = l.addr.split(".").map(Number);
    const inSub = tParts.every((t, i) => (t & mParts[i]) === (aParts[i] & mParts[i]));
    const isApipa = l.addr.startsWith("169.254.");
    console.log(`  ${l.name}: ${l.addr}/${l.mask} -> ${inSub ? "MATCHES target subnet" : "different subnet"}${isApipa ? " (APIPA - no DHCP lease)" : ""}`);
    if (inSub) sameSubnet = true;
  }
  if (!sameSubnet) {
    console.log();
    console.log("  PROBLEM: No local adapter is on the same subnet as the printer.");
    console.log("  FIX:");
    console.log("    - Physically connect the printer to a switch reachable from this laptop, OR");
    console.log("    - Add a secondary IP on the correct adapter:");
    console.log("        New-NetIPAddress -InterfaceAlias \"<adapter>\" -IPAddress 192.168.100.10 -PrefixLength 24");
    console.log("    - Re-run this diagnostic.");
  }

  hdr("3. ARP / neighbor table");
  const arp = tryExec(`arp -a ${TARGET_IP}`);
  console.log(arp || "  (no ARP entry - printer has never been contacted on any local segment)");

  hdr("4. Route lookup");
  const route = tryExec(`powershell -NoProfile -Command "Find-NetRoute -RemoteIPAddress ${TARGET_IP} | Select-Object IPAddress,InterfaceAlias,NextHop | Format-Table -AutoSize | Out-String"`);
  console.log(route || "  (route lookup failed)");

  hdr("5. TCP connect test");
  for (const t of [1000, 3000, 5000]) {
    const ok = await checkTcpReachable(TARGET_IP, TARGET_PORT, t);
    console.log(`  timeout ${t}ms -> ${ok ? "OPEN" : "NO RESPONSE"}`);
    if (ok) break;
  }

  hdr("6. Raw printer port probe (send a status byte, expect no reply)");
  await new Promise<void>((resolve) => {
    const s = new net.Socket();
    s.setTimeout(2000);
    s.once("connect", () => { console.log("  socket connected"); s.destroy(); resolve(); });
    s.once("timeout", () => { console.log("  socket timeout"); s.destroy(); resolve(); });
    s.once("error", (e) => { console.log(`  socket error: ${e.message}`); resolve(); });
    s.connect(TARGET_PORT, TARGET_IP);
  });

  hdr("7. Verdict");
  const finalOk = await checkTcpReachable(TARGET_IP, TARGET_PORT, 3000);
  if (finalOk) {
    console.log("  PRINTER REACHABLE. Run: npm run test:print");
    process.exitCode = 0;
  } else {
    console.log("  PRINTER NOT REACHABLE.");
    console.log("");
    console.log("  Highest-probability causes (ordered):");
    console.log("    1. Printer cable is not on a switch reachable from this laptop.");
    console.log("    2. Laptop has no adapter with an IP in the printer's subnet.");
    console.log("    3. Printer is powered off or its Ethernet port is disconnected.");
    console.log("    4. Printer's IP is no longer 192.168.100.200 (config reset?).");
    console.log("");
    console.log("  Do not proceed with code changes. Fix the network first.");
    process.exitCode = 1;
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });