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
import {
  degToRad,
  flattenPath,
  objectCenter,
  polar,
  radToDeg,
  rotatePoint,
} from "../model/geometry";
import type {
  IllustrationDocument,
  IllustrationObject,
  Layer,
  PathSeg,
  Point,
} from "../model/types";
import {
  ByteReader,
  ByteWriter,
  ParamReader,
  ParamWriter,
  defaultPrecisions,
  maybeGunzip,
  parseHex,
  readCommand,
  writeCommand,
  type CgmPrecisions,
} from "./cgm-codec";

const VDC_SCALE = 100; // 0.01 mm units when exporting metric integer VDC

export function exportCgm(doc: IllustrationDocument): Uint8Array {
  const p = defaultPrecisions();
  p.integer = 16;
  p.realMode = "float";
  p.realWhole = 9;
  p.realFrac = 23;
  p.vdcType = "integer";
  p.vdcInteger = 16;
  p.colourMode = "direct";
  p.colour = 8;

  const widthMm = doc.unit === "in" ? doc.width * 25.4 : doc.width;
  const heightMm = doc.unit === "in" ? doc.height * 25.4 : doc.height;
  const maxV = Math.max(widthMm, heightMm) * VDC_SCALE;
  if (maxV > 32767) p.vdcInteger = 32;

  const w = new ByteWriter();
  const cmd = (cls: number, id: number, build: (pw: ParamWriter) => void) => {
    const pw = new ParamWriter(p);
    build(pw);
    writeCommand(w, cls, id, pw.toUint8Array());
  };

  cmd(0, 1, (pw) => pw.string(doc.name || "illustration"));
  cmd(1, 1, (pw) => pw.integer(4));
  cmd(1, 2, (pw) => pw.string('ProfileId:WebCGM;ColourClass:colour;ProfileEd:2.1;Source:cgm-svg-editor'));
  cmd(1, 3, (pw) => pw.enumerated(0)); // VDC integer
  cmd(1, 4, (pw) => pw.integer(16));
  cmd(1, 5, (pw) => {
    pw.enumerated(0); // floating
    pw.integer(9);
    pw.integer(23);
  });
  cmd(1, 6, (pw) => pw.integer(16));
  cmd(1, 7, (pw) => pw.integer(8));
  cmd(1, 8, (pw) => pw.integer(8));
  cmd(1, 11, (pw) => {
    pw.enumerated(1);
    pw.enumerated(1);
    pw.enumerated(1);
  });
  cmd(1, 12, (pw) => {
    // drawing set, drawing-plus? Use a compact element list of classes we emit
    const list: [number, number][] = [
      [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 21], [0, 22], [0, 23],
      [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 7], [1, 8], [1, 11], [1, 12], [1, 13],
      [2, 1], [2, 2], [2, 3], [2, 4], [2, 5], [2, 6], [2, 7], [2, 18],
      [3, 1],
      [4, 1], [4, 4], [4, 7], [4, 11], [4, 15], [4, 17], [4, 18], [4, 26],
      [5, 2], [5, 3], [5, 4], [5, 10], [5, 14], [5, 15], [5, 16], [5, 22], [5, 23], [5, 24], [5, 27], [5, 28], [5, 29], [5, 30],
      [9, 1],
    ];
    pw.integer(list.length);
    for (const [c, i] of list) {
      pw.index(c);
      pw.index(i);
    }
  });
  cmd(1, 13, (pw) => {
    pw.string("Helvetica");
    pw.string("Times-Roman");
    pw.string("Courier");
  });

  cmd(0, 3, (pw) => pw.string("pic1"));
  cmd(2, 1, (pw) => {
    pw.enumerated(1); // metric
    pw.real(0.01); // millimetres per VDC
  });
  cmd(2, 2, (pw) => pw.enumerated(1)); // direct colour
  cmd(2, 3, (pw) => pw.enumerated(0)); // line width absolute
  cmd(2, 4, (pw) => pw.enumerated(0));
  cmd(2, 5, (pw) => pw.enumerated(0));
  cmd(2, 6, (pw) => {
    pw.point(0, heightMm * VDC_SCALE);
    pw.point(widthMm * VDC_SCALE, 0);
  });
  const bg = parseHex(doc.background);
  cmd(2, 7, (pw) => pw.colourDirect(bg.r, bg.g, bg.b));

  // Hatch style definitions for indices 1-6 plus custom spacing via negative indices as needed
  writeStandardHatches(cmd);

  cmd(0, 4, () => undefined);

  const toV = (pt: Point): Point => ({
    x: pt.x * (doc.unit === "in" ? 25.4 : 1) * VDC_SCALE,
    y: (heightMm - pt.y * (doc.unit === "in" ? 25.4 : 1)) * VDC_SCALE,
  });

  for (const layer of doc.layers) {
    cmd(0, 21, (pw) => {
      pw.string(layer.id);
      pw.string("layer");
      pw.enumerated(0);
    });
    cmd(9, 1, (pw) => {
      pw.string("layername");
      pw.sdr([{ type: 14, values: [layer.name] }]);
    });
    cmd(9, 1, (pw) => {
      pw.string("visibility");
      pw.sdr([{ type: 14, values: [layer.visible ? "on" : "off"] }]);
    });
    cmd(0, 22, () => undefined);
    for (const obj of layer.objects) writeObject(cmd, obj, toV, doc, heightMm);
    cmd(0, 23, () => undefined);
  }

  cmd(0, 5, () => undefined);
  cmd(0, 2, () => undefined);
  return w.toUint8Array();
}

