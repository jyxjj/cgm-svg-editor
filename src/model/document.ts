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
import { DEFAULT_FILL, DEFAULT_STROKE } from "./types";
import { findObject, walkObjects } from "./geometry";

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
  return { ...base("polyline", closed ? "Polygon" : "Polyline"), type: "polyline", points, closed };
}

export function createRectangle(x: number, y: number, width: number, height: number): RectangleObject {
  return {
    ...base("rectangle", "Rectangle"),
    type: "rectangle",
    x,
    y,
    width,
    height,
    fill: createFill({ kind: "none" }),
  };
}

export function createEllipse(cx: number, cy: number, rx: number, ry: number): EllipseObject {
  return { ...base("ellipse", "Ellipse"), type: "ellipse", cx, cy, rx, ry };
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
    ...base("arc", "Arc"),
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
  return { ...base("path", "Path"), type: "path", segs };
}

export function createText(x: number, y: number, text: string): TextObject {
  return {
    ...base("text", "Text"),
    type: "text",
    x,
    y,
    text,
    fontFamily: "Helvetica, Arial, sans-serif",
    fontSize: 4,
    fill: createFill({ kind: "solid", color: "#1a1a1a" }),
    stroke: createStroke({ width: 0, color: "#1a1a1a" }),
  };
}

export function createGroup(children: IllustrationObject[], hotspot = false): GroupObject {
  return {
    ...base("group", hotspot ? "Hotspot" : "Group"),
    type: "group",
    children,
    hotspot: hotspot
      ? { id: uid("hs"), link: "", screentip: "", name: "Hotspot" }
      : null,
  };
}

export function createLayer(name: string): Layer {
  return { id: uid("layer"), name, visible: true, locked: false, objects: [] };
}

export function createEmptyDocument(): IllustrationDocument {
  const layer = createLayer("Layer 1");
  return {
    name: "Untitled illustration",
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
