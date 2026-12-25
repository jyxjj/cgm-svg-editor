import type {
  ArcObject,
  EllipseObject,
  IllustrationObject,
  PathObject,
  PathSeg,
  Point,
  PolylineObject,
  RectangleObject,
} from "./types";

export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function degToRad(d: number): number {
  return (d * Math.PI) / 180;
}

export function radToDeg(r: number): number {
  return (r * 180) / Math.PI;
}

export function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function rotatePoint(p: Point, origin: Point, deg: number): Point {
  if (!deg) return { ...p };
  const r = degToRad(deg);
  const c = Math.cos(r);
  const s = Math.sin(r);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { x: origin.x + dx * c - dy * s, y: origin.y + dx * s + dy * c };
}

export function bboxOfPoints(pts: Point[]): BBox {
  if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 };
  let minX = pts[0].x;
  let minY = pts[0].y;
  let maxX = pts[0].x;
  let maxY = pts[0].y;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function unionBBox(a: BBox, b: BBox): BBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const r = Math.max(a.x + a.width, b.x + b.width);
  const btm = Math.max(a.y + a.height, b.y + b.height);
  return { x, y, width: r - x, height: btm - y };
}

export function inflate(b: BBox, m: number): BBox {
  return { x: b.x - m, y: b.y - m, width: b.width + 2 * m, height: b.height + 2 * m };
}

export function boxesIntersect(a: BBox, b: BBox): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y;
}

export function objectIntersectsBox(obj: IllustrationObject, box: BBox): boolean {
  if (!obj.visible) return false;
  if (!boxesIntersect(objectBBox(obj), box)) return false;
  if (obj.type === "group") return obj.children.some((child) => objectIntersectsBox(child, box));
  return true;
}