function writeStandardHatches(
  cmd: (cls: number, id: number, build: (pw: ParamWriter) => void) => void,
): void {
  const defs: { index: number; cross: boolean; dir: [number, number, number, number] }[] = [
    { index: -1, cross: false, dir: [1, 0, 0, 1] },
    { index: -2, cross: false, dir: [0, 1, 1, 0] },
    { index: -3, cross: false, dir: [1, 1, -1, 1] },
    { index: -4, cross: false, dir: [1, -1, 1, 1] },
    { index: -5, cross: true, dir: [1, 0, 0, 1] },
    { index: -6, cross: true, dir: [1, 1, 1, -1] },
  ];
  for (const d of defs) {
    cmd(2, 18, (pw) => {
      pw.index(d.index);
      pw.enumerated(d.cross ? 1 : 0);
      pw.vdc(d.dir[0]);
      pw.vdc(d.dir[1]);
      pw.vdc(d.dir[2]);
      pw.vdc(d.dir[3]);
      pw.vdc(200);
      pw.integer(1);
      pw.integer(1);
      pw.index(1);
    });
  }
}

type CmdFn = (cls: number, id: number, build: (pw: ParamWriter) => void) => void;

function writeObject(
  cmd: CmdFn,
  obj: IllustrationObject,
  toV: (p: Point) => Point,
  doc: IllustrationDocument,
  heightMm: number,
): void {
  if (obj.hotspot) {
    cmd(0, 21, (pw) => {
      pw.string(obj.hotspot!.id);
      pw.string("grobject");
      pw.enumerated(0);
    });
    if (obj.hotspot.name) {
      cmd(9, 1, (pw) => {
        pw.string("name");
        pw.sdr([{ type: 14, values: [obj.hotspot!.name] }]);
      });
    }
    if (obj.hotspot.link) {
      cmd(9, 1, (pw) => {
        pw.string("linkuri");
        pw.sdr([{ type: 14, values: [obj.hotspot!.link, obj.hotspot!.name || obj.hotspot!.id, "_blank"] }]);
      });
    }
    if (obj.hotspot.screentip) {
      cmd(9, 1, (pw) => {
        pw.string("screentip");
        pw.sdr([{ type: 14, values: [obj.hotspot!.screentip] }]);
      });
    }
    cmd(9, 1, (pw) => {
      pw.string("visibility");
      pw.sdr([{ type: 14, values: [obj.visible ? "on" : "off"] }]);
    });
    cmd(0, 22, () => undefined);
    writeGeometry(cmd, obj, toV, doc, heightMm);
    cmd(0, 23, () => undefined);
    return;
  }
  if (obj.type === "group") {
    cmd(0, 21, (pw) => {
      pw.string(obj.id);
      pw.string("grnode");
      pw.enumerated(0);
    });
    cmd(0, 22, () => undefined);
    for (const child of obj.children) writeObject(cmd, child, toV, doc, heightMm);
    cmd(0, 23, () => undefined);
    return;
  }
  writeGeometry(cmd, obj, toV, doc, heightMm);
}

