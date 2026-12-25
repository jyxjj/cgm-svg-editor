import {
  attachHotspot,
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
  findHotspotLabel,
  findInDocument,
  hotspotNumber,
  listHotspots,
  locateObject,
  nextHotspotId,
  nextHotspotNumber,
  reidentify,
  setHotspotNumber,
  siblingSelection,
} from "../model/document";
import {
  bboxCenter,
  collectSnapPoints,
  collectSnapSegments,
  dist,
  hitTest,
  nearestSegmentSnap,
  nearestSnap,
  objectBBox,
  objectIntersectsBox,
  pointInBBox,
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
  convertSegmentToCurve,
  convertSegmentToLine,
  deleteNode,
  hitNode,
  isNodeEditable,
  listNodes,
  moveNode,
  pathHandleLines,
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
  status = "就绪";
  draft: IllustrationObject | null = null;
  hover: Point | null = null;
  selectedNode: NodeRef | null = null;
  contextPoint: Point | null = null;
  editingTextId: string | null = null;
  private undoStack: IllustrationDocument[] = [];
  private redoStack: IllustrationDocument[] = [];
  private clipboard: IllustrationObject[] = [];
  private lastUngroup: { childIds: string[]; parentId: string | null } | null = null;
  private drag: null | {
    kind: "move" | "resize" | "rotate" | "pan" | "create" | "marquee" | "node";
    start: Point;
    last: Point;
    handle?: Handle;
    originBox?: BBox;
    snapshot?: IllustrationDocument;
    node?: NodeRef;
  } = null;
  private snapCache: { ignoreSelection: boolean; candidates: Point[]; segments: Segment[] } | null = null;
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

  notify(kind: "full" | "geometry" | "overlay" = "full"): void {
    if (kind === "full" || this.pendingView === "full") this.pendingView = "full";
    else if (kind === "geometry" || this.pendingView === "geometry") this.pendingView = "geometry";
    else this.pendingView = "overlay";
    for (const fn of this.listeners) fn();
  }

  takePendingView(): "full" | "geometry" | "overlay" {
    const kind = this.pendingView;
    this.pendingView = "overlay";
    return kind;
  }

  dragKind(): string | null {
    return this.drag?.kind ?? null;
  }

  previewMove(): Point {
    if (this.drag?.kind !== "move") return { x: 0, y: 0 };
    return { x: this.drag.last.x - this.drag.start.x, y: this.drag.last.y - this.drag.start.y };
  }

  private pendingView: "full" | "geometry" | "overlay" = "full";
  private hoverListeners = new Set<() => void>();

  subscribeHover(fn: () => void): () => void {
    this.hoverListeners.add(fn);
    return () => this.hoverListeners.delete(fn);
  }

  notifyHover(): void {
    for (const fn of this.hoverListeners) fn();
  }

  setDoc(doc: IllustrationDocument): void {
    this.doc = doc;
    this.selection.clear();
    this.selectedNode = null;
    this.activeLayerId = doc.layers[0]?.id ?? "";
    this.undoStack = [];
    this.redoStack = [];
    this.draft = null;
    this.status = `已打开 ${doc.name}`;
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
    this.status = "已撤销";
    this.notify();
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(cloneDocument(this.doc));
    this.doc = next;
    this.selection.clear();
    this.status = "已重做";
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
    if (!this.selection.size) return [];
    const out: IllustrationObject[] = [];
    const visit = (objects: IllustrationObject[]) => {
      for (const obj of objects) {
        if (this.selection.has(obj.id)) out.push(obj);
        if (obj.type === "group") visit(obj.children);
      }
    };
    for (const layer of this.doc.layers) visit(layer.objects);
    return out;
  }

  selectionBox(): BBox | null {
    const objs = this.selectedObjects();
    if (!objs.length) return null;
    let b = objectBBox(objs[0]);
    for (let i = 1; i < objs.length; i++) b = unionBBox(b, objectBBox(objs[i]));
    const preview = this.previewMove();
    if (preview.x || preview.y) {
      return { x: b.x + preview.x, y: b.y + preview.y, width: b.width, height: b.height };
    }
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
    if (!this.drag) this.snapCache = null;
    if (!this.snapCache || this.snapCache.ignoreSelection !== ignoreSelection) {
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
      this.snapCache = { ignoreSelection, candidates, segments };
    }
    const candidates = this.snapCache.candidates;
    const segments = this.snapCache.segments;
    const radius = 6 / this.zoom;
    const pointHit = nearestSnap(p, candidates, radius);
    if (pointHit) return pointHit;
    const segmentHit = nearestSegmentSnap(p, segments, radius);
    if (segmentHit) return segmentHit;
    const gridHit = snapPoint(p, this.grid);
    return dist(p, gridHit) <= radius ? gridHit : p;
  }

  editableSelection(): IllustrationObject | null {
    if (this.selection.size !== 1) return null;
    const obj = this.selectedObjects()[0];
    return obj && isNodeEditable(obj) ? obj : null;
  }

  nodePoints() {
    const obj = this.editableSelection();
    const nodes = obj ? listNodes(obj) : [];
    const preview = this.previewMove();
    if (!preview.x && !preview.y) return nodes;
    return nodes.map((node) => ({ ...node, point: { x: node.point.x + preview.x, y: node.point.y + preview.y } }));
  }

  pointerDown(p: Point, ev: { shiftKey: boolean; button: number; space: boolean }): void {
    if (ev.button === 2) return;
    if (ev.button === 1 || this.tool === "pan" || ev.space) {
      this.drag = { kind: "pan", start: p, last: p };
      return;
    }
    const docP = p;
    if (this.tool === "select") {
      const editable = this.editableSelection();
      const hitBeforeNode = this.hit(docP);
      if (editable && this.selection.has(editable.id) && ev.shiftKey) {
        this.addPointAt(docP);
        return;
      }
      if (editable && this.selection.has(editable.id)) {
        const node = hitNode(editable, docP, 7 / this.zoom);
        if (node && (!hitBeforeNode || hitBeforeNode.id === editable.id)) {
          this.selectedNode = node;
          this.checkpoint();
          this.drag = { kind: "node", start: docP, last: docP, node, snapshot: cloneDocument(this.doc) };
          this.status = "拖动节点改变线段或曲线";
          this.notify("overlay");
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
        this.drag = { kind: "move", start: docP, last: docP };
        this.notify("overlay");
        return;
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
      const selectedBox = this.selectionBox();
      if (selectedBox && pointInBBox(docP, selectedBox, 2 / this.zoom)) {
        this.selectedNode = null;
        this.checkpoint();
        this.drag = { kind: "move", start: docP, last: docP };
        this.notify("overlay");
        return;
      }
      if (!ev.shiftKey) {
        this.selection.clear();
        this.selectedNode = null;
      }
      this.drag = { kind: "marquee", start: docP, last: docP };
      this.notify("overlay");
      return;
    }

    const snapped = this.applySnap(docP);
    if (this.tool === "polyline") {
      this.polyPoints.push(snapped);
      this.draft = createPolyline([...this.polyPoints]);
      this.status = "折线：单击添加点，双击或按 Enter 结束";
      this.notify();
      return;
    }
    if (this.tool === "path") {
      if (!this.pathSegs.length) this.pathSegs.push({ type: "M", x: snapped.x, y: snapped.y });
      else this.pathSegs.push({ type: "L", x: snapped.x, y: snapped.y });
      this.draft = createPath([...this.pathSegs]);
      this.status = "路径：单击画折角，拖动画曲线，按 Enter 结束";
      this.drag = { kind: "create", start: snapped, last: snapped };
      this.notify();
      return;
    }
    if (this.tool === "text") {
      this.checkpoint();
      const text = createText(snapped.x, snapped.y, "文字");
      this.activeLayer()?.objects.push(text);
      this.selection = new Set([text.id]);
      this.tool = "select";
      this.status = "已添加文字，请在属性中修改内容";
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
      } else {
        this.notifyHover();
      }
      return;
    }
    if (this.drag.kind === "pan" && screenDelta) {
      this.panX += screenDelta.x;
      this.panY += screenDelta.y;
      this.drag.last = p;
      this.notify("overlay");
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
      this.notify("overlay");
      return;
    }
    if (this.drag.kind === "node" && this.drag.node) {
      const obj = this.editableSelection();
      if (obj) {
        moveNode(obj, this.drag.node, this.applySnap(p, true));
        this.drag.last = p;
        this.notify("geometry");
      }
      return;
    }
    if (this.drag.kind === "move") {
      this.drag.last = p;
      this.notify("geometry");
      return;
    }
    if (this.drag.kind === "resize" && this.drag.originBox && this.drag.handle && this.drag.snapshot) {
      this.restoreSelectionFromSnapshot();
      this.resizeSelection(this.drag.originBox, this.drag.handle, snapped);
      this.notify("geometry");
      return;
    }
    if (this.drag.kind === "rotate" && this.drag.originBox && this.drag.snapshot) {
      this.restoreSelectionFromSnapshot();
      const c = bboxCenter(this.drag.originBox);
      const a0 = Math.atan2(this.drag.start.y - c.y, this.drag.start.x - c.x);
      const a1 = Math.atan2(p.y - c.y, p.x - c.x);
      const delta = ((a1 - a0) * 180) / Math.PI;
      for (const obj of this.selectedObjects()) rotateObject(obj, c, delta);
      this.notify("geometry");
    }
  }

  pointerUp(p: Point): void {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    this.snapCache = null;
    if (drag.kind === "create" && this.tool !== "path") {
      this.finishCreate(drag.start, this.applySnap(p));
    }
    if (drag.kind === "move") {
      const dx = drag.last.x - drag.start.x;
      const dy = drag.last.y - drag.start.y;
      if (dx || dy) {
        for (const obj of this.selectedObjects()) translateObject(obj, dx, dy);
      }
    }
    if (drag.kind === "move" && this.snap) {
      const box = this.selectionBox();
      if (box) {
        const c = bboxCenter(box);
        const s = this.applySnap(c, true);
        const dx = s.x - c.x;
        const dy = s.y - c.y;
        if (dx || dy) {
          for (const obj of this.selectedObjects()) translateObject(obj, dx, dy);
        }
      }
    }
    if (drag.kind === "marquee") {
      const box = normalizeBox(drag.start, p);
      if (box.width > 0.2 || box.height > 0.2) {
        for (const layer of this.doc.layers) {
          if (!layer.visible || layer.locked) continue;
          for (const obj of layer.objects) {
            if (isPageBackground(obj, this.doc)) continue;
            if (objectIntersectsBox(obj, box)) this.selection.add(obj.id);
          }
        }
        this.status = this.selection.size ? `已圈选 ${this.selection.size} 个对象` : "圈选范围内没有对象";
      }
    }
    if (drag.kind === "move" || drag.kind === "node" || drag.kind === "resize" || drag.kind === "rotate") this.notify("geometry");
    else if (drag.kind === "pan" || drag.kind === "marquee") this.notify("overlay");
    else this.notify();
  }

  doubleClick(p?: Point): void {
    if (this.tool === "polyline") this.finishPolyline();
    if (this.tool === "path") this.finishPath();
    if (this.tool === "select" && p) {
      const hit = this.hit(p);
      if (hit) {
        if (!this.selection.has(hit.id)) this.selection = new Set([hit.id]);
        if (this.beginTextEdit(hit)) return;
      }
      this.addPointAt(p);
    }
  }

  beginTextEdit(target?: IllustrationObject | null): boolean {
    const obj = target ?? this.selectedObjects()[0] ?? null;
    if (!obj) return false;
    const text = obj.type === "text" ? obj : findHotspotLabel(obj);
    if (!text) return false;
    this.editingTextId = text.id;
    this.status = obj.hotspot ? "修改热点号，按 Enter 确认" : "编辑文字，按 Enter 确认";
    this.notify();
    return true;
  }

  commitTextEdit(value: string): void {
    if (!this.editingTextId) return;
    const found = findInDocument(this.doc, this.editingTextId);
    this.editingTextId = null;
    if (!found || found.object.type !== "text") {
      this.notify();
      return;
    }
    this.checkpoint();
    found.object.text = value;
    found.object.name = value;
    const host = this.hotspotHost(found.object.id);
    if (host?.hotspot) setHotspotNumber(host, value);
    this.status = host?.hotspot ? `热点号已改为 ${value}` : "已修改文字";
    this.notify();
  }

  cancelTextEdit(): void {
    this.editingTextId = null;
    this.notify();
  }

  hotspotHost(id: string): IllustrationObject | null {
    const loc = locateObject(this.doc, id);
    if (!loc) return null;
    if (loc.object.hotspot) return loc.object;
    let parent = loc.parent;
    while (parent) {
      if (parent.hotspot) return parent;
      const up = locateObject(this.doc, parent.id);
      parent = up?.parent ?? null;
    }
    return loc.object.hotspot ? loc.object : this.selectedObjects().find((o) => o.hotspot) ?? null;
  }

  addPointAt(p: Point): void {
    const obj = this.editableSelection();
    if (!obj) {
      this.status = "请先选择路径或折线，再添加点";
      this.notify();
      return;
    }
    this.checkpoint();
    const ref = addNodeOnSegment(obj, this.applySnap(p), 8 / this.zoom);
    if (!ref) {
      this.undoStack.pop();
      this.status = "请单击线段以添加点";
      this.notify();
      return;
    }
    this.selectedNode = ref;
    this.status = "已添加点，可继续拉点调整";
    this.notify();
  }

  convertSelectionToCurve(p?: Point): void {
    const found = this.selectedObjects()[0] ? findInDocument(this.doc, this.selectedObjects()[0].id) : null;
    if (!found || (found.object.type !== "polyline" && found.object.type !== "path")) {
      this.status = "请先选择线段或路径，再转为曲线";
      this.notify();
      return;
    }
    this.checkpoint();
    const at = p ?? this.contextPoint ?? objectCenterFallback(found.object);
    const path = convertSegmentToCurve(found.object, at, 10 / this.zoom);
    if (!path) {
      this.undoStack.pop();
      this.status = "请在要转换的线段上操作";
      this.notify();
      return;
    }
    if (found.object.type === "polyline") {
      const index = found.siblings.findIndex((item) => item.id === found.object.id);
      if (index >= 0) found.siblings[index] = path;
    }
    this.selection = new Set([path.id]);
    this.status = "已转为贝塞尔曲线，拖动圆点控制柄调整弯曲";
    this.notify();
  }

  convertSelectionToLine(p?: Point): void {
    const obj = this.editableSelection();
    if (!obj || obj.type !== "path") {
      this.status = "请先选择曲线";
      this.notify();
      return;
    }
    this.checkpoint();
    if (!convertSegmentToLine(obj, p ?? this.contextPoint ?? objectCenterFallback(obj), 10 / this.zoom)) {
      this.undoStack.pop();
      this.status = "请在曲线段上转为直线";
      this.notify();
      return;
    }
    this.status = "已转为直线";
    this.notify();
  }

  handleLines() {
    const obj = this.editableSelection();
    const lines = obj?.type === "path" ? pathHandleLines(obj) : [];
    const preview = this.previewMove();
    if (!preview.x && !preview.y) return lines;
    return lines.map((line) => ({
      a: { x: line.a.x + preview.x, y: line.a.y + preview.y },
      b: { x: line.b.x + preview.x, y: line.b.y + preview.y },
    }));
  }

  private restoreSelectionFromSnapshot(): void {
    const snapshot = this.drag?.snapshot;
    if (!snapshot) return;
    for (const id of this.selection) {
      const src = findInDocument(snapshot, id);
      const dst = findInDocument(this.doc, id);
      if (!src || !dst) continue;
      dst.siblings[dst.siblings.indexOf(dst.object)] = structuredClone(src.object);
    }
  }

  deleteSelectedNode(): boolean {
    const obj = this.editableSelection();
    if (!obj || !this.selectedNode) return false;
    this.checkpoint();
    if (!deleteNode(obj, this.selectedNode)) {
      this.undoStack.pop();
      this.status = "至少需要保留两个点";
      this.notify();
      return true;
    }
    this.selectedNode = null;
    this.status = "已删除点";
    this.notify();
    return true;
  }

  keyDown(key: string, ev: { ctrl: boolean; meta: boolean; shiftKey?: boolean }): void {
    const mod = ev.ctrl || ev.meta;
    if (this.editingTextId) {
      if (key === "Escape") this.cancelTextEdit();
      return;
    }
    if (mod && key.toLowerCase() === "z") {
      if (ev.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key.toLowerCase() === "y") {
      this.redo();
      return;
    }
    if (mod && key.toLowerCase() === "g") {
      if (ev.shiftKey) this.ungroupSelection();
      else this.groupSelection();
      return;
    }
    if (mod && key.toLowerCase() === "a") {
      this.selectAll();
      return;
    }
    if (mod && key.toLowerCase() === "c") {
      this.copySelection();
      return;
    }
    if (mod && key.toLowerCase() === "x") {
      this.cutSelection();
      return;
    }
    if (mod && key.toLowerCase() === "v") {
      this.pasteClipboard();
      return;
    }
    if (mod && key.toLowerCase() === "d") {
      this.duplicateSelection();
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
      if (this.tool === "select") this.beginTextEdit();
      return;
    }
    if (key === "Escape") {
      this.polyPoints = [];
      this.pathSegs = [];
      this.draft = null;
      this.tool = "select";
      this.selectedNode = null;
      this.notify();
      return;
    }
    const step = (ev.shiftKey ? 10 : 1) * (this.snap ? this.grid : 1);
    if (key === "ArrowLeft") this.nudgeSelection(-step, 0);
    if (key === "ArrowRight") this.nudgeSelection(step, 0);
    if (key === "ArrowUp") this.nudgeSelection(0, -step);
    if (key === "ArrowDown") this.nudgeSelection(0, step);
  }

  finishPolyline(): void {
    if (this.polyPoints.length >= 2) {
      this.checkpoint();
      const obj = createPolyline([...this.polyPoints]);
      this.activeLayer()?.objects.push(obj);
      this.selection = new Set([obj.id]);
      this.status = "已创建折线";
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
      this.status = "已创建路径";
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
    this.status = "已删除";
    this.notify();
  }

  groupSelection(asHotspot = false): void {
    const pack = siblingSelection(this.doc, this.selection);
    if (!pack) {
      this.status = "只能组合同一层级、同一父对象下的图形";
      this.notify();
      return;
    }
    const picked = pack.objects;
    if (picked.length < (asHotspot ? 1 : 2)) {
      this.status = asHotspot ? "请至少选择一个对象以创建热点" : "请至少选择两个对象以组合";
      this.notify();
      return;
    }
    this.checkpoint();
    const firstIndex = Math.min(...picked.map((obj) => pack.list.indexOf(obj)));
    const insertAt = pack.list.slice(0, firstIndex).filter((obj) => !this.selection.has(obj.id)).length;
    const remain = pack.list.filter((obj) => !this.selection.has(obj.id));
    const group = createGroup(picked, asHotspot);
    if (asHotspot) {
      const number = hotspotNumber(group) || nextHotspotNumber(this.doc);
      if (!hotspotNumber(group)) this.ensureHotspotLabel(group, number);
      attachHotspot(group, nextHotspotId(this.doc), number);
    }
    remain.splice(insertAt, 0, group);
    pack.list.length = 0;
    pack.list.push(...remain);
    this.activeLayerId = pack.layer.id;
    this.selection = new Set([group.id]);
    this.lastUngroup = null;
    this.status = asHotspot ? `已创建热点 ${hotspotNumber(group)}` : "已组合";
    this.notify();
  }

  ungroupSelection(): void {
    const pack = siblingSelection(this.doc, this.selection);
    const groups = (pack?.objects ?? this.selectedObjects()).filter((o) => o.type === "group");
    if (!groups.length) {
      this.status = "请选择要取消的组合或热点";
      this.notify();
      return;
    }
    this.checkpoint();
    const newSel = new Set<string>();
    const childIds: string[] = [];
    for (const group of groups) {
      const loc = locateObject(this.doc, group.id);
      if (!loc || group.type !== "group") continue;
      loc.list.splice(loc.index, 1, ...group.children);
      group.children.forEach((c) => {
        newSel.add(c.id);
        childIds.push(c.id);
      });
    }
    this.selection = newSel;
    this.lastUngroup = { childIds, parentId: pack?.parent?.id ?? null };
    this.status = "已取消组合";
    this.notify();
  }

  regroupSelection(): void {
    if (!this.lastUngroup?.childIds.length) {
      this.status = "没有可重新组合的对象";
      this.notify();
      return;
    }
    const ids = new Set(this.lastUngroup.childIds);
    const stillThere = this.lastUngroup.childIds.every((id) => locateObject(this.doc, id));
    if (!stillThere) {
      this.status = "原组合对象已变化，无法重新组合";
      this.notify();
      return;
    }
    this.selection = ids;
    this.groupSelection(false);
  }

  selectAll(): void {
    const ids = new Set<string>();
    for (const layer of this.doc.layers) {
      if (!layer.visible || layer.locked) continue;
      for (const obj of layer.objects) ids.add(obj.id);
    }
    this.selection = ids;
    this.status = `已选择 ${ids.size} 个对象`;
    this.notify();
  }

  copySelection(): void {
    this.clipboard = this.selectedObjects().map((obj) => reidentify(obj));
    this.status = this.clipboard.length ? `已复制 ${this.clipboard.length} 个对象` : "没有可复制的对象";
    this.notify();
  }

  cutSelection(): void {
    if (!this.selection.size) return;
    this.copySelection();
    this.deleteSelection();
    this.status = "已剪切";
    this.notify();
  }

  pasteClipboard(): void {
    if (!this.clipboard.length) {
      this.status = "剪贴板为空";
      this.notify();
      return;
    }
    this.checkpoint();
    const copies = this.clipboard.map((obj) => reidentify(obj));
    for (const obj of copies) translateObject(obj, 5, 5);
    const layer = this.activeLayer();
    layer?.objects.push(...copies);
    this.selection = new Set(copies.map((obj) => obj.id));
    this.status = "已粘贴";
    this.notify();
  }

  duplicateSelection(): void {
    if (!this.selection.size) return;
    this.copySelection();
    this.pasteClipboard();
    this.status = "已克隆";
    this.notify();
  }

  nudgeSelection(dx: number, dy: number): void {
    if (!this.selection.size) return;
    this.checkpoint();
    for (const obj of this.selectedObjects()) translateObject(obj, dx, dy);
    this.status = `已移动 ${dx.toFixed(2)}, ${dy.toFixed(2)} ${this.doc.unit}`;
    this.notify();
  }

  moveSelectionTo(x: number, y: number): void {
    const box = this.selectionBox();
    if (!box) return;
    this.nudgeSelection(x - box.x, y - (box.y + box.height));
  }

  shiftSelection(dx: number, dy: number): void {
    this.nudgeSelection(dx, dy);
  }

  changeOrder(mode: "front" | "back" | "forward" | "backward"): void {
    const pack = siblingSelection(this.doc, this.selection);
    if (!pack || !pack.objects.length) return;
    this.checkpoint();
    const selected = new Set(pack.objects.map((o) => o.id));
    if (mode === "front") {
      const keep = pack.list.filter((o) => !selected.has(o.id));
      pack.list.length = 0;
      pack.list.push(...keep, ...pack.objects);
    } else if (mode === "back") {
      const keep = pack.list.filter((o) => !selected.has(o.id));
      pack.list.length = 0;
      pack.list.push(...pack.objects, ...keep);
    } else if (mode === "forward") {
      for (let i = pack.list.length - 2; i >= 0; i--) {
        if (selected.has(pack.list[i].id) && !selected.has(pack.list[i + 1].id)) {
          [pack.list[i], pack.list[i + 1]] = [pack.list[i + 1], pack.list[i]];
        }
      }
    } else {
      for (let i = 1; i < pack.list.length; i++) {
        if (selected.has(pack.list[i].id) && !selected.has(pack.list[i - 1].id)) {
          [pack.list[i], pack.list[i - 1]] = [pack.list[i - 1], pack.list[i]];
        }
      }
    }
    this.status = "已调整叠放顺序";
    this.notify();
  }

  applyHotspotNumber(value: string): void {
    const targets = this.selectedObjects();
    if (!targets.length) {
      this.status = "请先选择热点";
      this.notify();
      return;
    }
    this.checkpoint();
    let changed = 0;
    for (const obj of targets) {
      let host = obj.hotspot ? obj : this.hotspotHost(obj.id) ?? obj;
      if (!findHotspotLabel(host) && host.type !== "text") {
        this.ensureHotspotLabel(host, value);
        host = this.selectedObjects()[0] ?? host;
      }
      if (setHotspotNumber(host, value)) changed += 1;
    }
    if (!changed) {
      this.undoStack.pop();
      this.status = "当前选择没有可修改的热点号";
      this.notify();
      return;
    }
    this.status = `热点号已改为 ${value}`;
    this.notify();
  }

  applyHotspotId(value: string): void {
    const obj = this.selectedObjects()[0];
    if (!obj) return;
    const host = obj.hotspot ? obj : this.hotspotHost(obj.id);
    if (!host) return;
    this.checkpoint();
    if (!host.hotspot) attachHotspot(host, value.trim() || nextHotspotId(this.doc), hotspotNumber(host) || nextHotspotNumber(this.doc));
    else host.hotspot.id = value.trim() || host.hotspot.id;
    this.status = `热点 ID 已改为 ${host.hotspot?.id}`;
    this.notify();
  }

  convertToHotspot(): void {
    const selected = this.selectedObjects();
    if (!selected.length) {
      this.status = "请先选择要做成热点的对象";
      this.notify();
      return;
    }
    if (selected.length === 1 && selected[0].hotspot) {
      this.beginTextEdit(selected[0]);
      return;
    }
    if (selected.length === 1) {
      this.checkpoint();
      let obj = selected[0];
      const number = hotspotNumber(obj) || nextHotspotNumber(this.doc);
      if (!findHotspotLabel(obj) && obj.type !== "text") {
        this.ensureHotspotLabel(obj, number);
        obj = this.selectedObjects()[0] ?? obj;
      }
      attachHotspot(obj, nextHotspotId(this.doc), number);
      this.selection = new Set([obj.id]);
      this.status = `已创建热点 ${number}`;
      this.notify();
      return;
    }
    this.groupSelection(true);
  }

  removeHotspot(): void {
    const selected = this.selectedObjects().filter((o) => o.hotspot);
    if (!selected.length) {
      this.status = "请选择热点";
      this.notify();
      return;
    }
    this.checkpoint();
    for (const obj of selected) {
      obj.hotspot = null;
      if (obj.name === "热点") obj.name = "组合";
    }
    this.status = "已取消热点";
    this.notify();
  }

  hotspots(): IllustrationObject[] {
    return listHotspots(this.doc);
  }

  selectHotspot(id: string): void {
    const found = this.hotspots().find((o) => o.hotspot?.id === id || o.id === id);
    if (!found) return;
    this.selection = new Set([found.id]);
    this.status = `已选择热点 ${hotspotNumber(found) || found.hotspot?.id}`;
    this.notify();
  }

  hitObject(p: Point): IllustrationObject | null {
    return this.hit(p);
  }

  private ensureHotspotLabel(obj: IllustrationObject, number: string): void {
    const box = objectBBox(obj);
    const text = createText(box.x + box.width + 1, box.y + box.height, number);
    text.fontSize = 3.5;
    text.name = number;
    if (obj.type === "group") obj.children.push(text);
    else {
      const loc = locateObject(this.doc, obj.id);
      if (!loc) return;
      const group = createGroup([obj, text], false);
      loc.list.splice(loc.index, 1, group);
      this.selection = new Set([group.id]);
    }
  }

  addLayer(): void {
    this.checkpoint();
    const layer = createLayer(`图层 ${this.doc.layers.length + 1}`);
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
        const obj = layer.objects[i];
        if (isPageBackground(obj, this.doc)) continue;
        if (hitTest(obj, p, tol)) return obj;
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
    this.status = `已创建${this.draft.name}`;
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

function objectCenterFallback(obj: IllustrationObject): Point {
  const box = objectBBox(obj);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function isPageBackground(obj: IllustrationObject, doc: IllustrationDocument): boolean {
  if (obj.fill.kind !== "solid") return false;
  if (obj.fill.color.toLowerCase() !== doc.background.toLowerCase()) return false;
  const box = objectBBox(obj);
  return box.width >= doc.width * 0.95 && box.height >= doc.height * 0.95;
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
      return "选择、移动、缩放、旋转";
    case "polyline":
      return "折线：单击加点，按 Enter 结束";
    case "rectangle":
      return "矩形：拖动绘制";
    case "ellipse":
      return "椭圆：拖动绘制";
    case "arc":
      return "圆弧：从圆心拖动";
    case "path":
      return "路径：单击或拖动，按 Enter 结束";
    case "text":
      return "文字：单击放置";
    case "pan":
      return "平移";
  }
}
