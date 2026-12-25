import { Editor } from "../editor/editor";
import { findInDocument } from "../model/document";
import { objectBBox } from "../model/geometry";
import type { FillKind, IllustrationObject } from "../model/types";
import { exportCgm, importCgm } from "../io/cgm";
import { exportGif } from "../io/gif";
import { exportSvg, importSvg } from "../io/svg";
import { renderDocumentSvg } from "../render/svg-view";

export function mountApp(root: HTMLElement): Editor {
  const editor = new Editor();
  root.innerHTML = layout();
  const stage = root.querySelector<HTMLElement>("#stage")!;
  const overlay = root.querySelector<SVGSVGElement>("#overlay")!;
  const fileInput = root.querySelector<HTMLInputElement>("#file-input")!;
  let space = false;
  let lastScreen: { x: number; y: number } | null = null;

  const redraw = () => {
    const preview = editor.draft
      ? {
          ...editor.doc,
          layers: editor.doc.layers.map((layer) =>
            layer.id === editor.activeLayerId
              ? { ...layer, objects: [...layer.objects, editor.draft!] }
              : layer,
          ),
        }
      : editor.doc;
    const view = renderDocumentSvg(preview, { grid: editor.snap ? editor.grid : 0, showHotspots: true });
    stage.innerHTML = view;
    const svg = stage.querySelector("svg");
    if (svg) {
      svg.style.position = "absolute";
      svg.style.left = `${editor.panX}px`;
      svg.style.top = `${editor.panY}px`;
      svg.style.width = `${editor.doc.width * editor.zoom}px`;
      svg.style.height = `${editor.doc.height * editor.zoom}px`;
      svg.style.background = "#fff";
      svg.style.boxShadow = "0 8px 24px rgba(0,0,0,.25)";
    }
    drawOverlay(overlay, editor, stage.getBoundingClientRect());
    syncChrome(root, editor);
  };

  editor.subscribe(redraw);

  root.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((btn) => {
    btn.addEventListener("click", () => editor.setTool(btn.dataset.tool as Editor["tool"]));
  });
  root.querySelector("#btn-snap")?.addEventListener("click", () => {
    editor.snap = !editor.snap;
    editor.notify();
  });
  root.querySelector("#btn-undo")?.addEventListener("click", () => editor.undo());
  root.querySelector("#btn-redo")?.addEventListener("click", () => editor.redo());
  root.querySelector("#btn-delete")?.addEventListener("click", () => editor.deleteSelection());
  root.querySelector("#btn-add-point")?.addEventListener("click", () => {
    const obj = editor.editableSelection();
    const nodes = editor.nodePoints().filter((n) => n.ref.kind === "anchor");
    if (!obj || nodes.length < 2) {
      editor.status = "Select a path or polyline, then add a point on a segment";
      editor.notify();
      return;
    }
    const a = nodes[nodes.length - 2].point;
    const b = nodes[nodes.length - 1].point;
    editor.addPointAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  });
  root.querySelector("#btn-del-point")?.addEventListener("click", () => {
    if (!editor.deleteSelectedNode()) {
      editor.status = "Select a node, then delete the point";
      editor.notify();
    }
  });
  root.querySelector("#btn-group")?.addEventListener("click", () => editor.groupSelection(false));
  root.querySelector("#btn-ungroup")?.addEventListener("click", () => editor.ungroupSelection());
  root.querySelector("#btn-hotspot")?.addEventListener("click", () => editor.groupSelection(true));
  root.querySelector("#btn-add-layer")?.addEventListener("click", () => editor.addLayer());
  root.querySelector("#btn-import")?.addEventListener("click", () => fileInput.click());
  root.querySelector("#btn-export-svg")?.addEventListener("click", () => {
    const svg = exportSvg(editor.doc);
    rememberExport("svg", svg);
    download("illustration.svg", svg, "image/svg+xml");
    editor.status = "Exported SVG with layers, hotspots, and hatch metadata";
    editor.notify();
  });
  root.querySelector("#btn-export-cgm")?.addEventListener("click", () => {
    const cgm = exportCgm(editor.doc);
    rememberExport("cgm", cgm);
    download("illustration.cgm", cgm, "image/cgm");
    editor.status = `Exported binary CGM (${cgm.length} bytes)`;
    editor.notify();
  });
  root.querySelector("#btn-export-gif")?.addEventListener("click", async () => {
    try {
      editor.status = "Exporting 300 PPI GIF…";
      editor.notify();
      const gif = await exportGif(editor.doc, 300);
      rememberExport("gif", gif.bytes, { pixelWidth: gif.pixelWidth, pixelHeight: gif.pixelHeight, ppi: gif.ppi });
      download("illustration-300ppi.gif", gif.bytes, "image/gif");
      editor.status = `GIF ${gif.pixelWidth}×${gif.pixelHeight}px at 300 PPI (GIF stores pixels, not PPI)`;
      editor.notify();
    } catch (err) {
      editor.status = err instanceof Error ? err.message : "GIF export failed";
      editor.notify();
    }
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;
    try {
      if (file.name.toLowerCase().endsWith(".svg") || file.type.includes("svg")) {
        editor.setDoc(importSvg(await file.text()));
      } else {
        editor.setDoc(await importCgm(await file.arrayBuffer()));
      }
    } catch (err) {
      editor.status = err instanceof Error ? err.message : "Import failed";
      editor.notify();
    }
  });

  const stageWrap = root.querySelector<HTMLElement>("#stage-wrap")!;
  stageWrap.addEventListener("pointerdown", (ev) => {
    stageWrap.setPointerCapture(ev.pointerId);
    const rect = stageWrap.getBoundingClientRect();
    const p = editor.screenToDoc(ev.clientX, ev.clientY, rect);
    lastScreen = { x: ev.clientX, y: ev.clientY };
    editor.pointerDown(p, { shiftKey: ev.shiftKey, button: ev.button, space });
  });
  stageWrap.addEventListener("pointermove", (ev) => {
    const rect = stageWrap.getBoundingClientRect();
    const p = editor.screenToDoc(ev.clientX, ev.clientY, rect);
    const delta = lastScreen ? { x: ev.clientX - lastScreen.x, y: ev.clientY - lastScreen.y } : undefined;
    lastScreen = { x: ev.clientX, y: ev.clientY };
    editor.pointerMove(p, delta);
  });
  stageWrap.addEventListener("pointerup", (ev) => {
    const rect = stageWrap.getBoundingClientRect();
    editor.pointerUp(editor.screenToDoc(ev.clientX, ev.clientY, rect));
    lastScreen = null;
  });
  stageWrap.addEventListener("dblclick", (ev) => {
    const rect = stageWrap.getBoundingClientRect();
    editor.doubleClick(editor.screenToDoc(ev.clientX, ev.clientY, rect));
  });
  stageWrap.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const factor = ev.deltaY < 0 ? 1.08 : 0.92;
    editor.zoom = Math.min(20, Math.max(0.4, editor.zoom * factor));
    editor.notify();
  }, { passive: false });

  window.addEventListener("keydown", (ev) => {
    if (ev.code === "Space") space = true;
    if (isTyping(ev)) return;
    editor.keyDown(ev.key, { ctrl: ev.ctrlKey, meta: ev.metaKey });
  });
  window.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") space = false;
  });

  root.querySelector("#layers")?.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const layerId = t.closest<HTMLElement>("[data-layer-id]")?.dataset.layerId;
    const objId = t.closest<HTMLElement>("[data-obj-id]")?.dataset.objId;
    if (t.dataset.act === "toggle-layer" && layerId) {
      const layer = editor.doc.layers.find((l) => l.id === layerId);
      if (layer) {
        editor.checkpoint();
        layer.visible = !layer.visible;
        editor.notify();
      }
    } else if (t.dataset.act === "layer-up" && layerId) editor.moveLayer(layerId, 1);
    else if (t.dataset.act === "layer-down" && layerId) editor.moveLayer(layerId, -1);
    else if (layerId && !objId) {
      editor.activeLayerId = layerId;
      editor.notify();
    } else if (objId) {
      editor.selection = new Set([objId]);
      editor.notify();
    }
  });

  root.querySelector("#props")?.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    applyProp(editor, t);
  });
  root.querySelector("#doc-width")?.addEventListener("change", (ev) => {
    editor.checkpoint();
    editor.doc.width = Number((ev.target as HTMLInputElement).value) || editor.doc.width;
    editor.notify();
  });
  root.querySelector("#doc-height")?.addEventListener("change", (ev) => {
    editor.checkpoint();
    editor.doc.height = Number((ev.target as HTMLInputElement).value) || editor.doc.height;
    editor.notify();
  });
  root.querySelector("#doc-unit")?.addEventListener("change", (ev) => {
    editor.checkpoint();
    editor.doc.unit = (ev.target as HTMLSelectElement).value === "in" ? "in" : "mm";
    editor.notify();
  });

  redraw();
  (window as unknown as { illustrationEditor: Editor }).illustrationEditor = editor;
  (window as unknown as { illustrationIO: unknown }).illustrationIO = {
    exportSvg: () => exportSvg(editor.doc),
    exportCgm: () => exportCgm(editor.doc),
    exportGif: () => exportGif(editor.doc, 300),
    importSvg: (text: string) => editor.setDoc(importSvg(text)),
    importCgm: async (bytes: Uint8Array) => editor.setDoc(await importCgm(bytes)),
  };
  return editor;
}

