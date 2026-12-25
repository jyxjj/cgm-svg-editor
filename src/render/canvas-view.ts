import { degToRad, objectBBox, pathToD } from "../model/geometry";
import type { FillStyle, IllustrationDocument, IllustrationObject, Point } from "../model/types";

export interface CanvasPaintOptions {
  zoom: number;
  grid?: number;
  showHotspots?: boolean;
  skipIds?: Set<string>;
  extraObjects?: IllustrationObject[];
  previewTranslate?: Point;
  previewIds?: Set<string>;
}

export class SceneCache {
  readonly canvas = document.createElement("canvas");
  readonly sprite = document.createElement("canvas");
  private key = "";
  private spriteKey = "";

  invalidate(): void {
    this.key = "";
    this.spriteKey = "";
  }

  ensure(doc: IllustrationDocument, opts: CanvasPaintOptions): void {
    const key = cacheKey(doc, opts);
    if (key === this.key && this.canvas.width > 0) return;
    paintDocument(this.canvas, doc, { ...opts, previewTranslate: undefined, previewIds: undefined, extraObjects: undefined });
    this.key = key;
  }

  ensureSprite(objects: IllustrationObject[], doc: IllustrationDocument, zoom: number): void {
    const key = `${zoom}|${objects.map((obj) => obj.id).join(",")}|${doc.width}|${doc.height}`;
    if (key === this.spriteKey && this.sprite.width > 0) return;
    paintSprite(this.sprite, objects, doc, zoom);
    this.spriteKey = key;
  }
}

export function paintDocument(canvas: HTMLCanvasElement, doc: IllustrationDocument, opts: CanvasPaintOptions): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, doc.width * opts.zoom);
  const cssH = Math.max(1, doc.height * opts.zoom);
  const pixelW = Math.max(1, Math.round(cssW * dpr));
  const pixelH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(opts.zoom * dpr, 0, 0, opts.zoom * dpr, 0, 0);
  ctx.clearRect(0, 0, doc.width, doc.height);
  ctx.fillStyle = doc.background || "#ffffff";
  ctx.fillRect(0, 0, doc.width, doc.height);
  paintGrid(ctx, doc, opts.grid ?? 0);
  const skip = opts.skipIds;
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    for (const obj of layer.objects) paintObject(ctx, obj, opts, skip);
  }
  if (opts.extraObjects) {
    for (const obj of opts.extraObjects) paintObject(ctx, obj, opts);
  }
}

export function blitCache(view: HTMLCanvasElement, cache: HTMLCanvasElement, doc: IllustrationDocument, zoom: number): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, doc.width * zoom);
  const cssH = Math.max(1, doc.height * zoom);
  const pixelW = Math.max(1, Math.round(cssW * dpr));
  const pixelH = Math.max(1, Math.round(cssH * dpr));
  if (view.width !== pixelW || view.height !== pixelH) {
    view.width = pixelW;
    view.height = pixelH;
  }
  view.style.width = `${cssW}px`;
  view.style.height = `${cssH}px`;
  const ctx = view.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.drawImage(cache, 0, 0);
  ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, 0, 0);
  return ctx;
}

export function paintSprite(
  canvas: HTMLCanvasElement,
  objects: IllustrationObject[],
  doc: IllustrationDocument,
  zoom: number,
): void {
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.max(1, doc.width * zoom);
  const cssH = Math.max(1, doc.height * zoom);
  const pixelW = Math.max(1, Math.round(cssW * dpr));
  const pixelH = Math.max(1, Math.round(cssH * dpr));
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(zoom * dpr, 0, 0, zoom * dpr, 0, 0);
  for (const obj of objects) paintObject(ctx, obj, { zoom, showHotspots: true });
}

export function blitSprite(
  view: HTMLCanvasElement,
  sprite: HTMLCanvasElement,
  dx: number,
  dy: number,
  zoom: number,
): void {
  const ctx = view.getContext("2d");
  if (!ctx) return;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(sprite, dx * zoom * dpr, dy * zoom * dpr);
}

