import { mkdirSync, writeFileSync } from "node:fs";
import { createEllipse, createEmptyDocument, createPolyline, createRectangle, createText } from "../src/model/document";
import { exportCgm } from "../src/io/cgm";
import { ByteWriter, ParamWriter, defaultPrecisions, writeCommand } from "../src/io/cgm-codec";

mkdirSync("public/samples", { recursive: true });

const doc = createEmptyDocument();
doc.name = "sample-simple";
const rect = createRectangle(20, 20, 60, 40);
rect.fill.kind = "solid";
rect.fill.color = "#d9e4f2";
const ell = createEllipse(120, 50, 25, 18);
const line = createPolyline([
  { x: 20, y: 90 },
  { x: 80, y: 110 },
  { x: 140, y: 85 },
]);
const text = createText(20, 140, "Sample CGM");
doc.layers[0].objects.push(rect, ell, line, text);
writeFileSync("public/samples/editor-export.cgm", exportCgm(doc));

// Minimal integer-VDC CGM with a rectangle and polyline, no APS.
const p = defaultPrecisions();
p.colourMode = "direct";
const w = new ByteWriter();
const cmd = (cls: number, id: number, build: (pw: ParamWriter) => void) => {
  const pw = new ParamWriter(p);
  build(pw);
  writeCommand(w, cls, id, pw.toUint8Array());
};
cmd(0, 1, (pw) => pw.string("simple-binary"));
cmd(1, 1, (pw) => pw.integer(1));
cmd(1, 3, (pw) => pw.enumerated(0));
cmd(0, 3, (pw) => pw.string("pic"));
cmd(2, 2, (pw) => pw.enumerated(1));
cmd(2, 6, (pw) => {
  pw.point(0, 0);
  pw.point(20000, 15000);
});
cmd(0, 4, () => undefined);
cmd(5, 4, (pw) => pw.colourDirect(0, 0, 0));
cmd(5, 22, (pw) => pw.enumerated(1));
cmd(5, 23, (pw) => pw.colourDirect(180, 200, 220));
cmd(4, 11, (pw) => {
  pw.point(2000, 2000);
  pw.point(8000, 6000);
});
cmd(5, 22, (pw) => pw.enumerated(4));
cmd(4, 1, (pw) => {
  pw.point(2000, 8000);
  pw.point(10000, 12000);
  pw.point(16000, 9000);
});
cmd(0, 5, () => undefined);
cmd(0, 2, () => undefined);
writeFileSync("public/samples/simple-binary.cgm", w.toUint8Array());
console.log("Wrote public/samples/*.cgm");
