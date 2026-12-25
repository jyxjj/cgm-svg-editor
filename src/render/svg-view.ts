import { arcPath, objectBBox, pathToD } from "../model/geometry";
import type { FillStyle, IllustrationDocument, IllustrationObject } from "../model/types";

export function renderDocumentSvg(
  doc: IllustrationDocument,
  opts?: { showHotspots?: boolean; grid?: number },
): string {
  const hatches = new Map<string, string>();
  const defs: string[] = [];
  const hatchId = (fill: FillStyle): string => {
    const h = fill.hatch;
    const key = `${h.angle}|${h.spacing}|${h.cross}|${h.color}`;
    const existing = hatches.get(key);
    if (existing) return existing;
    const id = `h${hatches.size + 1}`;
    hatches.set(key, id);
    const sw = Math.max(0.08, h.spacing * 0.08);
    defs.push(
      `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${h.spacing}" height="${h.spacing}" patternTransform="rotate(${h.angle})">` +
        `<path d="M0 0 V${h.spacing}" stroke="${h.color}" stroke-width="${sw}" fill="none"/>` +
        (h.cross ? `<path d="M0 0 H${h.spacing}" stroke="${h.color}" stroke-width="${sw}" fill="none"/>` : "") +
        `</pattern>`,
    );
    return id;
  };

  const layers = doc.layers
    .filter((l) => l.visible)
    .map((layer) => `<g data-layer-id="${layer.id}">${layer.objects.map((o) => renderObject(o, hatchId, opts?.showHotspots !== false)).join("")}</g>`)
    .join("");

  let grid = "";
  if (opts?.grid && opts.grid > 0 && doc.width < 5000 && doc.height < 5000) {
    const g = opts.grid;
    const lines: string[] = [];
    const maxLines = 400;
    const stepX = Math.max(g, doc.width / maxLines);
    const stepY = Math.max(g, doc.height / maxLines);
    for (let x = 0; x <= doc.width; x += stepX) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${doc.height}"/>`);
    for (let y = 0; y <= doc.height; y += stepY) lines.push(`<line x1="0" y1="${y}" x2="${doc.width}" y2="${y}"/>`);
    grid = `<g class="grid" stroke="#d5dbe3" stroke-width="0.05">${lines.join("")}</g>`;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${doc.width} ${doc.height}" width="100%" height="100%">` +
    `<defs>${defs.join("")}</defs>` +
    `<rect width="${doc.width}" height="${doc.height}" fill="${doc.background}"/>` +
    grid +
    layers +
    `</svg>`
  );
}

function renderObject(
  obj: IllustrationObject,
  hatchId: (fill: FillStyle) => string,
  showHotspots: boolean,
): string {
  if (!obj.visible) return "";
  const fill =
    obj.fill.kind === "none" ? "none" : obj.fill.kind === "solid" ? obj.fill.color : `url(#${hatchId(obj.fill)})`;
  const dash = obj.stroke.dash.length ? ` stroke-dasharray="${obj.stroke.dash.join(" ")}"` : "";
  const stroke = obj.stroke.width > 0 ? obj.stroke.color : "none";
  const strokeWidth = obj.stroke.width > 0 ? Math.max(obj.stroke.width, 0.18) : 0;
  const style = `fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash}`;
  const rot =
    obj.rotation && obj.type !== "group"
      ? ` transform="rotate(${obj.rotation} ${cx(obj)} ${cy(obj)})"`
      : "";
  let body = "";
  switch (obj.type) {
    case "polyline": {
      const pts = obj.points.map((p) => `${p.x},${p.y}`).join(" ");
      body = obj.closed ? `<polygon data-obj-id="${obj.id}" points="${pts}" ${style}${rot}/>` : `<polyline data-obj-id="${obj.id}" points="${pts}" ${style}${rot} fill="${obj.closed ? fill : "none"}"/>`;
      break;
    }
    case "rectangle":
      body = `<rect data-obj-id="${obj.id}" x="${obj.x}" y="${obj.y}" width="${obj.width}" height="${obj.height}" ${style}${rot}/>`;
      break;
    case "ellipse":
      body = `<ellipse data-obj-id="${obj.id}" cx="${obj.cx}" cy="${obj.cy}" rx="${obj.rx}" ry="${obj.ry}" ${style}${rot}/>`;
      break;
    case "arc":
      body = `<path data-obj-id="${obj.id}" d="${arcPath(obj)}" ${style}${rot} fill="none"/>`;
      break;
    case "path":
      body = `<path data-obj-id="${obj.id}" d="${pathToD(obj.segs)}" ${style}${rot}/>`;
      break;
    case "text":
      body = `<text data-obj-id="${obj.id}" x="${obj.x}" y="${obj.y}" font-family="${obj.fontFamily}" font-size="${svgFontSize(obj.fontSize)}" text-anchor="${textAnchor(obj.alignH)}" dominant-baseline="${dominantBaseline(obj.alignV)}" fill="${obj.fill.color}" stroke="none"${rot}>${escapeXml(obj.text)}</text>`;
      break;
    case "group":
      body = `<g data-obj-id="${obj.id}"${rot}>${obj.children.map((c) => renderObject(c, hatchId, showHotspots)).join("")}</g>`;
      break;
  }
  if (obj.hotspot && showHotspots) {
    const b = objectBBox(obj);
    const mark = `<rect x="${b.x - 0.8}" y="${b.y - 0.8}" width="${b.width + 1.6}" height="${b.height + 1.6}" fill="none" stroke="#c2410c" stroke-width="0.25" stroke-dasharray="1.2 0.8"/>`;
    return `<g class="hotspot" data-obj-id="${obj.id}" data-hotspot-id="${escapeXml(obj.hotspot.id)}"><title>${escapeXml(obj.hotspot.screentip || obj.hotspot.id)}</title>${mark}${body}</g>`;
  }
  return body;
}

