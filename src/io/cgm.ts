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
  TextObject,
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

  const hatchStyles = collectHatchStyles(doc);
  hatchStyleLookup = new Map(hatchStyles.map((s) => [hatchKey(s), s.index]));
  writeHatchStyles(cmd, hatchStyles, VDC_SCALE);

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

interface HatchDef {
  index: number;
  angle: number;
  spacing: number;
  cross: boolean;
}

function collectHatchStyles(doc: IllustrationDocument): HatchDef[] {
  const map = new Map<string, HatchDef>();
  const visit = (obj: IllustrationObject) => {
    if (obj.fill.kind === "hatch") {
      const key = `${obj.fill.hatch.angle}|${obj.fill.hatch.spacing}|${obj.fill.hatch.cross}`;
      if (!map.has(key)) {
        map.set(key, {
          index: -(map.size + 1),
          angle: obj.fill.hatch.angle,
          spacing: obj.fill.hatch.spacing,
          cross: obj.fill.hatch.cross,
        });
      }
    }
    if (obj.type === "group") obj.children.forEach(visit);
  };
  for (const layer of doc.layers) layer.objects.forEach(visit);
  return [...map.values()];
}

function hatchKey(h: { angle: number; spacing: number; cross: boolean }): string {
  return `${h.angle}|${h.spacing}|${h.cross}`;
}

function writeHatchStyles(cmd: CmdFn, styles: HatchDef[], scale: number): void {
  for (const style of styles) {
    const rad = (-style.angle * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    cmd(2, 18, (pw) => {
      pw.index(style.index);
      pw.enumerated(style.cross ? 1 : 0);
      pw.vdc(dx);
      pw.vdc(dy);
      pw.vdc(-dy);
      pw.vdc(dx);
      pw.vdc(Math.max(1, style.spacing * scale));
      pw.integer(1);
      pw.integer(1);
      pw.index(1);
    });
  }
}

type CmdFn = (cls: number, id: number, build: (pw: ParamWriter) => void) => void;
let hatchStyleLookup = new Map<string, number>();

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
    const d1 = map({ x: obj.cx + obj.rx, y: obj.cy });
    const d2 = map({ x: obj.cx, y: obj.cy - obj.ry });
    cmd(4, 17, (pw) => {
      pw.point(c.x, c.y);
      pw.point(d1.x, d1.y);
      pw.point(d2.x, d2.y);
    });
  } else if (obj.type === "arc") {
    const c = map({ x: obj.cx, y: obj.cy });
    const d1 = map({ x: obj.cx + obj.rx, y: obj.cy });
    const d2 = map({ x: obj.cx, y: obj.cy - obj.ry });
    const start = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.startAngle);
    const end = polar(obj.cx, obj.cy, obj.rx, obj.ry, obj.endAngle);
    const sv = map(start);
    const ev = map(end);
    cmd(4, 18, (pw) => {
      pw.point(c.x, c.y);
      pw.point(d1.x, d1.y);
      pw.point(d2.x, d2.y);
      pw.point(sv.x - c.x, sv.y - c.y);
      pw.point(ev.x - c.x, ev.y - c.y);
    });
  } else if (obj.type === "path") {
    writePath(cmd, obj.segs, map, obj.fill.kind !== "none");
  } else if (obj.type === "text") {
    const pos = map({ x: obj.x, y: obj.y });
    const h = obj.fontSize * unit * VDC_SCALE;
    cmd(5, 15, (pw) => pw.vdc(h));
    cmd(5, 18, (pw) => {
      pw.enumerated(obj.alignH === "centre" ? 2 : obj.alignH === "right" ? 3 : 1);
      pw.enumerated(obj.alignV === "top" ? 1 : obj.alignV === "cap" ? 2 : obj.alignV === "half" ? 3 : obj.alignV === "bottom" ? 5 : 4);
      pw.real(0);
      pw.real(0);
    });
    cmd(5, 14, (pw) => {
      const c = parseHex(obj.fill.kind === "none" ? obj.stroke.color : obj.fill.color);
      pw.colourDirect(c.r, c.g, c.b);
    });
    cmd(5, 10, (pw) => pw.index(obj.fontFamily.toLowerCase().includes("times") ? 2 : obj.fontFamily.toLowerCase().includes("courier") ? 3 : 1));
    const th = degToRad(obj.rotation);
    // Document Y is down; CGM VDC Y is up. Baseline follows SVG rotate().
    cmd(5, 16, (pw) => {
      pw.vdc(Math.sin(th) * 100);
      pw.vdc(Math.cos(th) * 100);
      pw.vdc(Math.cos(th) * 100);
      pw.vdc(-Math.sin(th) * 100);
    });
    cmd(4, 4, (pw) => {
      pw.point(pos.x, pos.y);
      pw.enumerated(1);
      pw.string(obj.text);
    });
  }
  void heightMm;
}

