// src/printing/escpos.ts

export const ESC = 0x1b, GS = 0x1d, LF = 0x0a;

export class EscPos {
  private chunks: Buffer[] = [];
  private push(b: number[] | Buffer): this { this.chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); return this; }
  raw(b: number[] | Buffer): this { return this.push(b); }
  alignLeft(): this   { return this.push([ESC, 0x61, 0]); }
  alignCenter(): this { return this.push([ESC, 0x61, 1]); }
  alignRight(): this  { return this.push([ESC, 0x61, 2]); }
  boldOn(): this      { return this.push([ESC, 0x45, 1]); }
  boldOff(): this     { return this.push([ESC, 0x45, 0]); }
  doubleOn(): this    { return this.push([GS, 0x21, 0x11]); }
  doubleOff(): this   { return this.push([GS, 0x21, 0x00]); }
  lineSpacing(n: number): this { return this.push([ESC, 0x33, Math.max(0, Math.min(255, n))]); }
  feed(n = 1): this   { return this.push(new Array(Math.max(1, n)).fill(LF)); }
  codePage(n: number): this { return this.push([ESC, 0x74, n & 0xff]); }
  cut(full = false): this { return this.push([GS, 0x56, full ? 0x00 : 0x01]); }
  beep(t = 1, d = 3): this { return this.push([ESC, 0x42, Math.max(1, Math.min(9, t)), Math.max(1, Math.min(9, d))]); }
  cashDrawer(pin: 0 | 1 = 0): this { return this.push([ESC, 0x70, pin, 0x19, 0xfa]); }
  text(s: string): this {
    if (!s) return this;
    return this.push(Buffer.from(s.replace(/[^\x20-\x7e\r\n\t]/g, "?"), "ascii"));
  }
  line(s = ""): this { return this.text(s).feed(1); }

  /** Center a line within `w` columns (visual columns). */
  centerLine(s: string, w: number): this {
    const t = s.length > w ? s.slice(0, w) : s;
    const pad = Math.max(0, Math.floor((w - t.length) / 2));
    return this.line(" ".repeat(pad) + t);
  }

  /** Label left, value right, padded to `w` columns. */
  row(label: string, value: string, w: number): this {
    const gap = Math.max(1, w - label.length - value.length);
    return this.line(label + " ".repeat(gap) + value);
  }

  /** Full-width separator line. */
  separator(w: number, c = "-"): this { return this.line(c.repeat(w)); }

  /**
   * Print a 1-bit monochrome raster bitmap using ESC/POS `GS v 0`.
   * `bitmap` is widthBytes * height, MSB-first, 1 = black.
   * `dotsWidth` = bitmap width in pixels (must be multiple of 8, <= 576 for 80mm @ 203dpi).
   */
  raster(bitmap: Buffer, dotsWidth: number, dotsHeight: number): this {
    const widthBytes = Math.ceil(dotsWidth / 8);
    const xL = widthBytes & 0xff;
    const xH = (widthBytes >> 8) & 0xff;
    const yL = dotsHeight & 0xff;
    const yH = (dotsHeight >> 8) & 0xff;
    // GS v 0 m xL xH yL yH <data>
    this.push([GS, 0x76, 0x30, 0x00, xL, xH, yL, yH]);
    this.push(bitmap);
    return this;
  }

  build(): Buffer { return Buffer.concat(this.chunks); }
}