export function bboxCenter(b: BBox): Point {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

export function pointInBBox(p: Point, b: BBox, pad = 0): boolean {
  return (
    p.x >= b.x - pad &&
    p.x <= b.x + b.width + pad &&
    p.y >= b.y - pad &&
    p.y <= b.y + b.height + pad
  );
}

export function objectCenter(obj: IllustrationObject): Point {
  if (obj.type === "ellipse" || obj.type === "arc") return { x: obj.cx, y: obj.cy };
  if (obj.type === "rectangle") return { x: obj.x + obj.width / 2, y: obj.y + obj.height / 2 };
  if (obj.type === "text") return { x: obj.x, y: obj.y };
  return bboxCenter(objectBBox(obj));
}

export function objectBBox(obj: IllustrationObject): BBox {
  switch (obj.type) {
    case "polyline":
      return rotatedBBox(bboxOfPoints(obj.points), obj);
    case "rectangle":
      return rotatedBBox(
        { x: obj.x, y: obj.y, width: obj.width, height: obj.height },
        obj,
      );
    case "ellipse":
      return rotatedBBox(
        { x: obj.cx - obj.rx, y: obj.cy - obj.ry, width: obj.rx * 2, height: obj.ry * 2 },
        obj,
      );
    case "arc":
      return rotatedBBox(arcBBox(obj), obj);
    case "path":
      return rotatedBBox(bboxOfPoints(pathPoints(obj)), obj);
    case "text": {
      const w = Math.max(obj.fontSize * 0.55 * obj.text.length, obj.fontSize);
      const h = obj.fontSize * 1.2;
      const x = obj.alignH === "centre" ? obj.x - w / 2 : obj.alignH === "right" ? obj.x - w : obj.x;
      const y =
        obj.alignV === "half"
          ? obj.y - h / 2
          : obj.alignV === "top" || obj.alignV === "cap"
            ? obj.y
            : obj.alignV === "bottom"
              ? obj.y - h
              : obj.y - obj.fontSize;
      return rotatedBBox({ x, y, width: w, height: h }, obj);
    }
    case "group": {
      if (!obj.children.length) return { x: 0, y: 0, width: 0, height: 0 };
      let b = objectBBox(obj.children[0]);
      for (let i = 1; i < obj.children.length; i++) b = unionBBox(b, objectBBox(obj.children[i]));
      return rotatedBBox(b, obj);
    }
  }
}

function rotatedBBox(b: BBox, obj: IllustrationObject): BBox {
  if (!obj.rotation) return b;
  const c = bboxCenter(b);
  const corners = [
    { x: b.x, y: b.y },
    { x: b.x + b.width, y: b.y },
    { x: b.x + b.width, y: b.y + b.height },
    { x: b.x, y: b.y + b.height },
  ].map((p) => rotatePoint(p, c, obj.rotation));
  return bboxOfPoints(corners);
}

function arcBBox(obj: ArcObject): BBox {
  const pts: Point[] = [];
  const start = obj.startAngle;
  let sweep = obj.endAngle - obj.startAngle;
  while (sweep <= 0) sweep += 360;
  const steps = Math.max(8, Math.ceil(sweep / 10));
  for (let i = 0; i <= steps; i++) {
    const a = degToRad(start + (sweep * i) / steps);
    pts.push({ x: obj.cx + obj.rx * Math.cos(a), y: obj.cy + obj.ry * Math.sin(a) });
  }
  return bboxOfPoints(pts);
}

export function pathPoints(obj: PathObject): Point[] {
  const pts: Point[] = [];
  for (const s of obj.segs) {
    if (s.x != null && s.y != null) pts.push({ x: s.x, y: s.y });
    if (s.x1 != null && s.y1 != null) pts.push({ x: s.x1, y: s.y1 });
    if (s.x2 != null && s.y2 != null) pts.push({ x: s.x2, y: s.y2 });
  }
  return pts;
}

export function translateObject(obj: IllustrationObject, dx: number, dy: number): void {
  switch (obj.type) {
    case "polyline":
      for (const p of obj.points) {
        p.x += dx;
        p.y += dy;
      }
      break;
    case "rectangle":
      obj.x += dx;
      obj.y += dy;
      break;
    case "ellipse":
    case "arc":
      obj.cx += dx;
      obj.cy += dy;
      break;
    case "path":
      for (const s of obj.segs) {
        if (s.x != null) s.x += dx;
        if (s.y != null) s.y += dy;
        if (s.x1 != null) s.x1 += dx;
        if (s.y1 != null) s.y1 += dy;
        if (s.x2 != null) s.x2 += dx;
        if (s.y2 != null) s.y2 += dy;
      }
      break;
    case "text":
      obj.x += dx;
      obj.y += dy;
      break;
    case "group":
      for (const c of obj.children) translateObject(c, dx, dy);
      break;
  }
}

export function scaleObject(obj: IllustrationObject, origin: Point, sx: number, sy: number): void {
  const map = (p: Point): Point => ({
    x: origin.x + (p.x - origin.x) * sx,
    y: origin.y + (p.y - origin.y) * sy,
  });
  switch (obj.type) {
    case "polyline":
      obj.points = obj.points.map(map);
      break;
    case "rectangle": {
      const a = map({ x: obj.x, y: obj.y });
      const b = map({ x: obj.x + obj.width, y: obj.y + obj.height });
      obj.x = Math.min(a.x, b.x);
      obj.y = Math.min(a.y, b.y);
      obj.width = Math.abs(b.x - a.x);
      obj.height = Math.abs(b.y - a.y);
      break;
    }
    case "ellipse":
    case "arc": {
      const c = map({ x: obj.cx, y: obj.cy });
      obj.cx = c.x;
      obj.cy = c.y;
      obj.rx = Math.max(0.05, Math.abs(obj.rx * sx));
      obj.ry = Math.max(0.05, Math.abs(obj.ry * sy));
      break;
    }
    case "path":
      for (const s of obj.segs) {
        if (s.x != null && s.y != null) {
          const p = map({ x: s.x, y: s.y });
          s.x = p.x;
          s.y = p.y;
        }
        if (s.x1 != null && s.y1 != null) {
          const p = map({ x: s.x1, y: s.y1 });
          s.x1 = p.x;
          s.y1 = p.y;
        }
        if (s.x2 != null && s.y2 != null) {
          const p = map({ x: s.x2, y: s.y2 });
          s.x2 = p.x;
          s.y2 = p.y;
        }
      }
      break;
    case "text": {
      const p = map({ x: obj.x, y: obj.y });
      obj.x = p.x;
      obj.y = p.y;
      obj.fontSize = Math.max(0.5, obj.fontSize * ((Math.abs(sx) + Math.abs(sy)) / 2));
      break;
    }
    case "group":
      for (const c of obj.children) scaleObject(c, origin, sx, sy);
      break;
  }
}

export function rotateObject(obj: IllustrationObject, origin: Point, deltaDeg: number): void {
  obj.rotation = normalizeAngle(obj.rotation + deltaDeg);
  const mapped = (p: Point) => rotatePoint(p, origin, deltaDeg);
  switch (obj.type) {
    case "polyline":
      obj.points = obj.points.map(mapped);
      obj.rotation = 0;
      break;
    case "path":
      for (const s of obj.segs) {
        if (s.x != null && s.y != null) {
          const p = mapped({ x: s.x, y: s.y });
          s.x = p.x;
          s.y = p.y;
        }
        if (s.x1 != null && s.y1 != null) {
          const p = mapped({ x: s.x1, y: s.y1 });
          s.x1 = p.x;
          s.y1 = p.y;
        }
        if (s.x2 != null && s.y2 != null) {
          const p = mapped({ x: s.x2, y: s.y2 });
          s.x2 = p.x;
          s.y2 = p.y;
        }
      }
      obj.rotation = 0;
      break;
    case "group":
      for (const c of obj.children) rotateObject(c, origin, deltaDeg);
      obj.rotation = 0;
      break;
    default:
      break;
  }
}

export function normalizeAngle(a: number): number {
  let x = a % 360;
  if (x < 0) x += 360;
  return x;
}

export function snapValue(v: number, grid: number): number {
  if (grid <= 0) return v;
  return Math.round(v / grid) * grid;
}

export function snapPoint(p: Point, grid: number): Point {
  return { x: snapValue(p.x, grid), y: snapValue(p.y, grid) };
}

export function collectSnapPoints(obj: IllustrationObject): Point[] {
  switch (obj.type) {
    case "polyline":
      return obj.points.map((p) => ({ ...p }));
    case "rectangle":
      return [
        { x: obj.x, y: obj.y },
        { x: obj.x + obj.width, y: obj.y },
        { x: obj.x + obj.width, y: obj.y + obj.height },
        { x: obj.x, y: obj.y + obj.height },
        { x: obj.x + obj.width / 2, y: obj.y + obj.height / 2 },
      ];
    case "ellipse":
    case "arc":
      return [
        { x: obj.cx, y: obj.cy },
        { x: obj.cx + obj.rx, y: obj.cy },
        { x: obj.cx - obj.rx, y: obj.cy },
        { x: obj.cx, y: obj.cy + obj.ry },
        { x: obj.cx, y: obj.cy - obj.ry },
      ];
    case "path":
      return pathPoints(obj);
    case "text":
      return [{ x: obj.x, y: obj.y }];
    case "group":
      return obj.children.flatMap(collectSnapPoints);
  }
}

export interface Segment {
  a: Point;
  b: Point;
}

export function collectSnapSegments(obj: IllustrationObject): Segment[] {
  switch (obj.type) {
    case "polyline": {
      const pts = obj.closed && obj.points.length ? [...obj.points, obj.points[0]] : obj.points;
      return pairs(pts);
    }
    case "rectangle":
      return pairs([
        { x: obj.x, y: obj.y },
        { x: obj.x + obj.width, y: obj.y },
        { x: obj.x + obj.width, y: obj.y + obj.height },
        { x: obj.x, y: obj.y + obj.height },
        { x: obj.x, y: obj.y },
      ]);
    case "ellipse":
    case "arc": {
      const pts: Point[] = [];
      const start = obj.type === "arc" ? obj.startAngle : 0;
      const sweep = obj.type === "arc" ? ((obj.endAngle - obj.startAngle + 360) % 360) || 360 : 360;
      const steps = 24;
      for (let i = 0; i <= steps; i++) {
        const a = degToRad(start + (sweep * i) / steps);
        pts.push({ x: obj.cx + obj.rx * Math.cos(a), y: obj.cy + obj.ry * Math.sin(a) });
      }
      return pairs(pts);
    }
    case "path":
      return pathSubpaths(obj.segs).flatMap(pairs);
    case "text":
      return [];
    case "group":
      return obj.children.flatMap(collectSnapSegments);
  }
}

function pairs(pts: Point[]): Segment[] {
  const out: Segment[] = [];
  for (let i = 1; i < pts.length; i++) out.push({ a: pts[i - 1], b: pts[i] });
  return out;
}

export function nearestOnSegment(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return { ...a };
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

export function nearestSegmentSnap(p: Point, segments: Segment[], radius: number): Point | null {
  let best: Point | null = null;
  let bestD = radius;
  for (const s of segments) {
    const q = nearestOnSegment(p, s.a, s.b);
    const d = dist(p, q);
    if (d <= bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}

export function nearestSnap(
  p: Point,
  candidates: Point[],
  radius: number,
): Point | null {
  let best: Point | null = null;
  let bestD = radius;
  for (const c of candidates) {
    const d = dist(p, c);
    if (d <= bestD) {
      bestD = d;
      best = c;
    }
  }
  return best ? { ...best } : null;
}

export function hitTest(obj: IllustrationObject, p: Point, tol: number): boolean {
  if (!obj.visible) return false;
  const local = obj.rotation ? rotatePoint(p, objectCenter(obj), -obj.rotation) : p;
  switch (obj.type) {
    case "polyline":
      return hitPolyline(obj, local, tol);
    case "rectangle":
      return hitRect(obj, local, tol);
    case "ellipse":
      return hitEllipse(obj, local, tol);
    case "arc":
      return hitArc(obj, local, tol);
    case "path":
      return hitPath(obj, local, tol);
    case "text":
      return pointInBBox(local, objectBBox({ ...obj, rotation: 0 }), tol);
    case "group":
      return obj.children.some((c) => hitTest(c, p, tol));
  }
}

function hitPolyline(obj: PolylineObject, p: Point, tol: number): boolean {
  const pts = obj.closed && obj.points.length ? [...obj.points, obj.points[0]] : obj.points;
  if (obj.closed && pointInPolygon(p, obj.points)) return true;
  for (let i = 1; i < pts.length; i++) {
    if (distToSegment(p, pts[i - 1], pts[i]) <= tol + obj.stroke.width) return true;
  }
  return false;
}

function hitRect(obj: RectangleObject, p: Point, tol: number): boolean {
  const inside =
    p.x >= obj.x && p.x <= obj.x + obj.width && p.y >= obj.y && p.y <= obj.y + obj.height;
  if (inside) return true;
  const outer = inflate({ x: obj.x, y: obj.y, width: obj.width, height: obj.height }, tol + obj.stroke.width);
  return pointInBBox(p, outer);
}

function hitEllipse(obj: EllipseObject, p: Point, tol: number): boolean {
  const nx = (p.x - obj.cx) / Math.max(obj.rx, 0.001);
  const ny = (p.y - obj.cy) / Math.max(obj.ry, 0.001);
  const r = Math.hypot(nx, ny);
  if (r <= 1) return true;
  const t = (tol + obj.stroke.width) / Math.max(Math.min(obj.rx, obj.ry), 0.001);
  return Math.abs(r - 1) <= t + 0.08;
}

function hitArc(obj: ArcObject, p: Point, tol: number): boolean {
  const ang = radToDeg(Math.atan2(p.y - obj.cy, p.x - obj.cx));
  if (!angleOnArc(ang, obj.startAngle, obj.endAngle)) return false;
  const nx = (p.x - obj.cx) / Math.max(obj.rx, 0.001);
  const ny = (p.y - obj.cy) / Math.max(obj.ry, 0.001);
  const r = Math.hypot(nx, ny);
  const t = (tol + obj.stroke.width) / Math.max(Math.min(obj.rx, obj.ry), 0.001);
  return Math.abs(r - 1) <= t + 0.12;
}

function hitPath(obj: PathObject, p: Point, tol: number): boolean {
  for (const pts of pathSubpaths(obj.segs)) {
    const closed = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) <= 0.05;
    if (closed && obj.fill.kind !== "none" && pointInPolygon(p, pts)) return true;
    for (let i = 1; i < pts.length; i++) {
      if (distToSegment(p, pts[i - 1], pts[i]) <= tol + obj.stroke.width) return true;
    }
  }
  return false;
}

function pathSubpaths(segs: PathSeg[]): Point[][] {
  const paths: Point[][] = [];
  let current: Point[] = [];
  let cx = 0;
  let cy = 0;
  const pushCurrent = () => {
    if (current.length) paths.push(current);
    current = [];
  };
  for (const s of segs) {
    if (s.type === "M" && s.x != null && s.y != null) {
      pushCurrent();
      cx = s.x;
      cy = s.y;
      current.push({ x: cx, y: cy });
    } else if (s.type === "L" && s.x != null && s.y != null) {
      cx = s.x;
      cy = s.y;
      current.push({ x: cx, y: cy });
    } else if (s.type === "C" && s.x != null && s.y != null) {
      const x1 = s.x1 ?? cx;
      const y1 = s.y1 ?? cy;
      const x2 = s.x2 ?? s.x;
      const y2 = s.y2 ?? s.y;
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        current.push(cubic(cx, cy, x1, y1, x2, y2, s.x, s.y, t));
      }
      cx = s.x;
      cy = s.y;
    } else if (s.type === "Z" && current.length) {
      current.push({ ...current[0] });
    }
  }
  pushCurrent();
  return paths;
}

export function flattenPath(segs: PathSeg[]): Point[] {
  const pts: Point[] = [];
  let cx = 0;
  let cy = 0;
  for (const s of segs) {
    if (s.type === "M" && s.x != null && s.y != null) {
      cx = s.x;
      cy = s.y;
      pts.push({ x: cx, y: cy });
    } else if (s.type === "L" && s.x != null && s.y != null) {
      cx = s.x;
      cy = s.y;
      pts.push({ x: cx, y: cy });
    } else if (s.type === "C" && s.x != null && s.y != null) {
      const x1 = s.x1 ?? cx;
      const y1 = s.y1 ?? cy;
      const x2 = s.x2 ?? s.x;
      const y2 = s.y2 ?? s.y;
      for (let i = 1; i <= 12; i++) {
        const t = i / 12;
        pts.push(cubic(cx, cy, x1, y1, x2, y2, s.x, s.y, t));
      }
      cx = s.x;
      cy = s.y;
    } else if (s.type === "Z" && pts.length) {
      pts.push({ ...pts[0] });
    }
  }
  return pts;
}

function cubic(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  t: number,
): Point {
  const u = 1 - t;
  return {
    x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
    y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
  };
}

export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * dx, y: a.y + t * dy });
}

