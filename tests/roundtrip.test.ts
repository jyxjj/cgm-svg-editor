import { describe, expect, it } from "vitest";
import { createEllipse, createEmptyDocument, createGroup, createPath, createPolyline, createRectangle, createText } from "../src/model/document";
import { addNodeOnSegment, deleteNode, listNodes, moveNode } from "../src/model/nodes";
import { collectSnapSegments, nearestSegmentSnap } from "../src/model/geometry";
import { gifPixelSize } from "../src/model/geometry";
import { exportCgm, importCgm } from "../src/io/cgm";
import { encodeGif, readGifSize } from "../src/io/gif";
import { exportSvg, importSvg } from "../src/io/svg";
import { ByteWriter, ParamWriter, defaultPrecisions, writeCommand } from "../src/io/cgm-codec";

function sampleDoc() {
  const doc = createEmptyDocument();
  doc.name = "Roundtrip";
  doc.width = 200;
  doc.height = 150;
  const rect = createRectangle(10, 12, 40, 24);
  rect.fill.kind = "hatch";
  rect.fill.hatch.angle = 45;
  rect.fill.hatch.spacing = 2.5;
  rect.fill.hatch.cross = true;
  rect.hotspot = { id: "pump", link: "https://example.com/pump", screentip: "Pump", name: "Pump" };
  const ell = createEllipse(90, 40, 18, 12);
  ell.fill.kind = "solid";
  ell.fill.color = "#336699";
  const text = createText(10, 80, "NOTE");
  const group = createGroup([ell, text], false);
  doc.layers[0].objects.push(rect, group);
  const layer2 = { ...doc.layers[0], id: "layer-2", name: "Notes", objects: [createRectangle(120, 90, 30, 20)] };
  doc.layers.push(layer2);
  return doc;
}

describe("GIF physical size", () => {
  it("computes pixels from millimetres at 300 PPI, not CSS 96 dpi", () => {
    const size = gifPixelSize(25.4, 25.4, "mm", 300);
    expect(size).toEqual({ width: 300, height: 300 });
    const cssWrong = Math.round((25.4 / 25.4) * 96);
    expect(size.width).not.toBe(cssWrong);
  });

  it("encodes a GIF with the requested pixel dimensions", () => {
    const w = 12;
    const h = 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = i % 2 ? 0 : 255;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 255;
    }
    const gif = encodeGif(rgba, w, h);
    expect(readGifSize(gif)).toEqual({ width: w, height: h });
    expect(String.fromCharCode(...gif.subarray(0, 6))).toBe("GIF89a");
  });
});

describe("SVG roundtrip", () => {
  it("preserves layers, hatch properties, and hotspots", () => {
    const doc = sampleDoc();
    const svg = exportSvg(doc);
    expect(svg).toContain('data-layer-name="图层 1"');
    expect(svg).toContain('data-hotspot-id="pump"');
    expect(svg).toContain('data-fill="hatch"');
    const back = importSvg(svg);
    expect(back.layers).toHaveLength(2);
    expect(back.layers[1].name).toBe("Notes");
    const hs = back.layers[0].objects.find((o) => o.hotspot?.id === "pump");
    expect(hs?.hotspot?.link).toBe("https://example.com/pump");
    expect(hs?.hotspot?.screentip).toBe("Pump");
    expect(hs?.fill.kind).toBe("hatch");
    expect(hs?.fill.hatch.cross).toBe(true);
  });
});

