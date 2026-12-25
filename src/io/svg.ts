import {
  createArc,
  createEllipse,
  createEmptyDocument,
  createFill,
  createGroup,
  createLayer,
  createPath,
  createPolyline,
  createRectangle,
  createStroke,
  createText,
} from "../model/document";
import { parsePathD, pathToD, arcPath } from "../model/geometry";
import type {
  FillStyle,
  HatchStyle,
  Hotspot,
  IllustrationDocument,
  IllustrationObject,
} from "../model/types";
import { DEFAULT_HATCH } from "../model/types";

const NS = "http://www.w3.org/2000/svg";
const TECH = "https://illustration.local/tech-svg";

export function exportSvg(doc: IllustrationDocument): string {
  const unit = doc.unit;
  const hatchDefs = collectHatches(doc);
  const styles = new StyleTable();
  const defs = hatchDefs
    .map(
      (h) =>
        `<pattern id="${h.id}" patternUnits="userSpaceOnUse" width="${fmt(h.spacing)}" height="${fmt(h.spacing)}" patternTransform="rotate(${fmt(h.angle)})">` +
        `<path d="M 0 0 L 0 ${fmt(h.spacing)}" stroke="${esc(h.color)}" stroke-width="${fmt(Math.max(0.08, h.spacing * 0.08))}" fill="none"/>` +
        (h.cross
          ? `<path d="M 0 0 L ${fmt(h.spacing)} 0" stroke="${esc(h.color)}" stroke-width="${fmt(Math.max(0.08, h.spacing * 0.08))}" fill="none"/>`
          : "") +
        `</pattern>`,
    )
    .join("");

  const layers = doc.layers
    .map((layer) => {
      const vis = layer.visible ? "inline" : "none";
      const body = layer.objects.map((o) => objectToSvg(o, hatchDefs, styles)).join("");
      return `<g id="${esc(layer.id)}" data-layer="true" data-layer-name="${esc(layer.name)}" data-layer-visible="${layer.visible}" display="${vis}">${body}</g>`;
    })
    .join("");

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="${NS}" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:tech="${TECH}" ` +
    `width="${fmt(doc.width)}${unit}" height="${fmt(doc.height)}${unit}" viewBox="0 0 ${fmt(doc.width)} ${fmt(doc.height)}" ` +
    `data-tech-illustration="1" data-unit="${unit}" data-name="${esc(doc.name)}">` +
    `<title>${esc(doc.name)}</title>` +
    `<rect width="100%" height="100%" fill="${esc(doc.background)}" data-background="true"/>` +
    `<defs>${styles.toCss()}${defs}</defs>` +
    layers +
    `</svg>\n`
  );
}

class StyleTable {
  private readonly ids = new Map<string, string>();

  className(css: string): string {
    const existing = this.ids.get(css);
    if (existing) return existing;
    const id = `s${this.ids.size}`;
    this.ids.set(css, id);
    return id;
  }

  toCss(): string {
    if (!this.ids.size) return "";
    const rules = [...this.ids.entries()].map(([css, id]) => `.${id}{${css}}`).join("");
    return `<style>${rules}</style>`;
  }
}

interface HatchDef extends HatchStyle {
  id: string;
}

function collectHatches(doc: IllustrationDocument): HatchDef[] {
  const map = new Map<string, HatchDef>();
  const visit = (obj: IllustrationObject) => {
    if (obj.fill.kind === "hatch") {
      const key = hatchKey(obj.fill.hatch);
      if (!map.has(key)) map.set(key, { ...obj.fill.hatch, id: `hatch-${map.size + 1}` });
    }
    if (obj.type === "group") obj.children.forEach(visit);
  };
  for (const layer of doc.layers) layer.objects.forEach(visit);
  return [...map.values()];
}

function hatchKey(h: HatchStyle): string {
  return `${h.index}|${h.angle}|${h.spacing}|${h.cross}|${h.color}`;
}

function objectToSvg(obj: IllustrationObject, hatches: HatchDef[], styles: StyleTable): string {
  const style = styleAttrs(obj, hatches, styles);
  const rot =
    obj.rotation && obj.type !== "polyline" && obj.type !== "path" && obj.type !== "group"
      ? ` transform="rotate(${fmt(obj.rotation)} ${fmt(centerX(obj))} ${fmt(centerY(obj))})"`
      : "";
  const hs = obj.hotspot
    ? ` data-hotspot="true" data-hotspot-id="${esc(obj.hotspot.id)}" data-link="${esc(obj.hotspot.link)}" data-screentip="${esc(obj.hotspot.screentip)}" data-hotspot-name="${esc(obj.hotspot.name)}"`
    : "";
  const common = `id="${esc(obj.id)}"${rot}${style}${hs}`;
  let inner = "";
  switch (obj.type) {
    case "polyline": {
      const pts = obj.points.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(" ");
      inner = obj.closed
        ? `<polygon ${common} points="${pts}"/>`
        : `<polyline ${common} points="${pts}"/>`;
      break;
    }
    case "rectangle":
      inner = `<rect ${common} x="${fmt(obj.x)}" y="${fmt(obj.y)}" width="${fmt(obj.width)}" height="${fmt(obj.height)}"/>`;
      break;
    case "ellipse":
      inner = `<ellipse ${common} cx="${fmt(obj.cx)}" cy="${fmt(obj.cy)}" rx="${fmt(obj.rx)}" ry="${fmt(obj.ry)}"/>`;
      break;
    case "arc":
      inner = `<path ${common} d="${roundPath(arcPath(obj))}" data-arc="true" data-cx="${fmt(obj.cx)}" data-cy="${fmt(obj.cy)}" data-rx="${fmt(obj.rx)}" data-ry="${fmt(obj.ry)}" data-start="${fmt(obj.startAngle)}" data-end="${fmt(obj.endAngle)}"/>`;
      break;
    case "path":
      inner = `<path ${common} d="${roundPath(pathToD(obj.segs))}"/>`;
      break;
    case "text":
      inner =
        `<text ${common} x="${fmt(obj.x)}" y="${fmt(obj.y)}" font-family="${esc(obj.fontFamily)}" font-size="${fmt(svgFontSize(obj.fontSize))}" ` +
        `data-cap-height="${fmt(obj.fontSize)}" text-anchor="${textAnchor(obj.alignH)}" dominant-baseline="${dominantBaseline(obj.alignV)}" ` +
        `data-align-h="${obj.alignH || "left"}" data-align-v="${obj.alignV || "base"}">${esc(obj.text)}</text>`;
      break;
    case "group":
      inner = `<g ${common}>${obj.children.map((c) => objectToSvg(c, hatches, styles)).join("")}</g>`;
      break;
  }
  if (obj.hotspot) {
    const tip = obj.hotspot.screentip ? `<title>${esc(obj.hotspot.screentip)}</title>` : "";
    const href = obj.hotspot.link ? ` href="${esc(obj.hotspot.link)}"` : "";
    return `<a${href} data-hotspot-id="${esc(obj.hotspot.id)}">${tip}${inner}</a>`;
  }
  return inner;
}

function styleAttrs(obj: IllustrationObject, hatches: HatchDef[], styles: StyleTable): string {
  const hatch =
    obj.fill.kind === "hatch"
      ? ` data-fill="hatch" data-hatch-index="${obj.fill.hatch.index}" data-hatch-angle="${fmt(obj.fill.hatch.angle)}" data-hatch-spacing="${fmt(obj.fill.hatch.spacing)}" data-hatch-cross="${obj.fill.hatch.cross}" data-hatch-color="${esc(obj.fill.hatch.color)}"`
      : obj.fill.kind === "none"
        ? ""
        : ` data-fill="${obj.fill.kind}"`;
  if (obj.type === "text") {
    const css = `fill:${obj.fill.kind === "none" ? obj.stroke.color : obj.fill.color};stroke:none`;
    return ` class="${styles.className(css)}"${hatch}`;
  }
  const fill = fillValue(obj.fill, hatches);
  const stroke = obj.stroke.width > 0 ? obj.stroke.color : "none";
  const width = obj.stroke.width > 0 ? obj.stroke.width : 0;
  const dash = obj.stroke.dash.length ? `;stroke-dasharray:${obj.stroke.dash.map(fmt).join(" ")}` : "";
  const css = `fill:${fill};stroke:${stroke};stroke-width:${fmt(width)}${dash}`;
  return ` class="${styles.className(css)}"${hatch}`;
}

function fillValue(fill: FillStyle, hatches: HatchDef[]): string {
  if (fill.kind === "none") return "none";
  if (fill.kind === "solid") return fill.color;
  const found = hatches.find((h) => hatchKey(h) === hatchKey(fill.hatch));
  return found ? `url(#${found.id})` : fill.hatch.color;
}

function centerX(obj: IllustrationObject): number {
  if (obj.type === "rectangle") return obj.x + obj.width / 2;
  if (obj.type === "ellipse" || obj.type === "arc") return obj.cx;
  if (obj.type === "text") return obj.x;
  return 0;
}

function centerY(obj: IllustrationObject): number {
  if (obj.type === "rectangle") return obj.y + obj.height / 2;
  if (obj.type === "ellipse" || obj.type === "arc") return obj.cy;
  if (obj.type === "text") return obj.y;
  return 0;
}

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function importSvg(svgText: string): IllustrationDocument {
  const parser = new DOMParser();
  let xml = parser.parseFromString(svgText, "image/svg+xml");
  let svg: Element = xml.documentElement;
  if (!svg || svg.tagName.toLowerCase() !== "svg") {
    xml = parser.parseFromString(svgText, "text/xml");
    svg = xml.documentElement;
  }
  if (!svg || svg.tagName.toLowerCase() !== "svg") {
    const wrapped = parser.parseFromString(`<div>${svgText}</div>`, "text/html");
    const found = wrapped.querySelector("svg");
    if (found) svg = found;
  }
  if (!svg || svg.tagName.toLowerCase() !== "svg") {
    throw new Error("文件不是 SVG 文档。");
  }
  const doc = createEmptyDocument();
  doc.layers = [];
  doc.name = svg.getAttribute("data-name") || svg.querySelector("title")?.textContent || "导入的 SVG";
  const unitAttr = svg.getAttribute("data-unit");
  const widthAttr = svg.getAttribute("width") || "";
  const heightAttr = svg.getAttribute("height") || "";
  doc.unit = unitAttr === "in" || /in$/i.test(widthAttr) ? "in" : "mm";
  const vb = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  doc.width = parseLength(widthAttr, vb[2] || 200, doc.unit);
  doc.height = parseLength(heightAttr, vb[3] || 150, doc.unit);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0 && !widthAttr) {
    doc.width = vb[2];
    doc.height = vb[3];
  }
  rememberStyles(svg);
  const bg = svg.querySelector("[data-background]");
  if (bg?.getAttribute("fill")) doc.background = bg.getAttribute("fill") || doc.background;

  const layerNodes = [...svg.children].filter(
    (el) =>
      el.tagName.toLowerCase() === "g" &&
      (el.getAttribute("data-layer") === "true" ||
        el.getAttribute("inkscape:groupmode") === "layer" ||
        el.hasAttribute("data-layer-name")),
  ) as Element[];

  if (layerNodes.length) {
    for (const node of layerNodes) {
      const layer = createLayer(node.getAttribute("data-layer-name") || node.getAttribute("inkscape:label") || "图层");
      layer.id = node.getAttribute("id") || layer.id;
      layer.visible = node.getAttribute("data-layer-visible") !== "false" && node.getAttribute("display") !== "none";
      layer.objects = readChildren(node);
      doc.layers.push(layer);
    }
  } else {
    const layer = createLayer("图层 1");
    layer.objects = readChildren(svg);
    doc.layers.push(layer);
  }
  if (!doc.layers.length) doc.layers.push(createLayer("图层 1"));
  return doc;
}