function writeGeometry(
  cmd: CmdFn,
  obj: IllustrationObject,
  toV: (p: Point) => Point,
  doc: IllustrationDocument,
  heightMm: number,
): void {
  if (obj.type === "group") {
    for (const child of obj.children) writeObject(cmd, child, toV, doc, heightMm);
    return;
  }
  applyAttrs(cmd, obj);
  const unit = doc.unit === "in" ? 25.4 : 1;
  const map = (p: Point) => toV(rotateIfNeeded(obj, p));

  if (obj.type === "polyline") {
    const pts = obj.points.map(map);
    if (obj.closed || obj.fill.kind !== "none") {
      cmd(4, 7, (pw) => {
        for (const p of pts) pw.point(p.x, p.y);
      });
    } else {
      cmd(4, 1, (pw) => {
        for (const p of pts) pw.point(p.x, p.y);
      });
    }
  } else if (obj.type === "rectangle") {
    if (!obj.rotation) {
      const a = map({ x: obj.x, y: obj.y });
      const b = map({ x: obj.x + obj.width, y: obj.y + obj.height });
      cmd(4, 11, (pw) => {
        pw.point(a.x, a.y);
        pw.point(b.x, b.y);
      });
    } else {
      const corners = [
        { x: obj.x, y: obj.y },
        { x: obj.x + obj.width, y: obj.y },
        { x: obj.x + obj.width, y: obj.y + obj.height },
        { x: obj.x, y: obj.y + obj.height },
      ].map(map);
      cmd(4, 7, (pw) => {
        for (const p of corners) pw.point(p.x, p.y);
      });
    }
  } else if (obj.type === "ellipse") {
    const c = map({ x: obj.cx, y: obj.cy });
    const d1 = map(rotateIfNeeded(obj, { x: obj.cx + obj.rx, y: obj.cy }));
    const d2 = map(rotateIfNeeded(obj, { x: obj.cx, y: obj.cy - obj.ry }));
    cmd(4, 17, (pw) => {
      pw.point(c.x, c.y);
      pw.point(d1.x, d1.y);
      pw.point(d2.x, d2.y);
    });
  } else if (obj.type === "arc") {
    const c = map({ x: obj.cx, y: obj.cy });
    const d1 = map(rotateIfNeeded(obj, { x: obj.cx + obj.rx, y: obj.cy }));
    const d2 = map(rotateIfNeeded(obj, { x: obj.cx, y: obj.cy - obj.ry }));
    const start = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.startAngle);
    const end = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.endAngle);
    const sv = map(rotateIfNeeded(obj, start));
    const ev = map(rotateIfNeeded(obj, end));
    cmd(4, 18, (pw) => {
      pw.point(c.x, c.y);
      pw.point(d1.x, d1.y);
      pw.point(d2.x, d2.y);
      pw.point(sv.x - c.x, sv.y - c.y);
      pw.point(ev.x - c.x, ev.y - c.y);
    });
  } else if (obj.type === "path") {
    writePath(cmd, obj.segs, map);
  } else if (obj.type === "text") {
    const pos = map({ x: obj.x, y: obj.y });
    const h = obj.fontSize * unit * VDC_SCALE;
    cmd(5, 15, (pw) => pw.vdc(h));
    cmd(5, 14, (pw) => {
      const c = parseHex(obj.fill.kind === "none" ? obj.stroke.color : obj.fill.color);
      pw.colourDirect(c.r, c.g, c.b);
    });
    cmd(5, 10, (pw) => pw.index(obj.fontFamily.toLowerCase().includes("times") ? 2 : obj.fontFamily.toLowerCase().includes("courier") ? 3 : 1));
    if (obj.rotation) {
      const r = degToRad(-obj.rotation);
      cmd(5, 16, (pw) => {
        pw.vdc(Math.cos(r) * 100);
        pw.vdc(Math.sin(r) * 100);
        pw.vdc(-Math.sin(r) * 100);
        pw.vdc(Math.cos(r) * 100);
      });
    }
    cmd(4, 4, (pw) => {
      pw.point(pos.x, pos.y);
      pw.enumerated(1);
      pw.string(obj.text);
    });
  }
  void heightMm;
}

