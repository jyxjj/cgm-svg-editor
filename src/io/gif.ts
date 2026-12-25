import { gifPixelSize } from "../model/geometry";
import type { IllustrationDocument } from "../model/types";
import { exportSvg } from "./svg";

export interface GifExportResult {
  bytes: Uint8Array;
  pixelWidth: number;
  pixelHeight: number;
  ppi: number;
}

export async function exportGif(
  doc: IllustrationDocument,
  ppi = 300,
): Promise<GifExportResult> {
  const size = gifPixelSize(doc.width, doc.height, doc.unit, ppi);
  if (size.width > 65535 || size.height > 65535) {
    throw new Error("GIF logical screen cannot exceed 65535 pixels on a side.");
  }
  const svg = exportSvg(doc);
  const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  let image: HTMLImageElement;
  try {
    image = await loadImage(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D is not available.");
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = doc.background || "#ffffff";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(image, 0, 0, size.width, size.height);
  const pixels = ctx.getImageData(0, 0, size.width, size.height);
  const bytes = encodeGif(pixels.data, size.width, size.height);
  return { bytes, pixelWidth: size.width, pixelHeight: size.height, ppi };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not rasterize SVG for GIF export."));
    img.src = url;
  });
}

/** GIF89a encoder with median-cut palette, no dithering (line art). */
export function encodeGif(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const { palette, indices } = quantize(rgba, width, height, 256);
  const colorBits = Math.max(1, Math.ceil(Math.log2(Math.max(2, palette.length))));
  const tableSize = 1 << colorBits;
  while (palette.length < tableSize) palette.push([0, 0, 0]);

  const out: number[] = [];
  const pushStr = (s: string) => {
    for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  };
  const u16 = (v: number) => {
    out.push(v & 0xff, (v >> 8) & 0xff);
  };

  pushStr("GIF89a");
  u16(width);
  u16(height);
  out.push(0x80 | ((colorBits - 1) & 7));
  out.push(0);
  out.push(0);
  for (const [r, g, b] of palette) out.push(r, g, b);

  out.push(0x2c);
  u16(0);
  u16(0);
  u16(width);
  u16(height);
  out.push(0);

  const minCodeSize = Math.max(2, colorBits);
  out.push(minCodeSize);
  const lzw = lzwEncode(indices, minCodeSize);
  let offset = 0;
  while (offset < lzw.length) {
    const chunk = Math.min(255, lzw.length - offset);
    out.push(chunk);
    for (let i = 0; i < chunk; i++) out.push(lzw[offset + i]);
    offset += chunk;
  }
  out.push(0);
  out.push(0x3b);
  return Uint8Array.from(out);
}

function quantize(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxColors: number,
): { palette: [number, number, number][]; indices: Uint8Array } {
  const counts = new Map<number, number>();
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let colors = [...counts.entries()].map(([key, count]) => ({
    r: (key >> 16) & 255,
    g: (key >> 8) & 255,
    b: key & 255,
    count,
  }));
  if (colors.length > maxColors) colors = medianCut(colors, maxColors);
  const palette: [number, number, number][] = colors.map((c) => [c.r, c.g, c.b]);
  if (!palette.length) palette.push([255, 255, 255]);
  const indices = new Uint8Array(width * height);
  const cache = new Map<number, number>();
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
    let idx = cache.get(key);
    if (idx == null) {
      idx = nearest(palette, rgba[o], rgba[o + 1], rgba[o + 2]);
      cache.set(key, idx);
    }
    indices[i] = idx;
  }
  return { palette, indices };
}

function medianCut(
  colors: { r: number; g: number; b: number; count: number }[],
  maxColors: number,
): { r: number; g: number; b: number; count: number }[] {
  type Box = { colors: typeof colors };
  const boxes: Box[] = [{ colors }];
  while (boxes.length < maxColors) {
    boxes.sort((a, b) => range(b.colors) - range(a.colors));
    const box = boxes.shift();
    if (!box || box.colors.length < 2) {
      if (box) boxes.push(box);
      break;
    }
    const channel = widest(box.colors);
    box.colors.sort((a, b) => a[channel] - b[channel]);
    const mid = Math.floor(box.colors.length / 2);
    boxes.push({ colors: box.colors.slice(0, mid) }, { colors: box.colors.slice(mid) });
  }
  return boxes.map((box) => average(box.colors));
}

function range(colors: { r: number; g: number; b: number }[]): number {
  return Math.max(widestSpan(colors, "r"), widestSpan(colors, "g"), widestSpan(colors, "b"));
}

function widest(colors: { r: number; g: number; b: number }[]): "r" | "g" | "b" {
  const spans: ["r" | "g" | "b", number][] = [
    ["r", widestSpan(colors, "r")],
    ["g", widestSpan(colors, "g")],
    ["b", widestSpan(colors, "b")],
  ];
  spans.sort((a, b) => b[1] - a[1]);
  return spans[0][0];
}

function widestSpan(colors: { r: number; g: number; b: number }[], ch: "r" | "g" | "b"): number {
  let min = 255;
  let max = 0;
  for (const c of colors) {
    min = Math.min(min, c[ch]);
    max = Math.max(max, c[ch]);
  }
  return max - min;
}

function average(colors: { r: number; g: number; b: number; count: number }[]) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const c of colors) {
    r += c.r * c.count;
    g += c.g * c.count;
    b += c.b * c.count;
    n += c.count;
  }
  n = Math.max(1, n);
  return { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n), count: n };
}

function nearest(palette: [number, number, number][], r: number, g: number, b: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const d = (palette[i][0] - r) ** 2 + (palette[i][1] - g) ** 2 + (palette[i][2] - b) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function lzwEncode(indices: Uint8Array, minCodeSize: number): number[] {
  const clear = 1 << minCodeSize;
  const end = clear + 1;
  let codeSize = minCodeSize + 1;
  let nextCode = end + 1;
  const dict = new Map<string, number>();
  const resetDict = () => {
    dict.clear();
    for (let i = 0; i < clear; i++) dict.set(String(i), i);
    codeSize = minCodeSize + 1;
    nextCode = end + 1;
  };
  resetDict();

  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  const write = (code: number) => {
    buf |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      out.push(buf & 0xff);
      buf >>= 8;
      bits -= 8;
    }
  };

  write(clear);
  let w = String(indices[0] ?? 0);
  for (let i = 1; i < indices.length; i++) {
    const k = String(indices[i]);
    const wk = `${w},${k}`;
    if (dict.has(wk)) {
      w = wk;
    } else {
      write(dict.get(w)!);
      if (nextCode < 4096) {
        dict.set(wk, nextCode++);
        if (nextCode > 1 << codeSize && codeSize < 12) codeSize++;
      } else {
        write(clear);
        resetDict();
      }
      w = k;
    }
  }
  write(dict.get(w)!);
  write(end);
  if (bits > 0) out.push(buf & 0xff);
  return out;
}

export function readGifSize(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 10 || String.fromCharCode(...bytes.subarray(0, 6)) !== "GIF89a" && String.fromCharCode(...bytes.subarray(0, 6)) !== "GIF87a") {
    throw new Error("Not a GIF file.");
  }
  return { width: bytes[6] | (bytes[7] << 8), height: bytes[8] | (bytes[9] << 8) };
}