function rememberExport(kind: string, data: string | Uint8Array, extra?: Record<string, number>): void {
  (window as unknown as { __lastExport: unknown }).__lastExport = { kind, data, extra };
}

function layout(): string {
  return `
  <div class="app">
    <header class="topbar">
      <div class="brand">Illustration Editor</div>
      <button id="btn-import">Import</button>
      <button id="btn-export-svg" class="primary">Export SVG</button>
      <button id="btn-export-cgm" class="primary">Export CGM</button>
      <button id="btn-export-gif" class="primary">Export GIF 300 PPI</button>
      <div class="spacer"></div>
      <button id="btn-undo">Undo</button>
      <button id="btn-redo">Redo</button>
      <button id="btn-snap" class="active">Snap</button>
      <button id="btn-delete">Delete</button>
      <button id="btn-add-point">Add point</button>
      <button id="btn-del-point">Delete point</button>
      <button id="btn-group">Group</button>
      <button id="btn-ungroup">Ungroup</button>
      <button id="btn-hotspot">Hotspot</button>
      <input id="file-input" class="hidden-file" type="file" accept=".svg,.cgm,image/svg+xml" />
    </header>
    <div class="workspace">
      <nav class="toolbar">
        <button data-tool="select" class="active">Select</button>
        <button data-tool="polyline">Polyline</button>
        <button data-tool="rectangle">Rect</button>
        <button data-tool="ellipse">Ellipse</button>
        <button data-tool="arc">Arc</button>
        <button data-tool="path">Path</button>
        <button data-tool="text">Text</button>
        <button data-tool="pan">Pan</button>
      </nav>
      <div class="stage-wrap" id="stage-wrap">
        <div class="stage" id="stage"></div>
        <svg class="overlay" id="overlay"></svg>
      </div>
      <aside class="side">
        <section class="panel">
          <h2>Document</h2>
          <div class="field"><label>Width</label><input id="doc-width" type="number" step="0.1" /></div>
          <div class="field"><label>Height</label><input id="doc-height" type="number" step="0.1" /></div>
          <div class="field"><label>Unit</label><select id="doc-unit"><option value="mm">mm</option><option value="in">in</option></select></div>
          <p class="hint">GIF pixels = physical size × 300. GIF itself cannot store PPI.</p>
        </section>
        <section class="panel layers">
          <h2>Layers</h2>
          <button id="btn-add-layer">Add layer</button>
          <div id="layers"></div>
        </section>
        <section class="panel props">
          <h2>Properties</h2>
          <div id="props"></div>
        </section>
      </aside>
    </div>
    <footer class="statusbar"><span id="status">Ready</span><span id="cursor"></span></footer>
  </div>`;
}

