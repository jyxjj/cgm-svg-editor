import { uid } from "./ids";
import type {
  ArcObject,
  EllipseObject,
  FillStyle,
  GroupObject,
  IllustrationDocument,
  IllustrationObject,
  Layer,
  PathObject,
  PolylineObject,
  RectangleObject,
  StrokeStyle,
  TextObject,
} from "./types";
import { cloneObject, walkObjects } from "./geometry";
import { DEFAULT_FILL, DEFAULT_STROKE } from "./types";
import { findObject } from "./geometry";

export function createStroke(partial?: Partial<StrokeStyle>): StrokeStyle {
  return { ...DEFAULT_STROKE, ...partial, dash: partial?.dash ? [...partial.dash] : [...DEFAULT_STROKE.dash] };
}

export function createFill(partial?: Partial<FillStyle>): FillStyle {
  return {
    kind: partial?.kind ?? DEFAULT_FILL.kind,
    color: partial?.color ?? DEFAULT_FILL.color,
    hatch: { ...DEFAULT_FILL.hatch, ...(partial?.hatch ?? {}) },
  };
}

function base(type: IllustrationObject["type"], name: string) {
  return {
    id: uid(type),
    type,
    name,
    visible: true,
    locked: false,
    rotation: 0,
    stroke: createStroke(),
    fill: createFill(),
    hotspot: null,
  };
}

export function createPolyline(points: { x: number; y: number }[], closed = false): PolylineObject {
  return { ...base("polyline", closed ? "多边形" : "折线"), type: "polyline", points, closed };
}

export function createRectangle(x: number, y: number, width: number, height: number): RectangleObject {
  return {
    ...base("rectangle", "矩形"),
    type: "rectangle",
    x,
    y,
    width,
    height,
    fill: createFill({ kind: "none" }),
  };
}

export function createEllipse(cx: number, cy: number, rx: number, ry: number): EllipseObject {
  return { ...base("ellipse", "椭圆"), type: "ellipse", cx, cy, rx, ry };
}

export function createArc(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  startAngle: number,
  endAngle: number,
): ArcObject {
  return {
    ...base("arc", "圆弧"),
    type: "arc",
    cx,
    cy,
    rx,
    ry,
    startAngle,
    endAngle,
    fill: createFill({ kind: "none" }),
  };
}

export function createPath(segs: PathObject["segs"]): PathObject {
  return { ...base("path", "路径"), type: "path", segs };
}

export function createText(x: number, y: number, text: string): TextObject {
  return {
    ...base("text", "文字"),
    type: "text",
    x,
    y,
    text,
    fontFamily: "Helvetica, Arial, sans-serif",
    fontSize: 4,
    alignH: "left",
    alignV: "base",
    fill: createFill({ kind: "solid", color: "#1a1a1a" }),
    stroke: createStroke({ width: 0, color: "#1a1a1a" }),
  };
}

export function createGroup(children: IllustrationObject[], hotspot = false): GroupObject {
  return {
    ...base("group", hotspot ? "热点" : "组合"),
    type: "group",
    children,
    hotspot: hotspot
      ? { id: uid("hs"), link: "", screentip: "", name: "热点" }
      : null,
  };
}

export function createLayer(name: string): Layer {
  return { id: uid("layer"), name, visible: true, locked: false, objects: [] };
}

export function createEmptyDocument(): IllustrationDocument {
  const layer = createLayer("图层 1");
  return {
    name: "未命名插图",
    unit: "mm",
    width: 200,
    height: 150,
    background: "#ffffff",
    layers: [layer],
  };
}

export function cloneDocument(doc: IllustrationDocument): IllustrationDocument {
  return structuredClone(doc);
}

export function findInDocument(
  doc: IllustrationDocument,
  id: string,
): { layer: Layer; object: IllustrationObject; siblings: IllustrationObject[] } | null {
  for (const layer of doc.layers) {
    const object = findObject(layer.objects, id);
    if (!object) continue;
    const siblings = findSiblings(layer.objects, id) ?? layer.objects;
    return { layer, object, siblings };
  }
  return null;
}

