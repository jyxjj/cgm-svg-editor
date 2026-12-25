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
  if (opts?.grid && opts.grid > 0) {
    const g = opts.grid;
    const lines: string[] = [];
    for (let x = 0; x <= doc.width; x += g) lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${doc.height}"/>`);
    for (let y = 0; y <= doc.height; y += g) lines.push(`<line x1="0" y1="${y}" x2="${doc.width}" y2="${y}"/>`);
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
  const style = `fill="${fill}" stroke="${stroke}" stroke-width="${obj.stroke.width}"${dash}`;
  const rot =
    obj.rotation && obj.type !== "group"
      ? ` transform="rotate(${obj.rotation} ${cx(obj)} ${cy(obj)})"`
      : "";
  let body = "";
  switch (obj.type) {
    case "polyline": {
      const pts = obj.points.map((p) => `${p.x},${p.y}`).join(" ");
      body = obj.closed ? `<polygon points="${pts}" ${style}${rot}/>` : `<polyline points="${pts}" ${style}${rot} fill="${obj.closed ? fill : "none"}"/>`;
      break;
    }
    case "rectangle":
      body = `<rect x="${obj.x}" y="${obj.y}" width="${obj.width}" height="${obj.height}" ${style}${rot}/>`;
      break;
    case "ellipse":
      body = `<ellipse cx="${obj.cx}" cy="${obj.cy}" rx="${obj.rx}" ry="${obj.ry}" ${style}${rot}/>`;
      break;
    case "arc":
      body = `<path d="${arcPath(obj)}" ${style}${rot} fill="none"/>`;
      break;
    case "path":
      body = `<path d="${pathToD(obj.segs)}" ${style}${rot}/>`;
      break;
    case "text":
      body = `<text x="${obj.x}" y="${obj.y}" font-family="${obj.fontFamily}" font-size="${obj.fontSize}" fill="${obj.fill.color}" stroke="none"${rot}>${escapeXml(obj.text)}</text>`;
      break;
    case "group":
      body = `<g${rot}>${obj.children.map((c) => renderObject(c, hatchId, showHotspots)).join("")}</g>`;
      break;
  }
  if (obj.hotspot && showHotspots) {
    const b = objectBBox(obj);
    const mark = `<rect x="${b.x - 0.8}" y="${b.y - 0.8}" width="${b.width + 1.6}" height="${b.height + 1.6}" fill="none" stroke="#c2410c" stroke-width="0.25" stroke-dasharray="1.2 0.8"/>`;
    return `<g class="hotspot" data-hotspot-id="${escapeXml(obj.hotspot.id)}"><title>${escapeXml(obj.hotspot.screentip || obj.hotspot.id)}</title>${mark}${body}</g>`;
  }
  return body;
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

function escapeXml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
