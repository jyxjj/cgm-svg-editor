import { mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { gifPixelSize } from "../src/model/geometry";
import { readGifSize } from "../src/io/gif";

const outDir = "/tmp/editor-e2e-slice2";
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
page.on("pageerror", (err) => console.error("PAGEERROR", err));
await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle0" });

async function docPoint(x: number, y: number) {
  return page.evaluate(({ x, y }) => {
    const editor = (window as unknown as { illustrationEditor: { panX: number; panY: number; zoom: number } }).illustrationEditor;
    const wrap = document.querySelector("#stage-wrap")!.getBoundingClientRect();
    return { x: wrap.left + editor.panX + x * editor.zoom, y: wrap.top + editor.panY + y * editor.zoom };
  }, { x, y });
}
async function clickTool(name: string) { await page.click(`[data-tool="${name}"]`); }
async function dragDoc(x1: number, y1: number, x2: number, y2: number) {
  const a = await docPoint(x1, y1); const b = await docPoint(x2, y2);
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up();
}
async function clickDoc(x: number, y: number) { const p = await docPoint(x, y); await page.mouse.click(p.x, p.y); }

await clickTool("polyline");
await clickDoc(20, 40);
await clickDoc(50, 40);
await clickDoc(80, 55);
await page.keyboard.press("Enter");

await clickTool("select");
await clickDoc(50, 40);
const before = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { selectedObjects: () => { type: string; points?: { x: number; y: number }[] }[] } }).illustrationEditor;
  return ed.selectedObjects()[0];
});
console.log("selected", before?.type, before?.points);

await clickDoc(50, 40);
await dragDoc(50, 40, 50, 30);

await page.mouse.click((await docPoint(35, 35)).x, (await docPoint(35, 35)).y, { clickCount: 2 });

const afterEdit = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { doc: { layers: { objects: { type: string; points?: { x: number; y: number }[] }[] }[] } } }).illustrationEditor;
  return ed.doc.layers[0].objects[0];
});
console.log("after edit", afterEdit);

if ((afterEdit.points?.length ?? 0) < 4) {
  await page.click("#btn-add-point");
}
const afterAddBtn = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { doc: { layers: { objects: { points?: unknown[] }[] }[] }; selectedNode: unknown } }).illustrationEditor;
  return { count: ed.doc.layers[0].objects[0].points?.length, node: ed.selectedNode };
});
console.log("after add", afterAddBtn);

await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { selectedNode: { objectId: string; kind: string; index: number } | null; nodePoints: () => { ref: { objectId: string; kind: string; index: number }; point: { x: number; y: number } }[]; deleteSelectedNode: () => boolean } }).illustrationEditor;
  const nodes = ed.nodePoints();
  if (nodes[1]) ed.selectedNode = nodes[1].ref;
});
await page.click("#btn-del-point");
const afterDelete = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { doc: { layers: { objects: { points?: unknown[] }[] }[] } } }).illustrationEditor;
  return ed.doc.layers[0].objects[0].points?.length;
});
console.log("after delete", afterDelete);

await clickTool("rectangle");
await dragDoc(20, 70, 70, 100);
await clickTool("select");
await clickDoc(40, 85);
await page.waitForSelector('[data-prop="fillKind"]');
await page.select('[data-prop="fillKind"]', "hatch");
await page.$eval('[data-prop="hatchAngle"]', (el) => { (el as HTMLInputElement).value = "45"; el.dispatchEvent(new Event("change", { bubbles: true })); });
await page.$eval('[data-prop="hsId"]', (el) => { (el as HTMLInputElement).value = "pump"; el.dispatchEvent(new Event("change", { bubbles: true })); });
await page.$eval('[data-prop="hsLink"]', (el) => { (el as HTMLInputElement).value = "https://example.com/pump"; el.dispatchEvent(new Event("change", { bubbles: true })); });
await page.$eval('[data-prop="hsTip"]', (el) => { (el as HTMLInputElement).value = "Pump assembly"; el.dispatchEvent(new Event("change", { bubbles: true })); });

await clickTool("path");
await clickDoc(100, 40);
await clickDoc(130, 55);
await clickDoc(160, 40);
await page.keyboard.press("Enter");

await clickTool("text");
await clickDoc(100, 90);
await page.waitForSelector('[data-prop="text"]');
await page.$eval('[data-prop="text"]', (el) => { (el as HTMLInputElement).value = "PUMP"; el.dispatchEvent(new Event("change", { bubbles: true })); });

await page.click("#btn-add-layer");
await clickTool("ellipse");
await dragDoc(150, 80, 185, 110);

const snap = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { applySnap: (p: { x: number; y: number }) => { x: number; y: number }; snap: boolean } }).illustrationEditor;
  ed.snap = true;
  return ed.applySnap({ x: 40, y: 70.4 });
});
console.log("segment snap", snap);