export function pointInPolygon(p: Point, pts: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function angleOnArc(angle: number, start: number, end: number): boolean {
  const a = normalizeAngle(angle);
  const s = normalizeAngle(start);
  let e = normalizeAngle(end);
  let sweep = e - s;
  if (sweep <= 0) sweep += 360;
  let d = a - s;
  if (d < 0) d += 360;
  return d <= sweep + 0.5;
}

export function arcPath(obj: ArcObject): string {
  const start = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.startAngle);
  const end = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.endAngle);
  let sweep = obj.endAngle - obj.startAngle;
  while (sweep <= 0) sweep += 360;
  const large = sweep > 180 ? 1 : 0;
  return `M ${start.x} ${start.y} A ${obj.rx} ${obj.ry} 0 ${large} 1 ${end.x} ${end.y}`;
}

export function polar(cx: number, cy: number, rx: number, ry: number, deg: number): Point {
  const a = degToRad(deg);
  return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) };
}

export function pathToD(segs: PathSeg[]): string {
  return segs
    .map((s) => {
      if (s.type === "M") return `M ${s.x} ${s.y}`;
      if (s.type === "L") return `L ${s.x} ${s.y}`;
      if (s.type === "C") return `C ${s.x1} ${s.y1} ${s.x2} ${s.y2} ${s.x} ${s.y}`;
      return "Z";
    })
    .join(" ");
}

