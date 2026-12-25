import { describe, expect, it } from "vitest";
import { createEllipse, createEmptyDocument, createGroup, createRectangle, createText } from "../src/model/document";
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
    expect(svg).toContain('data-layer-name="Layer 1"');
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
    expect(names).toContain("Layer 1");
    expect(names).toContain("Notes");
    const all = back.layers.flatMap((l) => l.objects);
    const hotspot = all.find((o) => o.hotspot?.id === "pump" || o.hotspot?.link.includes("pump"));
    expect(hotspot?.hotspot?.screentip).toBe("Pump");
    expect(all.some((o) => o.fill.kind === "hatch" || (o.type === "group" && o.children.some((c) => c.fill.kind === "hatch")))).toBe(true);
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