function findSiblings(objects: IllustrationObject[], id: string): IllustrationObject[] | null {
  if (objects.some((o) => o.id === id)) return objects;
  for (const obj of objects) {
    if (obj.type === "group") {
      const found = findSiblings(obj.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function deleteObjects(doc: IllustrationDocument, ids: Set<string>): void {
  const prune = (objects: IllustrationObject[]): IllustrationObject[] =>
    objects
      .filter((o) => !ids.has(o.id))
      .map((o) => (o.type === "group" ? { ...o, children: prune(o.children) } : o));
  for (const layer of doc.layers) layer.objects = prune(layer.objects);
}

export function allObjects(doc: IllustrationDocument): IllustrationObject[] {
  const out: IllustrationObject[] = [];
  for (const layer of doc.layers) walkObjects(layer.objects, (o) => out.push(o));
  return out;
}

export function topLevelSelection(
  doc: IllustrationDocument,
  ids: Set<string>,
): { layer: Layer; objects: IllustrationObject[] }[] {
  const result: { layer: Layer; objects: IllustrationObject[] }[] = [];
  for (const layer of doc.layers) {
    const objects = layer.objects.filter((o) => ids.has(o.id));
    if (objects.length) result.push({ layer, objects });
  }
  return result;
}

export interface ObjectLocation {
  layer: Layer;
  list: IllustrationObject[];
  index: number;
  object: IllustrationObject;
  parent: GroupObject | null;
}

export function locateObject(doc: IllustrationDocument, id: string): ObjectLocation | null {
  for (const layer of doc.layers) {
    const found = locateInList(layer, layer.objects, id, null);
    if (found) return found;
  }
  return null;
}

function locateInList(
  layer: Layer,
  list: IllustrationObject[],
  id: string,
  parent: GroupObject | null,
): ObjectLocation | null {
  for (let i = 0; i < list.length; i++) {
    const object = list[i];
    if (object.id === id) return { layer, list, index: i, object, parent };
    if (object.type === "group") {
      const nested = locateInList(layer, object.children, id, object);
      if (nested) return nested;
    }
  }
  return null;
}

export function siblingSelection(
  doc: IllustrationDocument,
  ids: Set<string>,
): { layer: Layer; list: IllustrationObject[]; objects: IllustrationObject[]; parent: GroupObject | null } | null {
  const located = [...ids]
    .map((id) => locateObject(doc, id))
    .filter((item): item is ObjectLocation => !!item);
  if (!located.length) return null;
  const list = located[0].list;
  if (located.some((item) => item.list !== list)) return null;
  const objects = list.filter((obj) => ids.has(obj.id));
  return { layer: located[0].layer, list, objects, parent: located[0].parent };
}

export function listHotspots(doc: IllustrationDocument): IllustrationObject[] {
  return allObjects(doc).filter((obj) => obj.hotspot);
}

const HOTSPOT_NUMBER = /^[0-9]+[A-Za-z]?$/;

export function findHotspotLabel(obj: IllustrationObject): TextObject | null {
  const texts: TextObject[] = [];
  const visit = (node: IllustrationObject) => {
    if (node.type === "text") texts.push(node);
    if (node.type === "group") node.children.forEach(visit);
  };
  visit(obj);
  return texts.find((t) => HOTSPOT_NUMBER.test(t.text.trim())) ?? texts[0] ?? null;
}

export function hotspotNumber(obj: IllustrationObject): string {
  const label = findHotspotLabel(obj);
  if (label) return label.text;
  if (obj.hotspot?.name && HOTSPOT_NUMBER.test(obj.hotspot.name.trim())) return obj.hotspot.name;
  return "";
}

export function setHotspotNumber(obj: IllustrationObject, value: string): boolean {
  const next = value.trim();
  if (!next) return false;
  const label = findHotspotLabel(obj);
  if (label) {
    label.text = next;
    label.name = next;
  } else if (obj.type === "text") {
    obj.text = next;
    obj.name = next;
  } else {
    return false;
  }
  if (obj.hotspot) {
    if (!obj.hotspot.name || HOTSPOT_NUMBER.test(obj.hotspot.name.trim())) obj.hotspot.name = next;
    if (!obj.hotspot.screentip || HOTSPOT_NUMBER.test(obj.hotspot.screentip.trim())) obj.hotspot.screentip = next;
  }
  return true;
}

export function nextHotspotNumber(doc: IllustrationDocument): string {
  let max = 0;
  for (const obj of listHotspots(doc)) {
    const n = Number.parseInt(hotspotNumber(obj), 10);
    if (Number.isFinite(n)) max = Math.max(max, n);
  }
  return String(max + 1);
}

export function nextHotspotId(doc: IllustrationDocument): string {
  const used = new Set(listHotspots(doc).map((obj) => obj.hotspot!.id));
  let i = 1;
  while (used.has(`AUTOID_${String(i).padStart(3, "0")}`)) i += 1;
  return `AUTOID_${String(i).padStart(3, "0")}`;
}

export function reidentify(obj: IllustrationObject): IllustrationObject {
  const copy = cloneObject(obj);
  const visit = (node: IllustrationObject) => {
    node.id = uid(node.type);
    if (node.hotspot) node.hotspot = { ...node.hotspot, id: uid("hs") };
    if (node.type === "group") node.children.forEach(visit);
  };
  visit(copy);
  return copy;
}

export function attachHotspot(obj: IllustrationObject, id: string, number: string): void {
  obj.hotspot = {
    id,
    link: obj.hotspot?.link ?? "",
    screentip: number,
    name: number,
  };
  obj.name = obj.type === "group" ? "热点" : obj.name;
  setHotspotNumber(obj, number);
}
