import { getDefaultPrinter } from "../src/printing/printerConfig.js";
import { checkTcpReachable, transmit } from "../src/printing/networkPrinter.js";
import { buildTestReceipt } from "../src/printing/receiptPrinter.js";
import { logger } from "../src/monitoring/logger.js";

(async () => {
  const p = getDefaultPrinter();
  logger.info("test", "Probing " + p.ip + ":" + p.port + " ...");
  if (!(await checkTcpReachable(p.ip, p.port, 3000))) {
    logger.error("test", "Unreachable - run npm run diagnose");
    process.exitCode = 1;
    return;
  }
  logger.info("test", "TCP reachable");
  const receipt = buildTestReceipt(p, { connectionSuccess: true });
  logger.info("test", "Receipt payload: " + receipt.length + " bytes");
  const r = await transmit(p, receipt);
  logger.info("test", "Transmit result", r);
  process.exitCode = r.connected && r.bytesWritten === receipt.length ? 0 : 1;
})();