export function previewMoveElement(svg: SVGSVGElement, obj: IllustrationObject, dx: number, dy: number): boolean {
  const el = objectElement(svg, obj.id);
  if (!el) return false;
  if (!el.hasAttribute("data-base-transform")) {
    el.setAttribute("data-base-transform", el.getAttribute("transform") ?? "");
  }
  const base = el.getAttribute("data-base-transform") ?? "";
  el.setAttribute("transform", `translate(${dx} ${dy})${base ? ` ${base}` : ""}`);
  return true;
}

export function patchObjectElement(svg: SVGSVGElement, obj: IllustrationObject): boolean {
  const el = objectElement(svg, obj.id);
  if (!el) return false;
  clearPreviewTransform(el);
  if (el.classList.contains("hotspot")) {
    const mark = el.querySelector(":scope > rect");
    if (mark) {
      const b = objectBBox(obj);
      mark.setAttribute("x", String(b.x - 0.8));
      mark.setAttribute("y", String(b.y - 0.8));
      mark.setAttribute("width", String(b.width + 1.6));
      mark.setAttribute("height", String(b.height + 1.6));
    }
  }
  if (obj.type === "polyline") {
    const target = el.matches("polyline,polygon") ? el : el.querySelector("polyline,polygon");
    if (!target) return false;
    target.setAttribute("points", obj.points.map((p) => `${p.x},${p.y}`).join(" "));
    applyRotation(target, obj);
    return true;
  }
  if (obj.type === "path" || obj.type === "arc") {
    const target = el.matches("path") ? el : el.querySelector("path");
    if (!target) return false;
    target.setAttribute("d", obj.type === "path" ? pathToD(obj.segs) : arcPath(obj));
    applyRotation(target, obj);
    return true;
  }
  if (obj.type === "text") {
    const target = el.matches("text") ? el : el.querySelector("text");
    if (!target) return false;
    target.setAttribute("x", String(obj.x));
    target.setAttribute("y", String(obj.y));
    applyRotation(target, obj);
    return true;
  }
  if (obj.type === "rectangle") {
    const target = el.matches("rect") ? el : el.querySelector("rect[data-obj-id]");
    if (!target) return false;
    target.setAttribute("x", String(obj.x));
    target.setAttribute("y", String(obj.y));
    target.setAttribute("width", String(obj.width));
    target.setAttribute("height", String(obj.height));
    applyRotation(target, obj);
    return true;
  }
  if (obj.type === "ellipse") {
    const target = el.matches("ellipse") ? el : el.querySelector("ellipse");
    if (!target) return false;
    target.setAttribute("cx", String(obj.cx));
    target.setAttribute("cy", String(obj.cy));
    target.setAttribute("rx", String(obj.rx));
    target.setAttribute("ry", String(obj.ry));
    applyRotation(target, obj);
    return true;
  }
  if (obj.type === "group") {
    applyRotation(el.matches("g[data-obj-id]") ? el : el.querySelector("g[data-obj-id]") ?? el, obj);
    return obj.children.every((child) => patchObjectElement(svg, child));
  }
  return false;
}

function objectElement(svg: SVGSVGElement, id: string): Element | null {
  return svg.querySelector(`[data-obj-id="${cssEscape(id)}"]`);
}

function clearPreviewTransform(el: Element): void {
  if (!el.hasAttribute("data-base-transform")) return;
  const base = el.getAttribute("data-base-transform") ?? "";
  el.removeAttribute("data-base-transform");
  if (base) el.setAttribute("transform", base);
  else el.removeAttribute("transform");
}

function applyRotation(el: Element, obj: IllustrationObject): void {
  if (obj.rotation && obj.type !== "group") {
    el.setAttribute("transform", `rotate(${obj.rotation} ${cx(obj)} ${cy(obj)})`);
  } else if (obj.type === "group" && obj.rotation) {
    el.setAttribute("transform", `rotate(${obj.rotation} ${cx(obj)} ${cy(obj)})`);
  }
}

function cssEscape(id: string): string {
  return id.replaceAll('"', "");
}

function cx(obj: IllustrationObject): number {
  if (obj.type === "rectangle") return obj.x + obj.width / 2;
  if (obj.type === "ellipse" || obj.type === "arc") return obj.cx;
  if (obj.type === "text") return obj.x;
  return 0;
}
function cy(obj: IllustrationObject): number {
  if (obj.type === "rectangle") return obj.y + obj.height / 2;
  if (obj.type === "ellipse" || obj.type === "arc") return obj.cy;
  if (obj.type === "text") return obj.y;
  return 0;
}

function svgFontSize(capHeight: number): number {
  return Math.max(0.1, capHeight / 0.72);
}

function textAnchor(align: "left" | "centre" | "right" | undefined): string {
  if (align === "centre") return "middle";
  if (align === "right") return "end";
  return "start";
}

function dominantBaseline(align: "top" | "cap" | "half" | "base" | "bottom" | undefined): string {
  if (align === "half") return "middle";
  if (align === "top" || align === "cap") return "hanging";
  if (align === "bottom") return "text-after-edge";
  return "alphabetic";
}

function escapeXml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