function writePath(cmd: CmdFn, segs: PathSeg[], map: (p: Point) => Point): void {
  const hasCurve = segs.some((s) => s.type === "C");
  if (hasCurve) {
    const pts: Point[] = [];
    let cx = 0;
    let cy = 0;
    for (const s of segs) {
      if (s.type === "M" && s.x != null && s.y != null) {
        cx = s.x;
        cy = s.y;
      } else if (s.type === "L" && s.x != null && s.y != null) {
        const a = map({ x: cx, y: cy });
        const b = map({ x: s.x, y: s.y });
        pts.push(a, a, b, b);
        cx = s.x;
        cy = s.y;
      } else if (s.type === "C" && s.x != null && s.y != null) {
        pts.push(
          map({ x: cx, y: cy }),
          map({ x: s.x1 ?? cx, y: s.y1 ?? cy }),
          map({ x: s.x2 ?? s.x, y: s.y2 ?? s.y }),
          map({ x: s.x, y: s.y }),
        );
        cx = s.x;
        cy = s.y;
      }
    }
    if (pts.length >= 4) {
      cmd(4, 26, (pw) => {
        pw.enumerated(1);
        for (const p of pts) pw.point(p.x, p.y);
      });
    }
    return;
  }
  const flat = flattenPath(segs).map(map);
  if (flat.length >= 2) {
    cmd(4, 1, (pw) => {
      for (const p of flat) pw.point(p.x, p.y);
    });
  }
}

function applyAttrs(cmd: CmdFn, obj: IllustrationObject): void {
  const stroke = parseHex(obj.stroke.color);
  cmd(5, 4, (pw) => pw.colourDirect(stroke.r, stroke.g, stroke.b));
  cmd(5, 3, (pw) => pw.vdc(Math.max(1, obj.stroke.width * VDC_SCALE)));
  cmd(5, 2, (pw) => pw.index(obj.stroke.dash.length ? 2 : 1));
  cmd(5, 29, (pw) => pw.colourDirect(stroke.r, stroke.g, stroke.b));
  cmd(5, 28, (pw) => pw.vdc(Math.max(1, obj.stroke.width * VDC_SCALE)));
  cmd(5, 30, (pw) => pw.enumerated(obj.stroke.width > 0 ? 1 : 0));
  if (obj.fill.kind === "none") {
    cmd(5, 22, (pw) => pw.enumerated(4)); // empty
  } else if (obj.fill.kind === "solid") {
    const f = parseHex(obj.fill.color);
    cmd(5, 22, (pw) => pw.enumerated(1));
    cmd(5, 23, (pw) => pw.colourDirect(f.r, f.g, f.b));
  } else {
    const f = parseHex(obj.fill.hatch.color);
    cmd(5, 22, (pw) => pw.enumerated(3));
    cmd(5, 23, (pw) => pw.colourDirect(f.r, f.g, f.b));
    const idx = obj.fill.hatch.cross ? -5 : -Math.min(6, Math.max(1, obj.fill.hatch.index || 1));
    cmd(5, 24, (pw) => pw.index(idx));
  }
}

function rotateIfNeeded(obj: IllustrationObject, p: Point): Point {
  if (!obj.rotation) return p;
  return rotatePoint(p, objectCenter(obj), obj.rotation);
}

