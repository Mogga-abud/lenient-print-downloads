import { EscPos } from "./escpos.js";
import type { PrinterConfig } from "./printerConfig.js";

export interface KotItem {
  name: string;
  quantity: number;
  modifiers?: string[];
}

export interface KotData {
  orderNumber: string;
  tableNumber: string;
  waiterName: string;
  items: KotItem[];
  time?: Date;
}

export function buildKot(printer: PrinterConfig, data: KotData): Buffer {
  const w = printer.charsPerLine;
  const e = new EscPos();
  const timeString = (data.time || new Date()).toLocaleTimeString("en-GB");

  e.codePage(0);
  e.lineSpacing(30);

  // Header
  e.alignCenter();
  e.boldOn().doubleOn().line("KITCHEN ORDER").doubleOff().boldOff();
  e.line("Lenient Print / NotionTech");
  e.separator(w, "=");
  e.feed(1);

  // Order Details
  e.alignLeft();
  e.row("Order:", data.orderNumber, w);
  e.row("Table:", data.tableNumber, w);
  e.row("Waiter:", data.waiterName, w);
  e.row("Time:", timeString, w);
  e.separator(w, "-");
  e.feed(1);

  // Items
  e.boldOn();
  e.row("Qty", "Item", w);
  e.boldOff();
  e.feed(1);

  for (const item of data.items) {
    e.boldOn();
    e.line(item.quantity + " x " + item.name);
    e.boldOff();
    if (item.modifiers && item.modifiers.length > 0) {
      for (const mod of item.modifiers) {
        e.line("   * " + mod);
      }
    }
    e.feed(1);
  }

  // Footer
  e.separator(w, "=");
  e.alignCenter();
  e.line("END OF KOT");
  e.cut();
  e.feed(2);

  return e.build();
}
