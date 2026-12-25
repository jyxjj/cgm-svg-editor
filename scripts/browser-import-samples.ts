import puppeteer from "puppeteer-core";

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
await page.goto("http://127.0.0.1:5173/", { waitUntil: "networkidle0" });

async function importUrl(url: string) {
  const bytes = await page.evaluate(async (u) => Array.from(new Uint8Array(await (await fetch(u)).arrayBuffer())), url);
  await page.evaluate(async (arr) => {
    await (window as unknown as { illustrationIO: { importCgm: (b: Uint8Array) => Promise<void> } }).illustrationIO.importCgm(Uint8Array.from(arr));
  }, bytes);
  return page.evaluate(() => {
    const editor = (window as unknown as { illustrationEditor: { doc: { name: string; layers: { objects: { type: string }[] }[] } } }).illustrationEditor;
    return { name: editor.doc.name, types: editor.doc.layers.flatMap((l) => l.objects.map((o) => o.type)) };
  });
}

const simple = await importUrl("/samples/simple-binary.cgm");
const editor = await importUrl("/samples/editor-export.cgm");
console.log({ simple, editor });
await browser.close();
if (simple.types.length < 2 || editor.types.length < 3) process.exit(1);
