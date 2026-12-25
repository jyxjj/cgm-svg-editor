import { mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { gifPixelSize } from "../src/model/geometry";
import { readGifSize } from "../src/io/gif";

const outDir = "/tmp/editor-e2e";
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu", "--window-size=1440,900"],
  defaultViewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
page.on("pageerror", (err) => console.error("PAGEERROR", err));
await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle0" });
await page.waitForSelector("#stage-wrap");

async function docPoint(x: number, y: number) {
  return page.evaluate(
    ({ x, y }) => {
      const editor = (window as unknown as { illustrationEditor: { panX: number; panY: number; zoom: number } }).illustrationEditor;
      const wrap = document.querySelector("#stage-wrap")!.getBoundingClientRect();
      return { x: wrap.left + editor.panX + x * editor.zoom, y: wrap.top + editor.panY + y * editor.zoom };
    },
    { x, y },
  );
}

async function clickTool(name: string) {
  await page.click(`[data-tool="${name}"]`);
}

async function dragDoc(x1: number, y1: number, x2: number, y2: number) {
  const a = await docPoint(x1, y1);
  const b = await docPoint(x2, y2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

async function clickDoc(x: number, y: number) {
  const p = await docPoint(x, y);
  await page.mouse.click(p.x, p.y);
}

// Draw rectangle
await clickTool("rectangle");
await dragDoc(20, 20, 70, 55);

// Draw ellipse
await clickTool("ellipse");
await dragDoc(90, 25, 140, 60);

// Polyline
await clickTool("polyline");
await clickDoc(20, 80);
await clickDoc(50, 100);
await clickDoc(90, 85);
await page.keyboard.press("Enter");

// Arc
await clickTool("arc");
await dragDoc(150, 90, 175, 110);

// Path
await clickTool("path");
await clickDoc(20, 120);
await clickDoc(45, 135);
await clickDoc(70, 120);
await page.keyboard.press("Enter");

// Text
await clickTool("text");
await clickDoc(110, 130);
await page.waitForSelector('[data-prop="text"]');
await page.$eval('[data-prop="text"]', (el) => {
  (el as HTMLInputElement).value = "PUMP";
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.keyboard.press("Tab");

// Select rectangle and set hatch + hotspot fields
await clickTool("select");
await clickDoc(40, 35);
await page.waitForSelector('[data-prop="fillKind"]');
await page.select('[data-prop="fillKind"]', "hatch");
await page.$eval('[data-prop="hsId"]', (el) => {
  (el as HTMLInputElement).value = "pump";
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.$eval('[data-prop="hsLink"]', (el) => {
  (el as HTMLInputElement).value = "https://example.com/pump";
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await page.$eval('[data-prop="hsTip"]', (el) => {
  (el as HTMLInputElement).value = "Pump assembly";
  el.dispatchEvent(new Event("change", { bubbles: true }));
});

// Move selection
await dragDoc(40, 35, 48, 40);

// Resize via handle: selection box after move
const handle = await page.evaluate(() => {
  const editor = (window as unknown as { illustrationEditor: { selectionBox: () => { x: number; y: number; width: number; height: number } | null; panX: number; panY: number; zoom: number } }).illustrationEditor;
  const box = editor.selectionBox();
  if (!box) return null;
  const wrap = document.querySelector("#stage-wrap")!.getBoundingClientRect();
  return {
    x: wrap.left + editor.panX + (box.x + box.width) * editor.zoom,
    y: wrap.top + editor.panY + (box.y + box.height) * editor.zoom,
  };
});
if (handle) {
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x + 20, handle.y + 12, { steps: 6 });
  await page.mouse.up();
}

// Layers
await page.click("#btn-add-layer");
await page.click('[data-tool="rectangle"]');
await dragDoc(150, 20, 185, 45);
await page.click('[data-act="toggle-layer"]');
await page.click('[data-act="toggle-layer"]');
const layerButtons = await page.$$('[data-act="layer-down"]');
if (layerButtons[0]) await layerButtons[0].click();

const state = await page.evaluate(() => {
  const editor = (window as unknown as { illustrationEditor: { doc: { layers: { name: string; visible: boolean; objects: { type: string; hotspot: unknown; fill: { kind: string } }[] }[] } } }).illustrationEditor;
  return {
    layers: editor.doc.layers.map((l) => ({
      name: l.name,
      visible: l.visible,
      count: l.objects.length,
      types: l.objects.map((o) => o.type),
      hotspots: l.objects.filter((o) => o.hotspot).length,
      hatches: l.objects.filter((o) => o.fill.kind === "hatch").length,
    })),
  };
});
console.log("STATE", JSON.stringify(state, null, 2));

const svg = await page.evaluate(() => (window as unknown as { illustrationIO: { exportSvg: () => string } }).illustrationIO.exportSvg());
writeFileSync(`${outDir}/export.svg`, svg);

const cgmArr = await page.evaluate(() => Array.from((window as unknown as { illustrationIO: { exportCgm: () => Uint8Array } }).illustrationIO.exportCgm()));
const cgm = Uint8Array.from(cgmArr);
writeFileSync(`${outDir}/export.cgm`, cgm);

const gifInfo = await page.evaluate(async () => {
  const gif = await (window as unknown as { illustrationIO: { exportGif: () => Promise<{ bytes: Uint8Array; pixelWidth: number; pixelHeight: number; ppi: number }> } }).illustrationIO.exportGif();
  return { bytes: Array.from(gif.bytes), pixelWidth: gif.pixelWidth, pixelHeight: gif.pixelHeight, ppi: gif.ppi };
});
const gif = Uint8Array.from(gifInfo.bytes);
writeFileSync(`${outDir}/export.gif`, gif);

const expected = gifPixelSize(200, 150, "mm", 300);
const gifSize = readGifSize(gif);
console.log("GIF", gifInfo.pixelWidth, gifInfo.pixelHeight, gifSize, "expected", expected);

await page.evaluate((svgText) => {
  (window as unknown as { illustrationIO: { importSvg: (t: string) => void } }).illustrationIO.importSvg(svgText);
}, svg);
const afterSvg = await page.evaluate(() => {
  const editor = (window as unknown as { illustrationEditor: { doc: { layers: { name: string; objects: { hotspot: unknown; fill: { kind: string } }[] }[] } } }).illustrationEditor;
  return {
    objects: editor.doc.layers.reduce((n, l) => n + l.objects.length, 0),
    hotspots: editor.doc.layers.reduce((n, l) => n + l.objects.filter((o) => o.hotspot).length, 0),
    hatches: editor.doc.layers.reduce((n, l) => n + l.objects.filter((o) => o.fill.kind === "hatch").length, 0),
    layers: editor.doc.layers.map((l) => l.name),
  };
});
console.log("SVG reimport", afterSvg);

await page.evaluate(async (bytes) => {
  await (window as unknown as { illustrationIO: { importCgm: (b: Uint8Array) => Promise<void> } }).illustrationIO.importCgm(Uint8Array.from(bytes));
}, Array.from(cgm));
const afterCgm = await page.evaluate(() => {
  const editor = (window as unknown as { illustrationEditor: { doc: { layers: { name: string; objects: { type: string; hotspot: unknown }[] }[] } } }).illustrationEditor;
  return editor.doc.layers.map((l) => ({ name: l.name, n: l.objects.length, types: l.objects.map((o) => o.type) }));
});
console.log("UI SVG reimport objects", afterSvg);
console.log("UI CGM reimport", afterCgm);

await page.screenshot({ path: `${outDir}/after-reimport.png`, fullPage: true });

const failures: string[] = [];
const totalObjects = state.layers.reduce((n, l) => n + l.count, 0);
if (totalObjects < 5) failures.push(`expected several drawn objects, got ${totalObjects}`);
if (!state.layers.some((l) => l.hotspots > 0)) failures.push("hotspot missing");
if (!state.layers.some((l) => l.hatches > 0)) failures.push("hatch missing");
if (state.layers.length < 2) failures.push("second layer missing");
if (!svg.includes("data-hotspot-id") || !svg.includes('data-fill="hatch"')) failures.push("SVG missing hotspot or hatch");
if (cgm.length < 64) failures.push("CGM too small");
if (gifSize.width !== expected.width || gifSize.height !== expected.height) failures.push(`GIF size ${gifSize.width}x${gifSize.height} != ${expected.width}x${expected.height}`);
if (gifInfo.pixelWidth !== expected.width) failures.push("GIF export pixel width mismatch");
if (afterSvg.hotspots < 1) failures.push("SVG reimport lost hotspot");
if (afterSvg.hatches < 1) failures.push("SVG reimport lost hatch");
if (afterSvg.objects < 3) failures.push("UI SVG reimport failed");
if (afterCgm.reduce((n, l) => n + l.n, 0) < 3) failures.push("UI CGM reimport failed");

await browser.close();
if (failures.length) {
  console.error("FAILURES", failures);
  process.exit(1);
}
console.log("E2E OK");