const svg = await page.evaluate(() => (window as unknown as { illustrationIO: { exportSvg: () => string } }).illustrationIO.exportSvg());
writeFileSync(`${outDir}/export.svg`, svg);
const cgmArr = await page.evaluate(() => Array.from((window as unknown as { illustrationIO: { exportCgm: () => Uint8Array } }).illustrationIO.exportCgm()));
writeFileSync(`${outDir}/export.cgm`, Uint8Array.from(cgmArr));
const gifInfo = await page.evaluate(async () => {
  const gif = await (window as unknown as { illustrationIO: { exportGif: () => Promise<{ bytes: Uint8Array; pixelWidth: number; pixelHeight: number }> } }).illustrationIO.exportGif();
  return { bytes: Array.from(gif.bytes), pixelWidth: gif.pixelWidth, pixelHeight: gif.pixelHeight };
});
writeFileSync(`${outDir}/export.gif`, Uint8Array.from(gifInfo.bytes));
const expected = gifPixelSize(200, 150, "mm", 300);
const gifSize = readGifSize(Uint8Array.from(gifInfo.bytes));

await page.evaluate((svgText) => {
  (window as unknown as { illustrationIO: { importSvg: (t: string) => void } }).illustrationIO.importSvg(svgText);
}, svg);
const svgBack = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { doc: { layers: { name: string; objects: { type: string; hotspot: { id: string } | null; fill: { kind: string }; y?: number }[] }[] } } }).illustrationEditor;
  return ed.doc.layers.map((l) => ({
    name: l.name,
    types: l.objects.map((o) => o.type),
    hotspot: l.objects.find((o) => o.hotspot)?.hotspot?.id,
    hatch: l.objects.some((o) => o.fill.kind === "hatch"),
    rectY: l.objects.find((o) => o.type === "rectangle" && o.hotspot)?.y,
  }));
});

await page.evaluate(async (bytes) => {
  await (window as unknown as { illustrationIO: { importCgm: (b: Uint8Array) => Promise<void> } }).illustrationIO.importCgm(Uint8Array.from(bytes));
}, cgmArr);
const cgmBack = await page.evaluate(() => {
  const ed = (window as unknown as { illustrationEditor: { doc: { layers: { name: string; objects: { type: string; hotspot: { id: string; screentip: string } | null; fill: { kind: string; hatch: { angle: number } }; y?: number; text?: string }[] }[] } } }).illustrationEditor;
  return ed.doc.layers.map((l) => ({
    name: l.name,
    types: l.objects.map((o) => o.type),
    hotspot: l.objects.find((o) => o.hotspot)?.hotspot,
    hatch: l.objects.find((o) => o.fill.kind === "hatch")?.fill,
    rectY: l.objects.find((o) => o.type === "rectangle")?.y,
    text: l.objects.find((o) => o.type === "text")?.text,
  }));
});

await page.screenshot({ path: `${outDir}/after-cgm-reimport.png` });
console.log({ gifSize, expected, svgBack, cgmBack, pointsAfterDelete: afterDelete });

const failures: string[] = [];
if ((afterEdit.points?.length ?? 0) < 3) failures.push("polyline node edit lost points");
if (afterDelete == null || afterDelete < 2) failures.push("delete point failed");
if (Math.abs(snap.y - 70) > 0.2) failures.push(`segment snap failed: ${JSON.stringify(snap)}`);
if (!svg.includes("data-hotspot-id") || !svg.includes('data-fill="hatch"')) failures.push("SVG missing hotspot or hatch");
if (gifSize.width !== expected.width || gifSize.height !== expected.height) failures.push("GIF size mismatch");
if (!svgBack.some((l) => l.hotspot === "pump" && l.hatch)) failures.push("SVG reimport lost hotspot/hatch");
const cgmHot = cgmBack.flatMap((l) => (l.hotspot ? [l] : []))[0];
if (!cgmHot?.hotspot || cgmHot.hotspot.id !== "pump") failures.push("CGM reimport lost hotspot");
if (!cgmBack.some((l) => l.hatch?.kind === "hatch")) failures.push("CGM reimport lost hatch");
if (!cgmBack.some((l) => l.types.includes("path") || l.types.includes("polyline"))) failures.push("CGM reimport lost path/polyline");
if (!cgmBack.some((l) => l.text === "PUMP")) failures.push("CGM reimport lost text");
const rectY = cgmBack.flatMap((l) => (l.rectY != null ? [l.rectY] : []))[0];
if (rectY == null || rectY > 90) failures.push(`CGM rectangle Y flipped or missing: ${rectY}`);

await browser.close();
if (failures.length) {
  console.error("FAILURES", failures);
  process.exit(1);
}
console.log("SLICE2 E2E OK");
