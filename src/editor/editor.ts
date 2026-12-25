import {
  cloneDocument,
  createArc,
  createEllipse,
  createEmptyDocument,
  createGroup,
  createLayer,
  createPath,
  createPolyline,
  createRectangle,
  createText,
  deleteObjects,
  findInDocument,
} from "../model/document";
import {
  bboxCenter,
  collectSnapPoints,
  collectSnapSegments,
  hitTest,
  nearestSegmentSnap,
  nearestSnap,
  objectBBox,
  objectCenter,
  rotateObject,
  scaleObject,
  snapPoint,
  translateObject,
  unionBBox,
  type BBox,
  type Segment,
} from "../model/geometry";
import {
  addNodeOnSegment,
  deleteNode,
  hitNode,
  isNodeEditable,
  listNodes,
  moveNode,
  type NodeRef,
} from "../model/nodes";
import type {
  IllustrationDocument,
  IllustrationObject,
  PathSeg,
  Point,
  ToolId,
} from "../model/types";
type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rot";

export class Editor {
  doc: IllustrationDocument;
  tool: ToolId = "select";
  selection = new Set<string>();
  snap = true;
  grid = 5;
  zoom = 3.2;
  panX = 40;
  panY = 40;
  activeLayerId: string;
  status = "Ready";
  draft: IllustrationObject | null = null;
  hover: Point | null = null;
  selectedNode: NodeRef | null = null;
  private undoStack: IllustrationDocument[] = [];
  private redoStack: IllustrationDocument[] = [];
  private drag: null | {
    kind: "move" | "resize" | "rotate" | "pan" | "create" | "marquee" | "node";
    start: Point;
    last: Point;
    handle?: Handle;
    originBox?: BBox;
    snapshot?: IllustrationDocument;
    node?: NodeRef;
  } = null;
  private polyPoints: Point[] = [];
  private pathSegs: PathSeg[] = [];
  private listeners = new Set<() => void>();