function parseLength(raw: string, fallback: number, unit: "mm" | "in"): number {
  if (!raw) return fallback;
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  if (/in$/i.test(raw)) return unit === "in" ? n : n * 25.4;
  if (/mm$/i.test(raw)) return unit === "mm" ? n : n / 25.4;
  if (/cm$/i.test(raw)) return unit === "mm" ? n * 10 : (n * 10) / 25.4;
  if (/px$/i.test(raw) || raw === String(n)) {
    // CSS px at 96 dpi → physical
    const mm = (n / 96) * 25.4;
    return unit === "mm" ? mm : mm / 25.4;
  }
  return n;
}

function readChildren(parent: Element): IllustrationObject[] {
  const out: IllustrationObject[] = [];
  for (const child of [...parent.children]) {
    const obj = readElement(child);
    if (obj) out.push(obj);
  }
  return out;
}

function readElement(el: Element): IllustrationObject | null {
  const tag = el.tagName.toLowerCase();
  if (tag === "title" || tag === "desc" || tag === "defs" || tag === "metadata" || tag === "style") return null;
  if (tag === "rect" && el.getAttribute("data-background") === "true") return null;
  if (tag === "a") {
    const kids = readChildren(el);
    if (!kids.length) return null;
    const host = kids.length === 1 ? kids[0] : createGroup(kids, true);
    host.hotspot = {
      id: el.getAttribute("data-hotspot-id") || host.hotspot?.id || el.getAttribute("id") || "hotspot",
      link: el.getAttribute("href") || el.getAttribute("xlink:href") || host.hotspot?.link || "",
      screentip: el.getAttribute("data-screentip") || host.hotspot?.screentip || el.querySelector("title")?.textContent || "",
      name: el.getAttribute("data-hotspot-name") || host.hotspot?.name || "",
    };
    return host;
  }
  if (tag === "g") {
    const hotspot = el.getAttribute("data-hotspot") === "true" || el.hasAttribute("data-hotspot-id");
    const kids = readChildren(el);
    if (!kids.length && !hotspot) return null;
    if (!hotspot && kids.length === 1 && !el.getAttribute("data-type") && !el.getAttribute("id")) return kids[0];
    const group = createGroup(kids, hotspot);
    group.id = el.getAttribute("id") || group.id;
    group.name = el.getAttribute("data-name") || group.name;
    applyStyle(group, el);
    if (hotspot) {
      group.hotspot = readHotspot(el);
    }
    return group;
  }

  let obj: IllustrationObject | null = null;
  if (tag === "polyline" || tag === "polygon" || tag === "line") {
    const pts =
      tag === "line"
        ? [
            { x: num(el, "x1"), y: num(el, "y1") },
            { x: num(el, "x2"), y: num(el, "y2") },
          ]
        : parsePoints(el.getAttribute("points") || "");
    obj = createPolyline(pts, tag === "polygon");
  } else if (tag === "rect") {
    obj = createRectangle(num(el, "x"), num(el, "y"), num(el, "width"), num(el, "height"));
  } else if (tag === "ellipse" || tag === "circle") {
    const rx = tag === "circle" ? num(el, "r") : num(el, "rx");
    const ry = tag === "circle" ? num(el, "r") : num(el, "ry");
    obj = createEllipse(num(el, "cx"), num(el, "cy"), rx, ry);
  } else if (tag === "path") {
    if (el.getAttribute("data-arc") === "true") {
      obj = createArc(
        num(el, "data-cx"),
        num(el, "data-cy"),
        num(el, "data-rx"),
        num(el, "data-ry"),
        num(el, "data-start"),
        num(el, "data-end"),
      );
    } else {
      obj = createPath(parsePathD(el.getAttribute("d") || ""));
    }
  } else if (tag === "text") {
    obj = createText(num(el, "x"), num(el, "y"), el.textContent || "");
    (obj as ReturnType<typeof createText>).fontFamily = el.getAttribute("font-family") || "Helvetica, Arial, sans-serif";
    const cap = el.getAttribute("data-cap-height");
    (obj as ReturnType<typeof createText>).fontSize = cap ? Number(cap) || 4 : num(el, "font-size") || 4;
    const alignH = el.getAttribute("data-align-h");
    const alignV = el.getAttribute("data-align-v");
    if (alignH === "centre" || alignH === "right" || alignH === "left") (obj as ReturnType<typeof createText>).alignH = alignH;
    if (alignV === "top" || alignV === "cap" || alignV === "half" || alignV === "base" || alignV === "bottom") {
      (obj as ReturnType<typeof createText>).alignV = alignV;
    }
  }
  if (!obj) return null;
  obj.id = el.getAttribute("id") || obj.id;
  obj.name = el.getAttribute("data-name") || obj.name;
  applyStyle(obj, el);
  if (el.getAttribute("data-hotspot") === "true" || el.hasAttribute("data-hotspot-id")) {
    obj.hotspot = readHotspot(el);
  }
  const transform = el.getAttribute("transform") || "";
  const rot = /rotate\(\s*([-\d.]+)/.exec(transform);
  if (rot) obj.rotation = Number(rot[1]);
  return obj;
}

function readHotspot(el: Element): Hotspot {
  return {
    id: el.getAttribute("data-hotspot-id") || el.getAttribute("id") || "hotspot",
    link: el.getAttribute("data-link") || "",
    screentip: el.getAttribute("data-screentip") || el.querySelector("title")?.textContent || "",
    name: el.getAttribute("data-hotspot-name") || "",
  };
}

function applyStyle(obj: IllustrationObject, el: Element): void {
  const css = classStyle(el);
  const stroke = el.getAttribute("stroke") || css.stroke || null;
  const sw = el.getAttribute("stroke-width") || css.strokeWidth || null;
  const fill = el.getAttribute("fill") || css.fill || null;
  obj.stroke = createStroke({
    color: stroke && stroke !== "none" ? stroke : obj.stroke.color,
    width: sw ? Number(sw) : obj.stroke.width,
    dash: (el.getAttribute("stroke-dasharray") || css.dash || "")
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0),
  });
  if (stroke === "none") obj.stroke.width = 0;
  const fillKind = el.getAttribute("data-fill");
  if (fillKind === "hatch" || (fill && fill.startsWith("url("))) {
    obj.fill = createFill({
      kind: "hatch",
      color: obj.fill.color,
      hatch: {
        index: Number(el.getAttribute("data-hatch-index") || DEFAULT_HATCH.index),
        angle: Number(el.getAttribute("data-hatch-angle") || DEFAULT_HATCH.angle),
        spacing: Number(el.getAttribute("data-hatch-spacing") || DEFAULT_HATCH.spacing),
        cross: el.getAttribute("data-hatch-cross") === "true",
        color: el.getAttribute("data-hatch-color") || DEFAULT_HATCH.color,
      },
    });
  } else if (fillKind === "solid" || (fill && fill !== "none" && fill !== "transparent")) {
    obj.fill = createFill({ kind: "solid", color: fill && fill !== "none" ? fill : obj.fill.color });
  } else if (fill === "none" || fillKind === "none") {
    obj.fill = createFill({ kind: "none" });
  }
}