export async function importCgm(buffer: ArrayBuffer | Uint8Array): Promise<IllustrationDocument> {
  const raw = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const data = await maybeGunzip(raw);
  const r = new ByteReader(data);
  const p = defaultPrecisions();
  const doc = createEmptyDocument();
  doc.layers = [];
  let currentLayer: Layer = createLayer("Layer 1");
  const stack: { kind: "layer" | "grobject" | "grnode" | "other"; id: string; attrs: Record<string, string[]>; children: IllustrationObject[] }[] = [];
  let inPicture = false;
  let inBody = false;
  let extent = { x1: 0, y1: 0, x2: 32767, y2: 32767 };
  let lineColour = "#000000";
  let fillColour = "#000000";
  let textColour = "#000000";
  let lineWidth = 0.35;
  let interior = 0;
  let hatchIndex = 1;
  let edgeVisible = true;
  let charHeight = 4;
  let fontIndex = 1;
  const fonts = ["Helvetica"];
  let scaleMm = 1;
  let metric = false;

  const pushObj = (obj: IllustrationObject) => {
    obj.stroke = createStroke({ color: lineColour, width: lineWidth });
    if (interior === 1) obj.fill = createFill({ kind: "solid", color: fillColour });
    else if (interior === 3) {
      obj.fill = createFill({
        kind: "hatch",
        hatch: {
          index: Math.abs(hatchIndex) || 1,
          angle: hatchAngle(hatchIndex),
          spacing: 2,
          cross: Math.abs(hatchIndex) === 5 || Math.abs(hatchIndex) === 6,
          color: fillColour,
        },
      });
    } else obj.fill = createFill({ kind: "none" });
    if (!edgeVisible && obj.fill.kind !== "none") obj.stroke.width = 0;
    const top = stack[stack.length - 1];
    if (top) top.children.push(obj);
    else currentLayer.objects.push(obj);
  };

  while (r.remaining >= 2) {
    const cmd = readCommand(r);
    if (!cmd) break;
    const pr = new ParamReader(cmd.params, p);
    const { cls, id } = cmd;

    if (cls === 0 && id === 1) {
      doc.name = pr.string() || doc.name;
    } else if (cls === 1 && id === 1) {
      /* version */
    } else if (cls === 1 && id === 3) {
      p.vdcType = pr.enumerated() === 1 ? "real" : "integer";
    } else if (cls === 1 && id === 4) {
      p.integer = pr.integer() as CgmPrecisions["integer"];
    } else if (cls === 1 && id === 5) {
      const mode = pr.enumerated();
      p.realMode = mode === 0 ? "float" : "fixed";
      p.realWhole = pr.integer();
      p.realFrac = pr.integer();
      p.vdcRealMode = p.realMode;
      p.vdcRealWhole = p.realWhole;
      p.vdcRealFrac = p.realFrac;
    } else if (cls === 1 && id === 6) {
      p.index = pr.integer();
    } else if (cls === 1 && id === 7) {
      p.colour = pr.integer();
    } else if (cls === 1 && id === 8) {
      p.colourIndex = pr.integer();
    } else if (cls === 1 && id === 13) {
      fonts.length = 0;
      while (pr.remaining > 0) fonts.push(pr.string());
    } else if (cls === 0 && id === 3) {
      inPicture = true;
      pr.string();
    } else if (cls === 2 && id === 1) {
      metric = pr.enumerated() === 1;
      scaleMm = pr.real();
    } else if (cls === 2 && id === 2) {
      p.colourMode = pr.enumerated() === 1 ? "direct" : "indexed";
    } else if (cls === 2 && id === 6) {
      const a = pr.point();
      const b = pr.point();
      extent = { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    } else if (cls === 2 && id === 7) {
      const c = pr.colour();
      doc.background = c;
    } else if (cls === 3 && id === 1) {
      p.vdcInteger = pr.integer() as 16 | 32;
    } else if (cls === 3 && id === 2) {
      const mode = pr.enumerated();
      p.vdcRealMode = mode === 0 ? "float" : "fixed";
      p.vdcRealWhole = pr.integer();
      p.vdcRealFrac = pr.integer();
    } else if (cls === 5 && id === 34) {
      const start = pr.index();
      let i = start;
      while (pr.remaining > 0) {
        const r8 = p.colour <= 8 ? cmd.params[pr.offset++] : 0;
        const g8 = p.colour <= 8 ? cmd.params[pr.offset++] : 0;
        const b8 = p.colour <= 8 ? cmd.params[pr.offset++] : 0;
        p.colourTable[i] = [r8, g8, b8];
        i++;
      }
    } else if (cls === 0 && id === 4) {
      inBody = true;
    } else if (cls === 0 && id === 21) {
      const apsId = pr.string();
      const type = pr.string();
      pr.enumerated();
      stack.push({
        kind: type === "layer" ? "layer" : type === "grobject" || type === "para" || type === "subpara" ? "grobject" : type === "grnode" ? "grnode" : "other",
        id: apsId,
        attrs: {},
        children: [],
      });
    } else if (cls === 9 && id === 1) {
      const type = pr.string();
      const sdr = pr.sdr();
      const values = sdr.flatMap((m) => m.values.map(String));
      const top = stack[stack.length - 1];
      if (top) top.attrs[type] = values;
    } else if (cls === 0 && id === 22) {
      /* body start */
    } else if (cls === 0 && id === 23) {
      const node = stack.pop();
      if (!node) continue;
      if (node.kind === "layer") {
        const layer = createLayer(node.attrs.layername?.[0] || node.id || "Layer");
        layer.id = node.id || layer.id;
        layer.visible = (node.attrs.visibility?.[0] || "on") !== "off";
        layer.objects = node.children;
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(...layer.objects);
        else doc.layers.push(layer);
      } else if (node.kind === "grobject") {
        const group = createGroup(node.children, true);
        group.id = node.id;
        group.hotspot = {
          id: node.id,
          link: node.attrs.linkuri?.[0] || "",
          screentip: node.attrs.screentip?.[0] || "",
          name: node.attrs.name?.[0] || node.attrs.linkuri?.[1] || "",
        };
        group.visible = (node.attrs.visibility?.[0] || "on") !== "off";
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(group);
        else currentLayer.objects.push(group);
      } else {
        const group = createGroup(node.children, false);
        group.id = node.id;
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(group);
        else currentLayer.objects.push(group);
      }
    } else if (cls === 5 && id === 4) {
      lineColour = pr.colour();
    } else if (cls === 5 && id === 3) {
      lineWidth = Math.max(0.05, Math.abs(pr.vdc()) / vdcPerMm(extent, metric, scaleMm));
    } else if (cls === 5 && id === 23) {
      fillColour = pr.colour();
    } else if (cls === 5 && id === 22) {
      interior = pr.enumerated();
    } else if (cls === 5 && id === 24) {
      hatchIndex = pr.index();
    } else if (cls === 5 && id === 30) {
      edgeVisible = pr.enumerated() === 1;
    } else if (cls === 5 && id === 14) {
      textColour = pr.colour();
    } else if (cls === 5 && id === 15) {
      charHeight = Math.abs(pr.vdc()) / vdcPerMm(extent, metric, scaleMm);
    } else if (cls === 5 && id === 10) {
      fontIndex = pr.index();
    } else if (inBody && cls === 4) {
      const map = makeMapper(extent, metric, scaleMm);
      if (id === 1 || id === 7) {
        const pts: Point[] = [];
        while (pr.remaining >= vdcBytes(p)) {
          const pt = pr.point();
          pts.push(map(pt));
        }
        if (pts.length >= 2) pushObj(createPolyline(pts, id === 7));
      } else if (id === 11) {
        const a = map(pr.point());
        const b = map(pr.point());
        pushObj(createRectangle(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)));
      } else if (id === 12) {
        const c = map(pr.point());
        const radius = Math.abs(pr.vdc()) / vdcPerMm(extent, metric, scaleMm);
        pushObj(createEllipse(c.x, c.y, radius, radius));
      } else if (id === 17) {
        const c = pr.point();
        const d1 = pr.point();
        const d2 = pr.point();
        const mc = map(c);
        const rx = Math.hypot(d1.x - c.x, d1.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const ry = Math.hypot(d2.x - c.x, d2.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const rot = radToDeg(Math.atan2(-(d1.y - c.y), d1.x - c.x));
        const el = createEllipse(mc.x, mc.y, rx, ry);
        el.rotation = rot;
        pushObj(el);
      } else if (id === 15) {
        const c = pr.point();
        const sx = pr.vdc();
        const sy = pr.vdc();
        const ex = pr.vdc();
        const ey = pr.vdc();
        const radius = Math.abs(pr.vdc()) / vdcPerMm(extent, metric, scaleMm);
        const mc = map(c);
        const start = radToDeg(Math.atan2(-sy, sx));
        const end = radToDeg(Math.atan2(-ey, ex));
        pushObj(createArc(mc.x, mc.y, radius, radius, start, end));
      } else if (id === 18) {
        const c = pr.point();
        const d1 = pr.point();
        const d2 = pr.point();
        const sv = pr.point();
        const ev = pr.point();
        const mc = map(c);
        const rx = Math.hypot(d1.x - c.x, d1.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const ry = Math.hypot(d2.x - c.x, d2.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const start = radToDeg(Math.atan2(-sv.y, sv.x));
        const end = radToDeg(Math.atan2(-ev.y, ev.x));
        pushObj(createArc(mc.x, mc.y, rx, ry, start, end));
      } else if (id === 26) {
        pr.enumerated();
        const pts: Point[] = [];
        while (pr.remaining >= vdcBytes(p)) pts.push(map(pr.point()));
        const segs: PathSeg[] = [];
        for (let i = 0; i + 3 < pts.length; i += 4) {
          if (i === 0) segs.push({ type: "M", x: pts[i].x, y: pts[i].y });
          segs.push({
            type: "C",
            x1: pts[i + 1].x,
            y1: pts[i + 1].y,
            x2: pts[i + 2].x,
            y2: pts[i + 2].y,
            x: pts[i + 3].x,
            y: pts[i + 3].y,
          });
        }
        if (segs.length) pushObj(createPath(segs));
      } else if (id === 4) {
        const pos = map(pr.point());
        pr.enumerated();
        const text = pr.string();
        const t = createText(pos.x, pos.y, text);
        t.fontSize = charHeight || 4;
        t.fontFamily = fonts[Math.max(0, fontIndex - 1)] || "Helvetica";
        t.fill = createFill({ kind: "solid", color: textColour });
        pushObj(t);
      }
    } else if (cls === 0 && id === 5) {
      inPicture = false;
      inBody = false;
    } else if (cls === 0 && id === 2) {
      break;
    }
    void inPicture;
  }

  if (currentLayer.objects.length && !doc.layers.includes(currentLayer)) {
    doc.layers.unshift(currentLayer);
  }
  if (!doc.layers.length) doc.layers.push(currentLayer);

  const widthV = Math.abs(extent.x2 - extent.x1);
  const heightV = Math.abs(extent.y2 - extent.y1);
  const perMm = vdcPerMm(extent, metric, scaleMm);
  doc.unit = "mm";
  doc.width = Math.max(1, widthV / perMm);
  doc.height = Math.max(1, heightV / perMm);
  return doc;
}

function vdcBytes(p: CgmPrecisions): number {
  if (p.vdcType === "integer") return (p.vdcInteger === 32 ? 4 : 2) * 2;
  const bits = p.vdcRealWhole + p.vdcRealFrac + (p.vdcRealMode === "float" ? 1 : 0);
  return (bits <= 32 ? 4 : 8) * 2;
}

function vdcPerMm(
  extent: { x1: number; y1: number; x2: number; y2: number },
  metric: boolean,
  scaleMm: number,
): number {
  if (metric && scaleMm > 0) return 1 / scaleMm;
  const span = Math.max(Math.abs(extent.x2 - extent.x1), Math.abs(extent.y2 - extent.y1), 1);
  return span / 200;
}

function makeMapper(
  extent: { x1: number; y1: number; x2: number; y2: number },
  metric: boolean,
  scaleMm: number,
): (p: Point) => Point {
  const per = vdcPerMm(extent, metric, scaleMm);
  const yUp = extent.y2 > extent.y1;
  const minX = Math.min(extent.x1, extent.x2);
  const maxY = Math.max(extent.y1, extent.y2);
  const minY = Math.min(extent.y1, extent.y2);
  return (p) => ({
    x: (p.x - minX) / per,
    y: yUp ? (maxY - p.y) / per : (p.y - minY) / per,
  });
}

function hatchAngle(index: number): number {
  const i = Math.abs(index);
  if (i === 2) return 90;
  if (i === 3 || i === 6) return 45;
  if (i === 4) return -45;
  return 0;
}