export function parsePathD(d: string): PathSeg[] {
  const tokens = d.match(/[MmLlCcZz]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  const segs: PathSeg[] = [];
  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/^[MmLlCcZz]$/.test(tokens[i])) cmd = tokens[i++];
    if (!cmd) break;
    const rel = cmd === cmd.toLowerCase();
    const c = cmd.toUpperCase();
    if (c === "Z") {
      segs.push({ type: "Z" });
      continue;
    }
    if (c === "M") {
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      segs.push({ type: "M", x, y });
      cx = x;
      cy = y;
      cmd = rel ? "l" : "L";
    } else if (c === "L") {
      let x = num();
      let y = num();
      if (rel) {
        x += cx;
        y += cy;
      }
      segs.push({ type: "L", x, y });
      cx = x;
      cy = y;
    } else if (c === "C") {
      let x1 = num();
      let y1 = num();
      let x2 = num();
      let y2 = num();
      let x = num();
      let y = num();
      if (rel) {
        x1 += cx;
        y1 += cy;
        x2 += cx;
        y2 += cy;
        x += cx;
        y += cy;
      }
      segs.push({ type: "C", x1, y1, x2, y2, x, y });
      cx = x;
      cy = y;
    } else {
      break;
    }
  }
  return segs;
}

export function cloneObject<T extends IllustrationObject>(obj: T): T {
  return structuredClone(obj);
}

export function walkObjects(
  objects: IllustrationObject[],
  fn: (obj: IllustrationObject, parent: IllustrationObject[] | null) => void,
  parent: IllustrationObject[] | null = null,
): void {
  for (const obj of objects) {
    fn(obj, parent);
    if (obj.type === "group") walkObjects(obj.children, fn, obj.children);
  }
}

export function findObject(
  objects: IllustrationObject[],
  id: string,
): IllustrationObject | null {
  for (const obj of objects) {
    if (obj.id === id) return obj;
    if (obj.type === "group") {
      const found = findObject(obj.children, id);
      if (found) return found;
    }
  }
  return null;
}

export function physicalToMm(value: number, unit: "mm" | "in"): number {
  return unit === "in" ? value * 25.4 : value;
}

export function mmToInches(mm: number): number {
  return mm / 25.4;
}

export function gifPixelSize(width: number, height: number, unit: "mm" | "in", ppi = 300): {
  width: number;
  height: number;
} {
  const wIn = unit === "in" ? width : mmToInches(width);
  const hIn = unit === "in" ? height : mmToInches(height);
  return {
    width: Math.max(1, Math.round(wIn * ppi)),
    height: Math.max(1, Math.round(hIn * ppi)),
  };
}
