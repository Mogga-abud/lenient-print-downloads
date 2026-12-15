export interface PrinterConfig {
  ip: string;
  port: number;
  timeoutMs: number;
  name: string;
  paperWidthMm: number;
  charsPerLine: number;
  station: string;
}

// You can keep whatever default test printer config you had here, e.g.:
export const DEFAULT_TEST_PRINTER: PrinterConfig = {
  ip: "192.168.100.200",
  port: 9100,
  timeoutMs: 10000,
  name: "Cashier Printer",
  paperWidthMm: 58,
  charsPerLine: 48,
  station: "cashier"
};