function syncChrome(root: HTMLElement, editor: Editor): void {
  root.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tool === editor.tool);
  });
  root.querySelector("#btn-snap")?.classList.toggle("active", editor.snap);
  (root.querySelector("#doc-width") as HTMLInputElement).value = String(editor.doc.width);
  (root.querySelector("#doc-height") as HTMLInputElement).value = String(editor.doc.height);
  (root.querySelector("#doc-unit") as HTMLSelectElement).value = editor.doc.unit;
  (root.querySelector("#status") as HTMLElement).textContent = editor.status;
  const hover = editor.hover;
  (root.querySelector("#cursor") as HTMLElement).textContent = hover
    ? `${hover.x.toFixed(2)}, ${hover.y.toFixed(2)} ${editor.doc.unit}`
    : "";

  const layersEl = root.querySelector("#layers")!;
  layersEl.innerHTML = [...editor.doc.layers]
    .reverse()
    .map((layer) => {
      const objs = layer.objects
        .map(
          (o) =>
            `<div class="obj-row ${editor.selection.has(o.id) ? "active" : ""}" data-obj-id="${o.id}">${o.hotspot ? "◎ " : ""}${escapeHtml(o.name)}</div>`,
        )
        .join("");
      return `<div class="layer-row ${layer.id === editor.activeLayerId ? "active" : ""}" data-layer-id="${layer.id}">
        <button data-act="toggle-layer">${layer.visible ? "Hide" : "Show"}</button>
        <strong>${escapeHtml(layer.name)}</strong>
        <button data-act="layer-up" title="Raise layer">↑</button>
        <button data-act="layer-down" title="Lower layer">↓</button>
      </div>${objs}`;
    })
    .join("");

  const props = root.querySelector("#props")!;
  const selected = editor.selectedObjects();
  if (!selected.length) {
    props.innerHTML = `<p class="hint">Select an object to edit stroke, fill, hatch, text, or hotspot fields.</p>`;
    return;
  }
  const obj = selected[0];
  props.innerHTML = propForm(obj);
}