export function paintLiveObjects(
  ctx: CanvasRenderingContext2D,
  objects: IllustrationObject[],
  opts: CanvasPaintOptions,
): void {
  const translate = opts.previewTranslate;
  for (const obj of objects) {
    ctx.save();
    if (translate && (!opts.previewIds || opts.previewIds.has(obj.id))) {
      ctx.translate(translate.x, translate.y);
    }
    paintObject(ctx, obj, opts);
    ctx.restore();
  }
}

function cacheKey(doc: IllustrationDocument, opts: CanvasPaintOptions): string {
  const skip = opts.skipIds ? `${opts.skipIds.size}:${opts.skipIds.values().next().value ?? ""}` : "";
  const layers = doc.layers.map((layer) => `${layer.id}:${layer.visible}:${layer.objects.length}`).join(";");
  return `${doc.width}|${doc.height}|${doc.background}|${opts.zoom}|${opts.grid ?? 0}|${opts.showHotspots !== false}|${skip}|${layers}`;
}

function paintGrid(ctx: CanvasRenderingContext2D, doc: IllustrationDocument, grid: number): void {
  if (!(grid > 0) || doc.width >= 5000 || doc.height >= 5000) return;
  const maxLines = 400;
  const stepX = Math.max(grid, doc.width / maxLines);
  const stepY = Math.max(grid, doc.height / maxLines);
  ctx.save();
  ctx.strokeStyle = "#d5dbe3";
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  for (let x = 0; x <= doc.width; x += stepX) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, doc.height);
  }
  for (let y = 0; y <= doc.height; y += stepY) {
    ctx.moveTo(0, y);
    ctx.lineTo(doc.width, y);
  }
  ctx.stroke();
  ctx.restore();
}

function paintObject(
  ctx: CanvasRenderingContext2D,
  obj: IllustrationObject,
  opts: CanvasPaintOptions,
  skipIds?: Set<string>,
): void {
  if (!obj.visible) return;
  if (skipIds?.has(obj.id)) return;
  ctx.save();
  if (obj.rotation && obj.type !== "group") {
    const c = objectCenter(obj);
    ctx.translate(c.x, c.y);
    ctx.rotate(degToRad(obj.rotation));
    ctx.translate(-c.x, -c.y);
  } else if (obj.type === "group" && obj.rotation) {
    ctx.rotate(degToRad(obj.rotation));
  }
  if (obj.type === "group") {
    for (const child of obj.children) paintObject(ctx, child, opts, skipIds);
  } else {
    paintShape(ctx, obj);
  }
  ctx.restore();
  if (obj.hotspot && opts.showHotspots !== false) {
    const b = objectBBox(obj);
    ctx.save();
    ctx.strokeStyle = "#c2410c";
    ctx.lineWidth = 0.25;
    ctx.setLineDash([1.2, 0.8]);
    ctx.strokeRect(b.x - 0.8, b.y - 0.8, b.width + 1.6, b.height + 1.6);
    ctx.restore();
  }
}

