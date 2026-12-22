// src/printing/receiptPrinter.ts
import { EscPos } from "./escpos.js";
import type { PrinterConfig } from "./printerConfig.js";

export interface TestReceiptOptions { connectionSuccess: boolean; }

export function buildTestReceipt(p: PrinterConfig, o: TestReceiptOptions): Buffer {
  const w = p.charsPerLine;
  const e = new EscPos();

  e.codePage(0);
  e.lineSpacing(30);

  // --- HEADER ---
  e.alignCenter();
  e.boldOn().doubleOn();
  e.line("LENIENT PRINT");
  e.doubleOff().boldOff();
  e.line("BY NOTIONTECH");
  e.separator(w, "=");
  e.feed(1);

  // --- TITLE ---
  e.boldOn();
  e.line("PRINTER CONNECTION TEST");
  e.boldOff();
  e.feed(1);

  // --- HARDWARE INFO ---
  e.alignLeft();
  e.row("Printer IP:", p.ip, w);
  e.row("Port:", String(p.port), w);
  e.row("Protocol:", "ESC/POS", w);
  e.row("Station:", p.station.toUpperCase(), w);
  e.feed(1);

  e.separator(w, "-");
  e.feed(1);

  // --- STATUS ---
  e.alignCenter();
  if (o.connectionSuccess) {
    e.boldOn().doubleOn();
    e.line("Connection: SUCCESS");
    e.doubleOff().boldOff();
    e.feed(1);
    e.line("TEST PRINT SUCCESSFUL");
  } else {
    e.boldOn();
    e.line("Connection: FAILED");
    e.boldOff();
    e.line("Check network / printer power");
  }

  e.feed(1);
  e.separator(w, "=");
  e.line("Powered by NotionTech");

  // --- FOOTER & AUTO-CUT ---
  e.feed(5);
  e.cut();

  return e.build();
}

// ------------------------------------------------------------------
// POS RECEIPT
// ------------------------------------------------------------------

export interface PosReceiptPayload {
  orderNumber?: string;
  tableLabel?: string;
  tableNumber?: string;
  cashierName?: string;
  customerName?: string;
  businessName?: string;
  /** Business logo URL — fetched and cached by the worker */
  businessLogoUrl?: string;
  items?: Array<{
    name: string;
    quantity: number;
    price?: number;
    unit_price?: number;
    total?: number;
    total_price?: number;
  }>;
  subtotal?: number;
  discount?: number;
  tax?: number;
  serviceCharge?: number;
  total?: number;
  paymentMethod?: string;
  amountPaid?: number;
  change?: number;
  currency?: string;
  /** Pre-rendered 1-bit logo bitmap (set by worker before calling buildPosReceipt) */
  logoRaster?: {
    data: Buffer;        // MSB-first 1-bit packed, 1 = black
    width: number;       // dots (e.g. 384 for 58mm, 576 for 80mm)
    height: number;      // dots
  };
}

function money(n: number | undefined | null): string {
  const v = Number(n ?? 0);
  return v.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** Center a string with proper visual width. Handles double-width chars. */
function center(e: EscPos, s: string, w: number, double = false): void {
  const visual = double ? Math.floor(w / 2) : w;
  const t = s.length > visual ? s.slice(0, visual) : s;
  const pad = Math.max(0, Math.floor((visual - t.length) / 2));
  e.alignLeft();
  e.line(" ".repeat(pad) + t);
}

export function buildPosReceipt(p: PrinterConfig, payload: PosReceiptPayload): Buffer {
  const w = p.charsPerLine;
  const e = new EscPos();

  e.codePage(0);
  e.lineSpacing(30);

  const businessName = (payload.businessName || "LENIENT POS").toUpperCase();
  const orderNo = payload.orderNumber || "N/A";
  const table = payload.tableLabel || payload.tableNumber || "";
  const cashier = payload.cashierName || "";
  const now = new Date();
  const dateStr = now.toLocaleDateString();
  const timeStr = now.toLocaleTimeString();

  // --- LOGO ---
  if (payload.logoRaster) {
    e.alignCenter();
    e.raster(payload.logoRaster.data, payload.logoRaster.width, payload.logoRaster.height);
    e.feed(1);
  }

  // --- HEADER ---
  e.alignCenter();
  e.boldOn().doubleOn();
  center(e, businessName, w, true);
  e.doubleOff().boldOff();
  e.alignCenter();
  e.line("RECEIPT");
  e.separator(w, "=");
  e.feed(1);

  // --- ORDER META ---
  e.alignLeft();
  e.row("Order #:", orderNo, w);
  if (table) e.row("Table:", table, w);
  if (cashier) e.row("Cashier:", cashier, w);
  e.row("Date:", dateStr + " " + timeStr, w);
  e.feed(1);
  e.separator(w, "-");
  e.feed(1);

  // --- ITEMS ---
  const items = payload.items || [];
  for (const item of items) {
    const unitPrice = Number(item.unit_price ?? item.price ?? 0);
    const totalPrice = Number(item.total_price ?? item.total ?? (unitPrice * item.quantity));
    e.line(item.quantity + "x " + item.name);
    e.row("   " + money(unitPrice) + " each", money(totalPrice), w);
  }
  e.feed(1);
  e.separator(w, "-");

  // --- TOTALS ---
  const subtotal = Number(payload.subtotal ?? 0);
  const discount = Number(payload.discount ?? 0);
  const tax = Number(payload.tax ?? 0);
  const service = Number(payload.serviceCharge ?? 0);
  const total = Number(payload.total ?? 0);

  if (subtotal) e.row("Subtotal:", money(subtotal), w);
  if (discount > 0) e.row("Discount:", "-" + money(discount), w);
  if (tax) e.row("Tax:", money(tax), w);
  if (service) e.row("Service:", money(service), w);

  e.boldOn();
  e.row("TOTAL:", money(total), w);
  e.boldOff();

  // --- PAYMENT ---
  if (payload.paymentMethod) {
    e.feed(1);
    e.separator(w, "-");
    e.row("Payment:", String(payload.paymentMethod).toUpperCase(), w);
    if (payload.amountPaid !== undefined) {
      e.row("Amount Paid:", money(payload.amountPaid), w);
    }
    if (payload.change !== undefined && payload.change > 0) {
      e.row("Change:", money(payload.change), w);
    }
  }

  // --- FOOTER ---
  e.feed(1);
  e.separator(w, "=");
  e.alignCenter();
  e.line("Thank you for your business!");
  e.line("Powered by NotionTech");

  // --- FEED & AUTO-CUT ---
  e.feed(5);
  e.cut();

  return e.build();
}