function propForm(obj: IllustrationObject): string {
  const hs = obj.hotspot;
  return `
    <div class="field"><label>Name</label><input data-prop="name" value="${escapeHtml(obj.name)}" /></div>
    <div class="field"><label>Stroke</label><input data-prop="stroke" type="color" value="${toColor(obj.stroke.color)}" /></div>
    <div class="field"><label>Width</label><input data-prop="strokeWidth" type="number" step="0.05" value="${obj.stroke.width}" /></div>
    <div class="field"><label>Fill</label><select data-prop="fillKind">
      <option value="none" ${obj.fill.kind === "none" ? "selected" : ""}>None</option>
      <option value="solid" ${obj.fill.kind === "solid" ? "selected" : ""}>Solid</option>
      <option value="hatch" ${obj.fill.kind === "hatch" ? "selected" : ""}>Hatch</option>
    </select></div>
    <div class="field"><label>Fill colour</label><input data-prop="fillColor" type="color" value="${toColor(obj.fill.color)}" /></div>
    <div class="field"><label>Hatch angle</label><input data-prop="hatchAngle" type="number" value="${obj.fill.hatch.angle}" /></div>
    <div class="field"><label>Hatch gap</label><input data-prop="hatchSpacing" type="number" step="0.1" value="${obj.fill.hatch.spacing}" /></div>
    <div class="field"><label>Hatch colour</label><input data-prop="hatchColor" type="color" value="${toColor(obj.fill.hatch.color)}" /></div>
    <div class="field"><label>Crosshatch</label><input data-prop="hatchCross" type="checkbox" ${obj.fill.hatch.cross ? "checked" : ""} /></div>
    <div class="field"><label>Rotation</label><input data-prop="rotation" type="number" value="${obj.rotation}" /></div>
    ${obj.type === "text" ? `<div class="field"><label>Text</label><input data-prop="text" value="${escapeHtml(obj.text)}" /></div>
    <div class="field"><label>Font size</label><input data-prop="fontSize" type="number" step="0.1" value="${obj.fontSize}" /></div>` : ""}
    <div class="field"><label>Hotspot id</label><input data-prop="hsId" value="${escapeHtml(hs?.id || "")}" /></div>
    <div class="field"><label>Link</label><input data-prop="hsLink" value="${escapeHtml(hs?.link || "")}" /></div>
    <div class="field"><label>Screentip</label><input data-prop="hsTip" value="${escapeHtml(hs?.screentip || "")}" /></div>
    ${obj.type === "path" || obj.type === "polyline" ? `<p class="hint">Nodes: click a square to select, drag to move, double-click a segment to add, Delete point to remove. Snap hits points and segments.</p>` : ""}
  `;
}