function writePath(cmd: CmdFn, segs: PathSeg[], map: (p: Point) => Point, filled: boolean): void {
  const closed = segs.some((s) => s.type === "Z");
  const pts: Point[] = [];
  let cx = 0;
  let cy = 0;
  let start: Point | null = null;
  for (const s of segs) {
    if (s.type === "M" && s.x != null && s.y != null) {
      cx = s.x;
      cy = s.y;
      start = { x: cx, y: cy };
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
    } else if (s.type === "Z" && start) {
      const a = map({ x: cx, y: cy });
      const b = map(start);
      pts.push(a, a, b, b);
      cx = start.x;
      cy = start.y;
    }
  }
  if (pts.length >= 4) {
    cmd(4, 26, (pw) => {
      pw.enumerated(1);
      for (const p of pts) pw.point(p.x, p.y);
    });
    return;
  }
  const flat = flattenPath(segs).map(map);
  if (flat.length >= 2) {
    cmd(4, closed || filled ? 7 : 1, (pw) => {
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
    const styles = hatchStyleLookup;
    const found = styles.get(hatchKey(obj.fill.hatch));
    cmd(5, 24, (pw) => pw.index(found ?? -1));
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
  let currentLayer: Layer = createLayer("图层 1");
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
  let textAlignH: TextObject["alignH"] = "left";
  let textAlignV: TextObject["alignV"] = "base";
  let fontIndex = 1;
  const fonts = ["Helvetica"];
  let scaleMm = 1;
  let metric = false;
  let charRotation = 0;
  const hatchDefs = new Map<number, { angle: number; spacing: number; cross: boolean }>();
  let inFigure = false;
  let figurePoints: Point[] = [];

  const pushObj = (obj: IllustrationObject) => {
    obj.stroke = createStroke({ color: lineColour, width: Math.max(lineWidth, 0.05) });
    const filledArea =
      obj.type === "rectangle" ||
      obj.type === "ellipse" ||
      (obj.type === "polyline" && obj.closed) ||
      (obj.type === "path" && obj.segs.some((s) => s.type === "Z"));
    if (filledArea && interior === 1) obj.fill = createFill({ kind: "solid", color: fillColour });
    else if (filledArea && interior === 3) {
      obj.fill = createFill({
        kind: "hatch",
        hatch: {
          index: Math.abs(hatchIndex) || 1,
          angle: hatchDefs.get(hatchIndex)?.angle ?? hatchAngle(hatchIndex),
          spacing: hatchDefs.get(hatchIndex)?.spacing ?? 2,
          cross: hatchDefs.get(hatchIndex)?.cross ?? (Math.abs(hatchIndex) === 5 || Math.abs(hatchIndex) === 6),
          color: fillColour,
        },
      });
    } else if (obj.type !== "text") obj.fill = createFill({ kind: "none" });
    if (filledArea && !edgeVisible && obj.fill.kind !== "none") obj.stroke.width = 0;
    const top = stack[stack.length - 1];
    if (top) top.children.push(obj);
    else currentLayer.objects.push(obj);
  };

  let seen = 0;
  while (r.remaining >= 2) {
    const cmd = readCommand(r);
    if (!cmd) break;
    seen += 1;
    if (seen % 25 === 0) await Promise.resolve();
    const pr = new ParamReader(cmd.params, p);
    const { cls, id } = cmd;

    if (cls === 0 && id === 1) {
      doc.name = cleanMetafileName(pr.string()) || doc.name;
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
    } else if (cls === 2 && id === 18) {
      const index = pr.index();
      const cross = pr.enumerated() === 1;
      const dx = pr.vdc();
      const dy = pr.vdc();
      pr.vdc();
      pr.vdc();
      const duty = Math.abs(pr.vdc());
      const per = vdcPerMm(extent, metric, scaleMm);
      hatchDefs.set(index, {
        angle: (Math.atan2(-dy, dx) * 180) / Math.PI,
        spacing: Math.max(0.2, duty / per),
        cross,
      });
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
    } else if (cls === 0 && id === 8) {
      inFigure = true;
      figurePoints = [];
    } else if (cls === 0 && id === 9) {
      if (figurePoints.length >= 2) {
        const mapper = makeMapper(extent, metric, scaleMm);
        pushObj(createPolyline(figurePoints.map(mapper), true));
      }
      inFigure = false;
      figurePoints = [];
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
        const layer = createLayer(node.attrs.layername?.[0] || node.id || "图层");
        layer.id = node.id || layer.id;
        layer.visible = (node.attrs.visibility?.[0] || "on") !== "off";
        layer.objects = node.children;
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(...layer.objects);
        else doc.layers.push(layer);
      } else if (node.kind === "grobject") {
        const hotspot = {
          id: node.id,
          link: node.attrs.linkuri?.[0] || "",
          screentip: node.attrs.screentip?.[0] || "",
          name: node.attrs.name?.[0] || node.attrs.linkuri?.[1] || "",
        };
        const visible = (node.attrs.visibility?.[0] || "on") !== "off";
        let placed: IllustrationObject;
        if (node.children.length === 1) {
          placed = node.children[0];
          placed.hotspot = hotspot;
          placed.visible = visible;
        } else {
          const group = createGroup(node.children, true);
          group.id = node.id;
          group.hotspot = hotspot;
          group.visible = visible;
          placed = group;
        }
        const parent = stack[stack.length - 1];
        if (parent) parent.children.push(placed);
        else currentLayer.objects.push(placed);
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
    } else if (cls === 5 && id === 18) {
      textAlignH = horizontalAlign(pr.enumerated());
      textAlignV = verticalAlign(pr.enumerated());
    } else if (cls === 5 && id === 16) {
      const upx = pr.vdc();
      const upy = pr.vdc();
      const basex = pr.vdc();
      const basey = pr.vdc();
      void upx;
      void upy;
      charRotation = (Math.atan2(-basey, basex) * 180) / Math.PI;
    } else if (inBody && cls === 4) {
      const map = makeMapper(extent, metric, scaleMm);
      if (id === 1 || id === 7) {
        const pts: Point[] = [];
        while (pr.remaining >= vdcBytes(p)) pts.push(pr.point());
        if (inFigure) figurePoints.push(...pts);
        else if (pts.length >= 2) pushObj(createPolyline(pts.map(map), id === 7));
      } else if (id === 2) {
        while (pr.remaining >= vdcBytes(p) * 2) {
          const a = map(pr.point());
          const b = map(pr.point());
          pushObj(createPolyline([a, b]));
        }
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
        const md1 = map(d1);
        const rx = Math.hypot(d1.x - c.x, d1.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const ry = Math.hypot(d2.x - c.x, d2.y - c.y) / vdcPerMm(extent, metric, scaleMm);
        const rot = radToDeg(Math.atan2(md1.y - mc.y, md1.x - mc.x));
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
        const start = ellipseParamAngle(sv.x, sv.y, d1.x - c.x, d1.y - c.y, d2.x - c.x, d2.y - c.y);
        const end = ellipseParamAngle(ev.x, ev.y, d1.x - c.x, d1.y - c.y, d2.x - c.x, d2.y - c.y);
        pushObj(createArc(mc.x, mc.y, rx, ry, start, end));
      } else if (id === 26) {
        pr.enumerated();
        const pts: Point[] = [];
        while (pr.remaining >= vdcBytes(p)) pts.push(map(pr.point()));
        const segs: PathSeg[] = [];
        for (let i = 0; i + 3 < pts.length; i += 4) {
          if (i === 0) segs.push({ type: "M", x: pts[i].x, y: pts[i].y });
          if (isStraightCubic(pts[i], pts[i + 1], pts[i + 2], pts[i + 3])) {
            segs.push({ type: "L", x: pts[i + 3].x, y: pts[i + 3].y });
          } else {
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
        }
        if (segs.length) pushObj(createPath(segs));
      } else if (id === 4 || id === 5) {
        if (id === 5) {
          pr.vdc();
          pr.vdc();
        }
        const pos = map(pr.point());
        pr.enumerated();
        const text = pr.string();
        const t = createText(pos.x, pos.y, text);
        t.fontSize = charHeight || 4;
        t.fontFamily = fonts[Math.max(0, fontIndex - 1)] || "Helvetica";
        t.fill = createFill({ kind: "solid", color: textColour });
        t.rotation = charRotation;
        t.alignH = textAlignH;
        t.alignV = textAlignV;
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
  const bits = p.vdcRealMode === "float" ? p.vdcRealWhole + p.vdcRealFrac : p.vdcRealWhole + p.vdcRealFrac;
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
  const minX = Math.min(extent.x1, extent.x2);
  const maxY = Math.max(extent.y1, extent.y2);
  // CGM VDC Y increases upward in this editor and in typical technical CGM.
  // Document Y increases downward, so the larger VDC Y is the top of the page.
  return (p) => ({
    x: (p.x - minX) / per,
    y: (maxY - p.y) / per,
  });
}

function ellipseParamAngle(
  vx: number,
  vy: number,
  d1x: number,
  d1y: number,
  d2x: number,
  d2y: number,
): number {
  const det = d1x * d2y - d1y * d2x;
  if (Math.abs(det) < 1e-9) return radToDeg(Math.atan2(-vy, vx));
  const u = (vx * d2y - vy * d2x) / det;
  const v = (d1x * vy - d1y * vx) / det;
  // Parametric angle is computed in Y-up VDC; document angles are Y-down.
  return radToDeg(-Math.atan2(v, u));
}

function isStraightCubic(p0: Point, p1: Point, p2: Point, p3: Point): boolean {
  const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const d2 = Math.hypot(p2.x - p3.x, p2.y - p3.y);
  return d1 < 0.05 && d2 < 0.05;
}

function horizontalAlign(code: number): TextObject["alignH"] {
  if (code === 2) return "centre";
  if (code === 3) return "right";
  return "left";
}

function verticalAlign(code: number): TextObject["alignV"] {
  if (code === 1) return "top";
  if (code === 2) return "cap";
  if (code === 3) return "half";
  if (code === 5) return "bottom";
  return "base";
}

function cleanMetafileName(name: string): string {
  return name.replace(/^\u001b%/g, "").replace(/^\/I/, "").replace(/^%/g, "").trim();
}

function hatchAngle(index: number): number {
  const i = Math.abs(index);
  if (i === 2) return 90;
  if (i === 3 || i === 6) return 45;
  if (i === 4) return -45;
  return 0;
}
