// src/printing/logo.ts
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import sharp from "sharp";

export interface LogoRaster {
  data: Buffer;
  width: number;
  height: number;
}

const CACHE_DIR = path.join(process.cwd(), "data", "logo-cache");
const memCache = new Map<string, LogoRaster>();

function cacheKey(url: string, targetWidthPx: number): string {
  return crypto.createHash("sha1").update(`${url}|${targetWidthPx}`).digest("hex").slice(0, 16);
}

/**
 * Download an image from a URL and convert to a 1-bit ESC/POS raster.
 * Caches in memory and on disk (data/logo-cache/).
 */
export async function loadLogoRasterFromUrl(
  url: string,
  targetWidthPx: number
): Promise<LogoRaster | null> {
  if (!url) return null;

  const key = cacheKey(url, targetWidthPx);
  if (memCache.has(key)) return memCache.get(key)!;

  if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cacheFile = path.join(CACHE_DIR, `${key}.bin`);

  if (fs.existsSync(cacheFile)) {
    try {
      const raw = fs.readFileSync(cacheFile);
      // layout: [4 bytes width][4 bytes height][data...]
      const width = raw.readUInt32BE(0);
      const height = raw.readUInt32BE(4);
      const data = raw.subarray(8);
      const raster: LogoRaster = { data, width, height };
      memCache.set(key, raster);
      return raster;
    } catch (e) {
      // fall through to re-download
    }
  }

  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());

    const { data, info } = await sharp(buf)
      .resize({ width: targetWidthPx, withoutEnlargement: true })
      .greyscale()
      .threshold(160)
      .raw()
      .toBuffer({ resolveWithObject: true });

    const width = info.width;
    const height = info.height;
    const widthBytes = Math.ceil(width / 8);
    const packed = Buffer.alloc(widthBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (data[idx] < 128) {
          const byteIdx = y * widthBytes + (x >> 3);
          const bit = 0x80 >> (x & 7);
          packed[byteIdx] |= bit;
        }
      }
    }

    const raster: LogoRaster = { data: packed, width, height };
    memCache.set(key, raster);

    // write cache file
    const header = Buffer.alloc(8);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    fs.writeFileSync(cacheFile, Buffer.concat([header, packed]));

    return raster;
  } catch (e) {
    return null;
  }
}

/** Convert a local image file to a raster (fallback when no URL is provided). */
export async function loadLogoRasterFile(
  filePath: string,
  targetWidthPx: number
): Promise<LogoRaster> {
  const { data, info } = await sharp(filePath)
    .resize({ width: targetWidthPx, withoutEnlargement: true })
    .greyscale()
    .threshold(160)
    .raw()
    .toBuffer({ resolveWithObject: true });
  // ... same packing as above
  const width = info.width;
  const height = info.height;
  const widthBytes = Math.ceil(width / 8);
  const packed = Buffer.alloc(widthBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (data[idx] < 128) {
        const byteIdx = y * widthBytes + (x >> 3);
        const bit = 0x80 >> (x & 7);
        packed[byteIdx] |= bit;
      }
    }
  }
  return { data: packed, width, height };
}