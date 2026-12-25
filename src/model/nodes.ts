import type { IllustrationObject, PathObject, PathSeg, Point, PolylineObject } from "./types";
import { dist, nearestOnSegment } from "./geometry";

export type NodeKind = "anchor" | "handle";

export interface NodeRef {
  objectId: string;
  kind: NodeKind;
  index: number;
  handle?: 1 | 2;
}

export interface EditNode {
  ref: NodeRef;
  point: Point;
}

export function isNodeEditable(obj: IllustrationObject): obj is PolylineObject | PathObject {
  return obj.type === "polyline" || obj.type === "path";
}

export function listNodes(obj: IllustrationObject): EditNode[] {
  if (obj.type === "polyline") {
    return obj.points.map((point, index) => ({
      ref: { objectId: obj.id, kind: "anchor", index },
      point: { ...point },
    }));
  }
  if (obj.type !== "path") return [];
  const nodes: EditNode[] = [];
  obj.segs.forEach((seg, index) => {
    if (seg.type === "C") {
      if (seg.x1 != null && seg.y1 != null) {
        nodes.push({ ref: { objectId: obj.id, kind: "handle", index, handle: 1 }, point: { x: seg.x1, y: seg.y1 } });
      }
      if (seg.x2 != null && seg.y2 != null) {
        nodes.push({ ref: { objectId: obj.id, kind: "handle", index, handle: 2 }, point: { x: seg.x2, y: seg.y2 } });
      }
    }
    if ((seg.type === "M" || seg.type === "L" || seg.type === "C") && seg.x != null && seg.y != null) {
      nodes.push({ ref: { objectId: obj.id, kind: "anchor", index }, point: { x: seg.x, y: seg.y } });
    }
  });
  return nodes;
}

export function hitNode(obj: IllustrationObject, p: Point, tol: number): NodeRef | null {
  let best: NodeRef | null = null;
  let bestD = tol;
  for (const node of listNodes(obj)) {
    const d = dist(p, node.point);
    if (d <= bestD) {
      bestD = d;
      best = node.ref;
    }
  }
  return best;
}

export function moveNode(obj: IllustrationObject, ref: NodeRef, p: Point): void {
  if (obj.type === "polyline" && ref.kind === "anchor" && obj.points[ref.index]) {
    obj.points[ref.index] = { ...p };
    return;
  }
  if (obj.type !== "path") return;
  const seg = obj.segs[ref.index];
  if (!seg) return;
  if (ref.kind === "anchor") {
    seg.x = p.x;
    seg.y = p.y;
  } else if (ref.handle === 1) {
    seg.x1 = p.x;
    seg.y1 = p.y;
  } else if (ref.handle === 2) {
    seg.x2 = p.x;
    seg.y2 = p.y;
  }
}

export function deleteNode(obj: IllustrationObject, ref: NodeRef): boolean {
  if (ref.kind !== "anchor") return false;
  if (obj.type === "polyline") {
    if (obj.points.length <= 2) return false;
    obj.points.splice(ref.index, 1);
    return true;
  }
  if (obj.type !== "path") return false;
  const anchors = obj.segs.filter((s) => s.type === "M" || s.type === "L" || s.type === "C");
  if (anchors.length <= 2) return false;
  const seg = obj.segs[ref.index];
  if (!seg || seg.type === "Z") return false;
  obj.segs.splice(ref.index, 1);
  if (obj.segs[0] && obj.segs[0].type !== "M") {
    obj.segs[0] = { type: "M", x: obj.segs[0].x, y: obj.segs[0].y };
  }
  return true;
}