function paintShape(ctx: CanvasRenderingContext2D, obj: IllustrationObject): void {
  if (obj.type === "text") {
    ctx.fillStyle = obj.fill.color;
    ctx.font = `${Math.max(0.1, obj.fontSize / 0.72)}px ${obj.fontFamily || "sans-serif"}`;
    ctx.textAlign = obj.alignH === "centre" ? "center" : obj.alignH === "right" ? "right" : "left";
    ctx.textBaseline =
      obj.alignV === "half" ? "middle" : obj.alignV === "top" || obj.alignV === "cap" ? "top" : obj.alignV === "bottom" ? "bottom" : "alphabetic";
    ctx.fillText(obj.text, obj.x, obj.y);
    return;
  }

  ctx.beginPath();
  traceShape(ctx, obj);
  applyFill(ctx, obj.fill);
  if (obj.stroke.width > 0) {
    ctx.strokeStyle = obj.stroke.color;
    ctx.lineWidth = Math.max(obj.stroke.width, 0.18);
    ctx.setLineDash(obj.stroke.dash);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

function traceShape(ctx: CanvasRenderingContext2D, obj: IllustrationObject): void {
  switch (obj.type) {
    case "polyline":
      if (!obj.points.length) return;
      ctx.moveTo(obj.points[0].x, obj.points[0].y);
      for (let i = 1; i < obj.points.length; i++) ctx.lineTo(obj.points[i].x, obj.points[i].y);
      if (obj.closed) ctx.closePath();
      break;
    case "rectangle":
      ctx.rect(obj.x, obj.y, obj.width, obj.height);
      break;
    case "ellipse":
      ctx.ellipse(obj.cx, obj.cy, Math.max(obj.rx, 0), Math.max(obj.ry, 0), 0, 0, Math.PI * 2);
      break;
    case "arc": {
      let sweep = obj.endAngle - obj.startAngle;
      while (sweep <= 0) sweep += 360;
      ctx.ellipse(obj.cx, obj.cy, Math.max(obj.rx, 0), Math.max(obj.ry, 0), 0, degToRad(obj.startAngle), degToRad(obj.startAngle + sweep));
      break;
    }
    case "path": {
      const path = new Path2D(pathToD(obj.segs));
      ctx.save();
      applyFillPath(ctx, obj.fill, path);
      if (obj.stroke.width > 0) {
        ctx.strokeStyle = obj.stroke.color;
        ctx.lineWidth = Math.max(obj.stroke.width, 0.18);
        ctx.setLineDash(obj.stroke.dash);
        ctx.stroke(path);
      }
      ctx.restore();
      ctx.beginPath();
      break;
    }
    default:
      break;
  }
}

function applyFill(ctx: CanvasRenderingContext2D, fill: FillStyle): void {
  if (fill.kind === "solid") {
    ctx.fillStyle = fill.color;
    ctx.fill();
  } else if (fill.kind === "hatch") {
    fillHatch(ctx, fill);
  }
}

function applyFillPath(ctx: CanvasRenderingContext2D, fill: FillStyle, path: Path2D): void {
  if (fill.kind === "solid") {
    ctx.fillStyle = fill.color;
    ctx.fill(path);
  } else if (fill.kind === "hatch") {
    ctx.save();
    ctx.clip(path);
    fillHatchLines(ctx, fill);
    ctx.restore();
  }
}

function fillHatch(ctx: CanvasRenderingContext2D, fill: FillStyle): void {
  ctx.save();
  ctx.clip();
  fillHatchLines(ctx, fill);
  ctx.restore();
}

function fillHatchLines(ctx: CanvasRenderingContext2D, fill: FillStyle): void {
  const h = fill.hatch;
  const spacing = Math.max(0.2, h.spacing);
  ctx.strokeStyle = h.color;
  ctx.lineWidth = Math.max(0.08, spacing * 0.08);
  ctx.setLineDash([]);
  const span = 8000;
  ctx.save();
  ctx.rotate(degToRad(h.angle));
  ctx.beginPath();
  for (let x = -span; x <= span; x += spacing) {
    ctx.moveTo(x, -span);
    ctx.lineTo(x, span);
  }
  if (h.cross) {
    for (let y = -span; y <= span; y += spacing) {
      ctx.moveTo(-span, y);
      ctx.lineTo(span, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function objectCenter(obj: IllustrationObject): Point {
  if (obj.type === "rectangle") return { x: obj.x + obj.width / 2, y: obj.y + obj.height / 2 };
  if (obj.type === "ellipse" || obj.type === "arc") return { x: obj.cx, y: obj.cy };
  if (obj.type === "text") return { x: obj.x, y: obj.y };
  const b = objectBBox(obj);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
