import { settings } from "../src/config/settings.js";
import { checkTcpReachable } from "../src/printing/networkPrinter.js";
import { logger } from "../src/monitoring/logger.js";
(async () => {
  const { ip, port } = settings.printer;
  logger.info("test", `Probing ${ip}:${port} ...`);
  const ok = await checkTcpReachable(ip, port, 3000);
  if (ok) { logger.info("test", "REACHABLE"); process.exitCode = 0; }
  else { logger.error("test", "UNREACHABLE - run `npm run diagnose`"); process.exitCode = 1; }
})();