const classStyles = new Map<string, { fill?: string; stroke?: string; strokeWidth?: string; dash?: string }>();

function rememberStyles(svg: Element): void {
  classStyles.clear();
  for (const style of [...svg.querySelectorAll("style")]) {
    const css = style.textContent || "";
    for (const rule of css.matchAll(/\.([A-Za-z0-9_-]+)\{([^}]+)\}/g)) {
      const body = rule[2];
      classStyles.set(rule[1], {
        fill: /(?:^|;)fill:([^;]+)/.exec(body)?.[1],
        stroke: /(?:^|;)stroke:([^;]+)/.exec(body)?.[1],
        strokeWidth: /(?:^|;)stroke-width:([^;]+)/.exec(body)?.[1],
        dash: /(?:^|;)stroke-dasharray:([^;]+)/.exec(body)?.[1],
      });
    }
  }
}

function classStyle(el: Element): { fill?: string; stroke?: string; strokeWidth?: string; dash?: string } {
  const name = el.getAttribute("class")?.trim().split(/\s+/)[0];
  return (name && classStyles.get(name)) || {};
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  return String(Math.round(n * 1000) / 1000);
}

function roundPath(d: string): string {
  return d.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (raw) => fmt(Number(raw)));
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

function parsePoints(raw: string): { x: number; y: number }[] {
  const nums = raw.trim().split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n));
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

function num(el: Element, name: string): number {
  return Number(el.getAttribute(name) || 0);
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