export function addNodeOnSegment(obj: IllustrationObject, p: Point, tol: number): NodeRef | null {
  if (obj.type === "polyline") {
    const pts = obj.closed && obj.points.length ? [...obj.points, obj.points[0]] : obj.points;
    let bestI = -1;
    let bestD = tol;
    let bestP: Point | null = null;
    for (let i = 1; i < pts.length; i++) {
      const q = nearestOnSegment(p, pts[i - 1], pts[i]);
      const d = dist(p, q);
      if (d <= bestD) {
        bestD = d;
        bestI = i;
        bestP = q;
      }
    }
    if (bestI < 0 || !bestP) return null;
    const insertAt = bestI === obj.points.length ? obj.points.length : bestI;
    obj.points.splice(insertAt, 0, bestP);
    return { objectId: obj.id, kind: "anchor", index: insertAt };
  }
  if (obj.type !== "path") return null;
  const flat = pathSegmentHits(obj, p, tol);
  if (!flat) return null;
  const { segIndex, point, t } = flat;
  const seg = obj.segs[segIndex];
  if (seg.type === "L" || seg.type === "M") {
    obj.segs.splice(segIndex + 1, 0, { type: "L", x: point.x, y: point.y });
    return { objectId: obj.id, kind: "anchor", index: segIndex + 1 };
  }
  if (seg.type === "C") {
    const prev = previousAnchor(obj.segs, segIndex);
    const split = splitCubic(prev, seg, t);
    obj.segs.splice(segIndex, 1, split.left, split.right);
    return { objectId: obj.id, kind: "anchor", index: segIndex };
  }
  return null;
}

function pathSegmentHits(
  obj: PathObject,
  p: Point,
  tol: number,
): { segIndex: number; point: Point; t: number } | null {
  let cx = 0;
  let cy = 0;
  let best: { segIndex: number; point: Point; t: number } | null = null;
  let bestD = tol;
  obj.segs.forEach((seg, segIndex) => {
    if (seg.type === "M" && seg.x != null && seg.y != null) {
      cx = seg.x;
      cy = seg.y;
      return;
    }
    if (seg.type === "L" && seg.x != null && seg.y != null) {
      const a = { x: cx, y: cy };
      const b = { x: seg.x, y: seg.y };
      const q = nearestOnSegment(p, a, b);
      const d = dist(p, q);
      if (d <= bestD) {
        const len = dist(a, b) || 1;
        bestD = d;
        best = { segIndex, point: q, t: dist(a, q) / len };
      }
      cx = seg.x;
      cy = seg.y;
    } else if (seg.type === "C" && seg.x != null && seg.y != null) {
      for (let i = 1; i <= 20; i++) {
        const t = i / 20;
        const q = cubicPoint(
          { x: cx, y: cy },
          { x: seg.x1 ?? cx, y: seg.y1 ?? cy },
          { x: seg.x2 ?? seg.x, y: seg.y2 ?? seg.y },
          { x: seg.x, y: seg.y },
          t,
        );
        const d = dist(p, q);
        if (d <= bestD) {
          bestD = d;
          best = { segIndex, point: q, t };
        }
      }
      cx = seg.x;
      cy = seg.y;
    }
  });
  return best;
}

function previousAnchor(segs: PathSeg[], index: number): Point {
  for (let i = index - 1; i >= 0; i--) {
    if (segs[i].x != null && segs[i].y != null) return { x: segs[i].x!, y: segs[i].y! };
  }
  return { x: 0, y: 0 };
}

function splitCubic(p0: Point, seg: PathSeg, t: number): { left: PathSeg; right: PathSeg } {
  const p1 = { x: seg.x1 ?? p0.x, y: seg.y1 ?? p0.y };
  const p2 = { x: seg.x2 ?? seg.x ?? p0.x, y: seg.y2 ?? seg.y ?? p0.y };
  const p3 = { x: seg.x ?? p0.x, y: seg.y ?? p0.y };
  const a = lerp(p0, p1, t);
  const b = lerp(p1, p2, t);
  const c = lerp(p2, p3, t);
  const d = lerp(a, b, t);
  const e = lerp(b, c, t);
  const f = lerp(d, e, t);
  return {
    left: { type: "C", x1: a.x, y1: a.y, x2: d.x, y2: d.y, x: f.x, y: f.y },
    right: { type: "C", x1: e.x, y1: e.y, x2: c.x, y2: c.y, x: p3.x, y: p3.y },
  };
}

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

export function closedPath(obj: PathObject): boolean {
  return obj.segs.some((s) => s.type === "Z");
}