describe("CGM roundtrip", () => {
  it("reopens a file this editor exported, including layers and hotspot APS", async () => {
    const doc = sampleDoc();
    const bytes = exportCgm(doc);
    expect(bytes.length).toBeGreaterThan(64);
    const back = await importCgm(bytes);
    expect(back.layers.length).toBeGreaterThanOrEqual(2);
    const names = back.layers.map((l) => l.name);
    expect(names).toContain("图层 1");
    expect(names).toContain("Notes");
    const all = back.layers.flatMap((l) => l.objects);
    const hotspot = all.find((o) => o.hotspot?.id === "pump" || o.hotspot?.link.includes("pump"));
    expect(hotspot?.hotspot?.screentip).toBe("Pump");
    expect(hotspot?.type).toBe("rectangle");
    expect(hotspot?.fill.kind).toBe("hatch");
    expect(hotspot?.fill.hatch.cross).toBe(true);
    expect(hotspot?.fill.hatch.angle).toBeCloseTo(45, 0);
    expect(hotspot?.fill.hatch.spacing).toBeCloseTo(2.5, 1);
    if (hotspot?.type === "rectangle") {
      expect(hotspot.x).toBeCloseTo(10, 1);
      expect(hotspot.y).toBeCloseTo(12, 1);
    }
    const text = back.layers[0].objects.flatMap((o) => (o.type === "group" ? o.children : [o])).find((o) => o.type === "text");
    expect(text?.type === "text" ? text.text : "").toBe("NOTE");
    expect(back.layers[1].visible).toBe(true);
  });

  it("keeps path geometry, text, and hidden layers", async () => {
    const doc = createEmptyDocument();
    const path = createPath([
      { type: "M", x: 20, y: 30 },
      { type: "C", x1: 30, y1: 20, x2: 40, y2: 40, x: 50, y: 30 },
    ]);
    const text = createText(12, 70, "PUMP");
    text.fontSize = 5;
    doc.layers[0].objects.push(path, text);
    doc.layers.push({ id: "hidden", name: "Hidden", visible: false, locked: false, objects: [createRectangle(80, 80, 10, 10)] });
    const back = await importCgm(exportCgm(doc));
    expect(back.layers[0].objects[0].type).toBe("path");
    const importedText = back.layers[0].objects.find((o) => o.type === "text");
    expect(importedText?.type === "text" ? importedText.text : "").toBe("PUMP");
    expect(importedText?.type === "text" ? importedText.y : 0).toBeCloseTo(70, 1);
    expect(back.layers.some((l) => l.name === "Hidden" && l.visible === false)).toBe(true);
  });

  it("imports real-VDC coordinates and disjoint polylines", async () => {
    const p = defaultPrecisions();
    p.vdcType = "real";
    p.realMode = "float";
    p.realWhole = 9;
    p.realFrac = 23;
    p.vdcRealMode = "float";
    p.vdcRealWhole = 9;
    p.vdcRealFrac = 23;
    p.colourMode = "direct";
    const w = new ByteWriter();
    const cmd = (cls: number, id: number, build: (pw: ParamWriter) => void) => {
      const pw = new ParamWriter(p);
      build(pw);
      writeCommand(w, cls, id, pw.toUint8Array());
    };
    cmd(0, 1, (pw) => pw.string("real-vdc"));
    cmd(1, 1, (pw) => pw.integer(3));
    cmd(1, 3, (pw) => pw.enumerated(1));
    cmd(1, 5, (pw) => {
      pw.enumerated(0);
      pw.integer(9);
      pw.integer(23);
    });
    cmd(0, 3, (pw) => pw.string("pic"));
    cmd(2, 1, (pw) => {
      pw.enumerated(1);
      pw.real(1);
    });
    cmd(2, 2, (pw) => pw.enumerated(1));
    cmd(2, 6, (pw) => {
      pw.point(0, 0);
      pw.point(210, 297);
    });
    cmd(0, 4, () => undefined);
    cmd(5, 3, (pw) => pw.vdc(0.3));
    cmd(5, 4, (pw) => pw.colourDirect(0, 0, 0));
    cmd(4, 2, (pw) => {
      pw.point(10, 10);
      pw.point(40, 10);
      pw.point(10, 20);
      pw.point(40, 20);
    });
    cmd(0, 5, () => undefined);
    cmd(0, 2, () => undefined);
    const doc = await importCgm(w.toUint8Array());
    expect(doc.width).toBeCloseTo(210, 3);
    expect(doc.height).toBeCloseTo(297, 3);
    const lines = doc.layers.flatMap((l) => l.objects).filter((o) => o.type === "polyline");
    expect(lines.length).toBe(2);
    expect(lines.every((o) => o.type === "polyline" && o.points.length === 2 && o.stroke.width > 0)).toBe(true);
  });

  it("keeps restricted-text half alignment for callout numbers", async () => {
    const p = defaultPrecisions();
    p.colourMode = "direct";
    const w = new ByteWriter();
    const cmd = (cls: number, id: number, build: (pw: ParamWriter) => void) => {
      const pw = new ParamWriter(p);
      build(pw);
      writeCommand(w, cls, id, pw.toUint8Array());
    };
    cmd(0, 1, (pw) => pw.string("align"));
    cmd(1, 1, (pw) => pw.integer(1));
    cmd(0, 3, (pw) => pw.string("pic"));
    cmd(2, 2, (pw) => pw.enumerated(1));
    cmd(2, 6, (pw) => {
      pw.point(0, 0);
      pw.point(10000, 8000);
    });
    cmd(0, 4, () => undefined);
    cmd(5, 15, (pw) => pw.vdc(200));
    cmd(5, 18, (pw) => {
      pw.enumerated(1);
      pw.enumerated(3);
      pw.real(0);
      pw.real(0);
    });
    cmd(4, 5, (pw) => {
      pw.vdc(100);
      pw.vdc(200);
      pw.point(2000, 3000);
      pw.enumerated(1);
      pw.string("2");
    });
    cmd(0, 5, () => undefined);
    cmd(0, 2, () => undefined);
    const doc = await importCgm(w.toUint8Array());
    const text = doc.layers.flatMap((l) => l.objects).find((o) => o.type === "text");
    expect(text?.type === "text" ? text.text : "").toBe("2");
    expect(text?.type === "text" ? text.alignH : "").toBe("left");
    expect(text?.type === "text" ? text.alignV : "").toBe("half");
  });

  it("imports a simple integer-VDC binary CGM", async () => {
    const p = defaultPrecisions();
    p.colourMode = "direct";
    const w = new ByteWriter();
    const cmd = (cls: number, id: number, build: (pw: ParamWriter) => void) => {
      const pw = new ParamWriter(p);
      build(pw);
      writeCommand(w, cls, id, pw.toUint8Array());
    };
    cmd(0, 1, (pw) => pw.string("simple"));
    cmd(1, 1, (pw) => pw.integer(1));
    cmd(0, 3, (pw) => pw.string("pic"));
    cmd(2, 2, (pw) => pw.enumerated(1));
    cmd(2, 6, (pw) => {
      pw.point(0, 0);
      pw.point(10000, 8000);
    });
    cmd(0, 4, () => undefined);
    cmd(5, 4, (pw) => pw.colourDirect(0, 0, 0));
    cmd(4, 11, (pw) => {
      pw.point(1000, 1000);
      pw.point(4000, 3000);
    });
    cmd(4, 1, (pw) => {
      pw.point(1000, 5000);
      pw.point(6000, 7000);
    });
    cmd(0, 5, () => undefined);
    cmd(0, 2, () => undefined);
    const doc = await importCgm(w.toUint8Array());
    const objs = doc.layers.flatMap((l) => l.objects);
    expect(objs.some((o) => o.type === "rectangle")).toBe(true);
    expect(objs.some((o) => o.type === "polyline")).toBe(true);
  });
});

describe("path node editing and segment snap", () => {
  it("adds, moves, and deletes polyline points", () => {
    const line = createPolyline([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]);
    const added = addNodeOnSegment(line, { x: 5, y: 0.2 }, 1);
    expect(added?.index).toBe(1);
    expect(line.points).toHaveLength(3);
    moveNode(line, added!, { x: 5, y: 4 });
    expect(line.points[1]).toEqual({ x: 5, y: 4 });
    expect(deleteNode(line, added!)).toBe(true);
    expect(line.points).toHaveLength(2);
    expect(listNodes(line)).toHaveLength(2);
  });

  it("snaps to the nearest point on a segment", () => {
    const rect = createRectangle(0, 0, 20, 10);
    const hit = nearestSegmentSnap({ x: 8, y: 0.4 }, collectSnapSegments(rect), 1);
    expect(hit?.x).toBeCloseTo(8, 5);
    expect(hit?.y).toBeCloseTo(0, 5);
  });
});