function applyProp(editor: Editor, input: HTMLInputElement): void {
  const obj = editor.selectedObjects()[0];
  if (!obj) return;
  const found = findInDocument(editor.doc, obj.id);
  if (!found) return;
  editor.checkpoint();
  const prop = input.dataset.prop;
  const v = input.type === "checkbox" ? String(input.checked) : input.value;
  if (prop === "name") obj.name = v;
  if (prop === "stroke") obj.stroke.color = v;
  if (prop === "strokeWidth") obj.stroke.width = Number(v);
  if (prop === "fillKind") obj.fill.kind = v as FillKind;
  if (prop === "fillColor") obj.fill.color = v;
  if (prop === "hatchAngle") obj.fill.hatch.angle = Number(v);
  if (prop === "hatchSpacing") obj.fill.hatch.spacing = Number(v);
  if (prop === "hatchColor") obj.fill.hatch.color = v;
  if (prop === "hatchCross") obj.fill.hatch.cross = v === "true";
  if (prop === "rotation") obj.rotation = Number(v);
  if (prop === "text" && obj.type === "text") obj.text = v;
  if (prop === "fontSize" && obj.type === "text") obj.fontSize = Number(v);
  if (prop === "hsId" || prop === "hsLink" || prop === "hsTip") {
    if (!obj.hotspot) obj.hotspot = { id: obj.id, link: "", screentip: "", name: obj.name };
    if (prop === "hsId") obj.hotspot.id = v;
    if (prop === "hsLink") obj.hotspot.link = v;
    if (prop === "hsTip") obj.hotspot.screentip = v;
  }
  editor.notify();
}

function drawOverlay(svg: SVGSVGElement, editor: Editor, rect: DOMRect): void {
  svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
  const box = editor.selectionBox();
  const parts: string[] = [];
  if (box) {
    const x = editor.panX + box.x * editor.zoom;
    const y = editor.panY + box.y * editor.zoom;
    const w = box.width * editor.zoom;
    const h = box.height * editor.zoom;
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#3d8bfd" stroke-dasharray="4 3"/>`);
    const handles = [
      [x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2],
      [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2],
    ];
    for (const [hx, hy] of handles) parts.push(`<rect x="${hx - 4}" y="${hy - 4}" width="8" height="8" fill="#fff" stroke="#3d8bfd"/>`);
    parts.push(`<circle cx="${x + w / 2}" cy="${y - 16}" r="5" fill="#3d8bfd"/>`);
  }
  const marquee = editor.marqueeBox();
  if (marquee) {
    parts.push(`<rect x="${editor.panX + marquee.x * editor.zoom}" y="${editor.panY + marquee.y * editor.zoom}" width="${marquee.width * editor.zoom}" height="${marquee.height * editor.zoom}" fill="rgba(61,139,253,.12)" stroke="#3d8bfd"/>`);
  }
  if (editor.draft) {
    const b = objectBBox(editor.draft);
    parts.push(`<rect x="${editor.panX + b.x * editor.zoom}" y="${editor.panY + b.y * editor.zoom}" width="${Math.max(b.width, 1) * editor.zoom}" height="${Math.max(b.height, 1) * editor.zoom}" fill="none" stroke="#3fb950"/>`);
  }
  for (const node of editor.nodePoints()) {
    const x = editor.panX + node.point.x * editor.zoom;
    const y = editor.panY + node.point.y * editor.zoom;
    const selected =
      editor.selectedNode &&
      editor.selectedNode.objectId === node.ref.objectId &&
      editor.selectedNode.kind === node.ref.kind &&
      editor.selectedNode.index === node.ref.index &&
      editor.selectedNode.handle === node.ref.handle;
    if (node.ref.kind === "handle") {
      parts.push(`<circle cx="${x}" cy="${y}" r="4" fill="${selected ? "#3d8bfd" : "#fff"}" stroke="#0f766e"/>`);
    } else {
      parts.push(`<rect x="${x - 4}" y="${y - 4}" width="8" height="8" fill="${selected ? "#3d8bfd" : "#fff"}" stroke="#1d4ed8"/>`);
    }
  }
  svg.innerHTML = parts.join("");
}

function download(name: string, data: string | Uint8Array, type: string): void {
  const payload = typeof data === "string" ? data : new Uint8Array(data);
  const blob = new Blob([payload], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function isTyping(ev: KeyboardEvent): boolean {
  const t = ev.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
}

function toColor(c: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : "#1a1a1a";
}

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
}