  constructor(doc = createEmptyDocument()) {
    this.doc = doc;
    this.activeLayerId = doc.layers[0]?.id ?? "";
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify(): void {
    for (const fn of this.listeners) fn();
  }

  setDoc(doc: IllustrationDocument): void {
    this.doc = doc;
    this.selection.clear();
    this.selectedNode = null;
    this.activeLayerId = doc.layers[0]?.id ?? "";
    this.undoStack = [];
    this.redoStack = [];
    this.draft = null;
    this.status = `Opened ${doc.name}`;
    this.notify();
  }

  checkpoint(): void {
    this.undoStack.push(cloneDocument(this.doc));
    if (this.undoStack.length > 80) this.undoStack.shift();
    this.redoStack = [];
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(cloneDocument(this.doc));
    this.doc = prev;
    this.selection.clear();
    this.status = "Undo";
    this.notify();
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(cloneDocument(this.doc));
    this.doc = next;
    this.selection.clear();
    this.status = "Redo";
    this.notify();
  }

  setTool(tool: ToolId): void {
    this.tool = tool;
    this.polyPoints = [];
    this.pathSegs = [];
    this.draft = null;
    this.status = toolLabel(tool);
    this.notify();
  }

  activeLayer() {
    return this.doc.layers.find((l) => l.id === this.activeLayerId) ?? this.doc.layers[0];
  }

  selectedObjects(): IllustrationObject[] {
    const out: IllustrationObject[] = [];
    for (const id of this.selection) {
      const found = findInDocument(this.doc, id);
      if (found) out.push(found.object);
    }
    return out;
  }

  selectionBox(): BBox | null {
    const objs = this.selectedObjects();
    if (!objs.length) return null;
    let b = objectBBox(objs[0]);
    for (let i = 1; i < objs.length; i++) b = unionBBox(b, objectBBox(objs[i]));
    return b;
  }

  screenToDoc(sx: number, sy: number, rect: DOMRect): Point {
    return {
      x: (sx - rect.left - this.panX) / this.zoom,
      y: (sy - rect.top - this.panY) / this.zoom,
    };
  }

  applySnap(p: Point, ignoreSelection = false): Point {
    if (!this.snap) return p;
    const candidates: Point[] = [];
    const segments: Segment[] = [];
    for (const layer of this.doc.layers) {
      if (!layer.visible) continue;
      for (const obj of layer.objects) {
        if (ignoreSelection && this.selection.has(obj.id)) continue;
        candidates.push(...collectSnapPoints(obj));
        segments.push(...collectSnapSegments(obj));
      }
    }
    const radius = 6 / this.zoom;
    const pointHit = nearestSnap(p, candidates, radius);
    if (pointHit) return pointHit;
    const segmentHit = nearestSegmentSnap(p, segments, radius);
    if (segmentHit) return segmentHit;
    return snapPoint(p, this.grid);
  }

  editableSelection(): IllustrationObject | null {
    if (this.selection.size !== 1) return null;
    const obj = this.selectedObjects()[0];
    return obj && isNodeEditable(obj) ? obj : null;
  }

  nodePoints() {
    const obj = this.editableSelection();
    return obj ? listNodes(obj) : [];
  }

  pointerDown(p: Point, ev: { shiftKey: boolean; button: number; space: boolean }): void {
    if (ev.button === 1 || this.tool === "pan" || ev.space) {
      this.drag = { kind: "pan", start: p, last: p };
      return;
    }
    const docP = p;
    if (this.tool === "select") {
      const editable = this.editableSelection();
      if (editable) {
        const node = hitNode(editable, docP, 8 / this.zoom);
        if (node) {
          this.selectedNode = node;
          this.checkpoint();
          this.drag = { kind: "node", start: docP, last: docP, node, snapshot: cloneDocument(this.doc) };
          this.status = "Drag node — snaps to points and segments";
          this.notify();
          return;
        }
      }
      const box = this.selectionBox();
      if (box && !editable) {
        const handle = hitHandle(box, docP, 8 / this.zoom);
        if (handle) {
          this.checkpoint();
          this.drag = {
            kind: handle === "rot" ? "rotate" : "resize",
            start: docP,
            last: docP,
            handle,
            originBox: box,
            snapshot: cloneDocument(this.doc),
          };
          return;
        }
      }
      const hit = this.hit(docP);
      if (hit) {
        if (ev.shiftKey) {
          if (this.selection.has(hit.id)) this.selection.delete(hit.id);
          else this.selection.add(hit.id);
        } else if (!this.selection.has(hit.id)) {
          this.selection = new Set([hit.id]);
        }
        this.selectedNode = null;
        this.checkpoint();
        this.drag = { kind: "move", start: docP, last: docP, snapshot: cloneDocument(this.doc) };
        this.notify();
        return;
      }
      if (!ev.shiftKey) {
        this.selection.clear();
        this.selectedNode = null;
      }
      this.drag = { kind: "marquee", start: docP, last: docP };
      this.notify();
      return;
    }

    const snapped = this.applySnap(docP);
    if (this.tool === "polyline") {
      this.polyPoints.push(snapped);
      this.draft = createPolyline([...this.polyPoints]);
      this.status = "Polyline: click to add points, double-click or Enter to finish";
      this.notify();
      return;
    }
    if (this.tool === "path") {
      if (!this.pathSegs.length) this.pathSegs.push({ type: "M", x: snapped.x, y: snapped.y });
      else this.pathSegs.push({ type: "L", x: snapped.x, y: snapped.y });
      this.draft = createPath([...this.pathSegs]);
      this.status = "Path: click for corners, drag for curves, Enter to finish";
      this.drag = { kind: "create", start: snapped, last: snapped };
      this.notify();
      return;
    }
    if (this.tool === "text") {
      this.checkpoint();
      const text = createText(snapped.x, snapped.y, "Text");
      this.activeLayer()?.objects.push(text);
      this.selection = new Set([text.id]);
      this.tool = "select";
      this.status = "Text added — edit the string in Properties";
      this.notify();
      return;
    }
    this.drag = { kind: "create", start: snapped, last: snapped };
  }

  pointerMove(p: Point, screenDelta?: Point): void {
    this.hover = p;
    if (!this.drag) {
      if (this.tool === "polyline" && this.polyPoints.length) {
        this.draft = createPolyline([...this.polyPoints, this.applySnap(p)]);
        this.notify();
      }
      return;
    }
    if (this.drag.kind === "pan" && screenDelta) {
      this.panX += screenDelta.x;
      this.panY += screenDelta.y;
      this.drag.last = p;
      this.notify();
      return;
    }
    const snapped = this.tool === "select" ? p : this.applySnap(p);
    if (this.drag.kind === "create") {
      this.updateCreate(this.drag.start, snapped);
      this.drag.last = snapped;
      this.notify();
      return;
    }
    if (this.drag.kind === "marquee") {
      this.drag.last = p;
      this.notify();
      return;
    }
    if (this.drag.kind === "node" && this.drag.node) {
      const obj = this.editableSelection();
      if (obj) {
        moveNode(obj, this.drag.node, this.applySnap(p, true));
        this.drag.last = p;
        this.notify();
      }
      return;
    }
    if (this.drag.kind === "move") {
      const dx = p.x - this.drag.last.x;
      const dy = p.y - this.drag.last.y;
      for (const obj of this.selectedObjects()) translateObject(obj, dx, dy);
      this.drag.last = p;
      this.notify();
      return;
    }
    if (this.drag.kind === "resize" && this.drag.originBox && this.drag.handle && this.drag.snapshot) {
      this.doc = cloneDocument(this.drag.snapshot);
      this.resizeSelection(this.drag.originBox, this.drag.handle, snapped);
      this.notify();
      return;
    }
    if (this.drag.kind === "rotate" && this.drag.originBox && this.drag.snapshot) {
      this.doc = cloneDocument(this.drag.snapshot);
      const c = bboxCenter(this.drag.originBox);
      const a0 = Math.atan2(this.drag.start.y - c.y, this.drag.start.x - c.x);
      const a1 = Math.atan2(p.y - c.y, p.x - c.x);
      const delta = ((a1 - a0) * 180) / Math.PI;
      for (const obj of this.selectedObjects()) rotateObject(obj, c, delta);
      this.notify();
    }
  }

  pointerUp(p: Point): void {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    if (drag.kind === "create" && this.tool !== "path") {
      this.finishCreate(drag.start, this.applySnap(p));
    }
    if (drag.kind === "move" && this.snap) {
      for (const obj of this.selectedObjects()) {
        const c = objectCenter(obj);
        const s = this.applySnap(c, true);
        translateObject(obj, s.x - c.x, s.y - c.y);
      }
    }
    if (drag.kind === "marquee") {
      const box = normalizeBox(drag.start, p);
      for (const layer of this.doc.layers) {
        if (!layer.visible || layer.locked) continue;
        for (const obj of layer.objects) {
          const b = objectBBox(obj);
          if (b.x >= box.x && b.y >= box.y && b.x + b.width <= box.x + box.width && b.y + b.height <= box.y + box.height) {
            this.selection.add(obj.id);
          }
        }
      }
    }
    this.notify();
  }

  doubleClick(p?: Point): void {
    if (this.tool === "polyline") this.finishPolyline();
    if (this.tool === "path") this.finishPath();
    if (this.tool === "select" && p) this.addPointAt(p);
  }

  addPointAt(p: Point): void {
    const obj = this.editableSelection();
    if (!obj) {
      this.status = "Select a path or polyline to add a point";
      this.notify();
      return;
    }
    this.checkpoint();
    const ref = addNodeOnSegment(obj, this.applySnap(p), 8 / this.zoom);
    if (!ref) {
      this.undoStack.pop();
      this.status = "Click a segment to add a point";
      this.notify();
      return;
    }
    this.selectedNode = ref;
    this.status = "Point added";
    this.notify();
  }

  deleteSelectedNode(): boolean {
    const obj = this.editableSelection();
    if (!obj || !this.selectedNode) return false;
    this.checkpoint();
    if (!deleteNode(obj, this.selectedNode)) {
      this.undoStack.pop();
      this.status = "Need at least two points";
      this.notify();
      return true;
    }
    this.selectedNode = null;
    this.status = "Point deleted";
    this.notify();
    return true;
  }

  keyDown(key: string, ev: { ctrl: boolean; meta: boolean }): void {
    const mod = ev.ctrl || ev.meta;
    if (mod && key.toLowerCase() === "z") {
      if ((ev as { shiftKey?: boolean }).shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key.toLowerCase() === "y") {
      this.redo();
      return;
    }
    if (mod && key.toLowerCase() === "g") {
      this.groupSelection();
      return;
    }
    if (key === "Delete" || key === "Backspace") {
      if (this.deleteSelectedNode()) return;
      this.deleteSelection();
      return;
    }
    if (key === "Enter") {
      if (this.tool === "polyline") this.finishPolyline();
      if (this.tool === "path") this.finishPath();
      return;
    }
    if (key === "Escape") {
      this.polyPoints = [];
      this.pathSegs = [];
      this.draft = null;
      this.tool = "select";
      this.selectedNode = null;
      this.notify();
    }
  }

  finishPolyline(): void {
    if (this.polyPoints.length >= 2) {
      this.checkpoint();
      const obj = createPolyline([...this.polyPoints]);
      this.activeLayer()?.objects.push(obj);
      this.selection = new Set([obj.id]);
      this.status = "Polyline created";
    }
    this.polyPoints = [];
    this.draft = null;
    this.tool = "select";
    this.notify();
  }

  finishPath(): void {
    if (this.pathSegs.length >= 2) {
      this.checkpoint();
      const obj = createPath([...this.pathSegs]);
      this.activeLayer()?.objects.push(obj);
      this.selection = new Set([obj.id]);
      this.status = "Path created";
    }
    this.pathSegs = [];
    this.draft = null;
    this.tool = "select";
    this.notify();
  }

  deleteSelection(): void {
    if (!this.selection.size) return;
    this.checkpoint();
    deleteObjects(this.doc, this.selection);
    this.selection.clear();
    this.status = "Deleted";
    this.notify();
  }

  groupSelection(asHotspot = false): void {
    const layer = this.activeLayer();
    if (!layer) return;
    const ids = this.selection;
    const picked = layer.objects.filter((o) => ids.has(o.id));
    if (picked.length < (asHotspot ? 1 : 2)) {
      this.status = asHotspot ? "Select at least one object to hotspot" : "Select two or more objects to group";
      this.notify();
      return;
    }
    this.checkpoint();
    layer.objects = layer.objects.filter((o) => !ids.has(o.id));
    const group = createGroup(picked, asHotspot);
    if (asHotspot && group.hotspot) {
      group.hotspot.id = `hs-${group.id.slice(-4)}`;
      group.hotspot.screentip = "Hotspot";
    }
    layer.objects.push(group);
    this.selection = new Set([group.id]);
    this.status = asHotspot ? "Hotspot created" : "Grouped";
    this.notify();
  }

  ungroupSelection(): void {
    const layer = this.activeLayer();
    if (!layer) return;
    const groups = layer.objects.filter((o) => this.selection.has(o.id) && o.type === "group");
    if (!groups.length) return;
    this.checkpoint();
    const next: IllustrationObject[] = [];
    const newSel = new Set<string>();
    for (const obj of layer.objects) {
      if (this.selection.has(obj.id) && obj.type === "group") {
        next.push(...obj.children);
        obj.children.forEach((c) => newSel.add(c.id));
      } else next.push(obj);
    }
    layer.objects = next;
    this.selection = newSel;
    this.status = "Ungrouped";
    this.notify();
  }

  addLayer(): void {
    this.checkpoint();
    const layer = createLayer(`Layer ${this.doc.layers.length + 1}`);
    this.doc.layers.push(layer);
    this.activeLayerId = layer.id;
    this.notify();
  }

  moveLayer(id: string, dir: -1 | 1): void {
    const i = this.doc.layers.findIndex((l) => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.doc.layers.length) return;
    this.checkpoint();
    const [layer] = this.doc.layers.splice(i, 1);
    this.doc.layers.splice(j, 0, layer);
    this.notify();
  }

  marqueeBox(): BBox | null {
    if (this.drag?.kind !== "marquee") return null;
    return normalizeBox(this.drag.start, this.drag.last);
  }

  private hit(p: Point): IllustrationObject | null {
    const tol = 4 / this.zoom;
    for (let li = this.doc.layers.length - 1; li >= 0; li--) {
      const layer = this.doc.layers[li];
      if (!layer.visible || layer.locked) continue;
      for (let i = layer.objects.length - 1; i >= 0; i--) {
        if (hitTest(layer.objects[i], p, tol)) return layer.objects[i];
      }
    }
    return null;
  }

  private updateCreate(a: Point, b: Point): void {
    if (this.tool === "rectangle") {
      const box = normalizeBox(a, b);
      this.draft = createRectangle(box.x, box.y, Math.max(box.width, 0.2), Math.max(box.height, 0.2));
    } else if (this.tool === "ellipse") {
      const box = normalizeBox(a, b);
      this.draft = createEllipse(box.x + box.width / 2, box.y + box.height / 2, Math.max(box.width / 2, 0.2), Math.max(box.height / 2, 0.2));
    } else if (this.tool === "arc") {
      const rx = Math.max(Math.abs(b.x - a.x), 0.2);
      const ry = Math.max(Math.abs(b.y - a.y), 0.2);
      this.draft = createArc(a.x, a.y, rx, ry, 200, 340);
    } else if (this.tool === "path" && this.pathSegs.length) {
      const last = this.pathSegs[this.pathSegs.length - 1];
      if (Math.hypot(b.x - dragStart(this.pathSegs).x, b.y - dragStart(this.pathSegs).y) > 0.4) {
        const start = dragStart(this.pathSegs);
        this.pathSegs[this.pathSegs.length - 1] = {
          type: "C",
          x1: start.x,
          y1: start.y,
          x2: b.x,
          y2: b.y,
          x: b.x,
          y: b.y,
        };
      } else if (last.type !== "C") {
        last.x = b.x;
        last.y = b.y;
      }
      this.draft = createPath([...this.pathSegs]);
    }
  }

  private finishCreate(a: Point, b: Point): void {
    this.updateCreate(a, b);
    if (!this.draft) return;
    if (this.tool === "path") return;
    const tiny =
      (this.draft.type === "rectangle" && this.draft.width < 0.4 && this.draft.height < 0.4) ||
      (this.draft.type === "ellipse" && this.draft.rx < 0.3 && this.draft.ry < 0.3);
    if (tiny) {
      this.draft = null;
      this.notify();
      return;
    }
    this.checkpoint();
    this.activeLayer()?.objects.push(this.draft);
    this.selection = new Set([this.draft.id]);
    this.status = `${this.draft.name} created`;
    this.draft = null;
    this.tool = "select";
    this.notify();
  }

  private resizeSelection(box: BBox, handle: Handle, p: Point): void {
    let { x, y, width, height } = box;
    const right = x + width;
    const bottom = y + height;
    if (handle.includes("w")) {
      x = p.x;
      width = right - x;
    }
    if (handle.includes("e")) width = p.x - x;
    if (handle.includes("n")) {
      y = p.y;
      height = bottom - y;
    }
    if (handle.includes("s")) height = p.y - y;
    if (Math.abs(width) < 0.2 || Math.abs(height) < 0.2) return;
    const sx = width / Math.max(box.width, 0.001);
    const sy = height / Math.max(box.height, 0.001);
    const origin = {
      x: handle.includes("w") ? box.x + box.width : box.x,
      y: handle.includes("n") ? box.y + box.height : box.y,
    };
    if (handle === "n" || handle === "s") origin.x = box.x;
    if (handle === "e" || handle === "w") origin.y = box.y;
    for (const obj of this.selectedObjects()) scaleObject(obj, origin, sx, sy);
  }
}

function dragStart(segs: PathSeg[]): Point {
  const last = segs[segs.length - 1];
  return { x: last.x ?? 0, y: last.y ?? 0 };
}

function normalizeBox(a: Point, b: Point): BBox {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

function hitHandle(box: BBox, p: Point, tol: number): Handle | null {
  const handles: [Handle, number, number][] = [
    ["nw", box.x, box.y],
    ["n", box.x + box.width / 2, box.y],
    ["ne", box.x + box.width, box.y],
    ["e", box.x + box.width, box.y + box.height / 2],
    ["se", box.x + box.width, box.y + box.height],
    ["s", box.x + box.width / 2, box.y + box.height],
    ["sw", box.x, box.y + box.height],
    ["w", box.x, box.y + box.height / 2],
    ["rot", box.x + box.width / 2, box.y - 8],
  ];
  for (const [h, x, y] of handles) {
    if (Math.hypot(p.x - x, p.y - y) <= tol) return h;
  }
  return null;
}

function toolLabel(tool: ToolId): string {
  switch (tool) {
    case "select":
      return "Select, move, resize, rotate";
    case "polyline":
      return "Polyline: click points, Enter to finish";
    case "rectangle":
      return "Rectangle: drag";
    case "ellipse":
      return "Ellipse: drag";
    case "arc":
      return "Arc: drag from centre";
    case "path":
      return "Path: click or drag, Enter to finish";
    case "text":
      return "Text: click to place";
    case "pan":
      return "Pan";
  }
}
