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
      editor.status = "请先选择路径或折线，再在线段上添加点";
      editor.notify();
      return;
    }
    const a = nodes[nodes.length - 2].point;
    const b = nodes[nodes.length - 1].point;
    editor.addPointAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  });
  root.querySelector("#btn-del-point")?.addEventListener("click", () => {
    if (!editor.deleteSelectedNode()) {
      editor.status = "请先选择一个节点，再删除该点";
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
    editor.status = "已导出 SVG，包含图层、热点和剖面线信息";
    editor.notify();
  });
  root.querySelector("#btn-export-cgm")?.addEventListener("click", () => {
    const cgm = exportCgm(editor.doc);
    rememberExport("cgm", cgm);
    download("illustration.cgm", cgm, "image/cgm");
    editor.status = `已导出二进制 CGM（${cgm.length} 字节）`;
    editor.notify();
  });
  root.querySelector("#btn-export-gif")?.addEventListener("click", async () => {
    try {
      editor.status = "正在导出 300 PPI GIF…";
      editor.notify();
      const gif = await exportGif(editor.doc, 300);
      rememberExport("gif", gif.bytes, { pixelWidth: gif.pixelWidth, pixelHeight: gif.pixelHeight, ppi: gif.ppi });
      download("illustration-300ppi.gif", gif.bytes, "image/gif");
      editor.status = `GIF ${gif.pixelWidth}×${gif.pixelHeight} 像素，按 300 PPI 计算（GIF 本身不保存 PPI）`;
      editor.notify();
    } catch (err) {
      editor.status = err instanceof Error ? err.message : "GIF 导出失败";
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
      editor.status = err instanceof Error ? err.message : "导入失败";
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
      <div class="brand">插图编辑器</div>
      <button id="btn-import">导入</button>
      <button id="btn-export-svg" class="primary">导出 SVG</button>
      <button id="btn-export-cgm" class="primary">导出 CGM</button>
      <button id="btn-export-gif" class="primary">导出 GIF 300 PPI</button>
      <div class="spacer"></div>
      <button id="btn-undo">撤销</button>
      <button id="btn-redo">重做</button>
      <button id="btn-snap" class="active">吸附</button>
      <button id="btn-delete">删除</button>
      <button id="btn-add-point">添加点</button>
      <button id="btn-del-point">删除点</button>
      <button id="btn-group">组合</button>
      <button id="btn-ungroup">取消组合</button>
      <button id="btn-hotspot">热点</button>
      <input id="file-input" class="hidden-file" type="file" accept=".svg,.cgm,image/svg+xml" />
    </header>
    <div class="workspace">
      <nav class="toolbar">
        <button data-tool="select" class="active">选择</button>
        <button data-tool="polyline">折线</button>
        <button data-tool="rectangle">矩形</button>
        <button data-tool="ellipse">椭圆</button>
        <button data-tool="arc">圆弧</button>
        <button data-tool="path">路径</button>
        <button data-tool="text">文字</button>
        <button data-tool="pan">平移</button>
      </nav>
      <div class="stage-wrap" id="stage-wrap">
        <div class="stage" id="stage"></div>
        <svg class="overlay" id="overlay"></svg>
      </div>
      <aside class="side">
        <section class="panel">
          <h2>文档</h2>
          <div class="field"><label>宽度</label><input id="doc-width" type="number" step="0.1" /></div>
          <div class="field"><label>高度</label><input id="doc-height" type="number" step="0.1" /></div>
          <div class="field"><label>单位</label><select id="doc-unit"><option value="mm">毫米</option><option value="in">英寸</option></select></div>
          <p class="hint">GIF 像素 = 物理尺寸 × 300。GIF 本身不能保存 PPI。</p>
        </section>
        <section class="panel layers">
          <h2>图层</h2>
          <button id="btn-add-layer">添加图层</button>
          <div id="layers"></div>
        </section>
        <section class="panel props">
          <h2>属性</h2>
          <div id="props"></div>
        </section>
      </aside>
    </div>
    <footer class="statusbar"><span id="status">就绪</span><span id="cursor"></span></footer>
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
        <button data-act="toggle-layer">${layer.visible ? "隐藏" : "显示"}</button>
        <strong>${escapeHtml(layer.name)}</strong>
        <button data-act="layer-up" title="上移图层">↑</button>
        <button data-act="layer-down" title="下移图层">↓</button>
      </div>${objs}`;
    })
    .join("");

  const props = root.querySelector("#props")!;
  const selected = editor.selectedObjects();
  if (!selected.length) {
    props.innerHTML = `<p class="hint">选择一个对象以编辑描边、填充、剖面线、文字或热点字段。</p>`;
    return;
  }
  const obj = selected[0];
  props.innerHTML = propForm(obj);
}

function propForm(obj: IllustrationObject): string {
  const hs = obj.hotspot;
  return `
    <div class="field"><label>名称</label><input data-prop="name" value="${escapeHtml(obj.name)}" /></div>
    <div class="field"><label>描边</label><input data-prop="stroke" type="color" value="${toColor(obj.stroke.color)}" /></div>
    <div class="field"><label>线宽</label><input data-prop="strokeWidth" type="number" step="0.05" value="${obj.stroke.width}" /></div>
    <div class="field"><label>填充</label><select data-prop="fillKind">
      <option value="none" ${obj.fill.kind === "none" ? "selected" : ""}>无</option>
      <option value="solid" ${obj.fill.kind === "solid" ? "selected" : ""}>实心</option>
      <option value="hatch" ${obj.fill.kind === "hatch" ? "selected" : ""}>剖面线</option>
    </select></div>
    <div class="field"><label>填充颜色</label><input data-prop="fillColor" type="color" value="${toColor(obj.fill.color)}" /></div>
    <div class="field"><label>剖面角度</label><input data-prop="hatchAngle" type="number" value="${obj.fill.hatch.angle}" /></div>
    <div class="field"><label>剖面间距</label><input data-prop="hatchSpacing" type="number" step="0.1" value="${obj.fill.hatch.spacing}" /></div>
    <div class="field"><label>剖面颜色</label><input data-prop="hatchColor" type="color" value="${toColor(obj.fill.hatch.color)}" /></div>
    <div class="field"><label>交叉剖面</label><input data-prop="hatchCross" type="checkbox" ${obj.fill.hatch.cross ? "checked" : ""} /></div>
    <div class="field"><label>旋转</label><input data-prop="rotation" type="number" value="${obj.rotation}" /></div>
    ${obj.type === "text" ? `<div class="field"><label>文字</label><input data-prop="text" value="${escapeHtml(obj.text)}" /></div>
    <div class="field"><label>字号</label><input data-prop="fontSize" type="number" step="0.1" value="${obj.fontSize}" /></div>` : ""}
    <div class="field"><label>热点编号</label><input data-prop="hsId" value="${escapeHtml(hs?.id || "")}" /></div>
    <div class="field"><label>链接</label><input data-prop="hsLink" value="${escapeHtml(hs?.link || "")}" /></div>
    <div class="field"><label>屏幕提示</label><input data-prop="hsTip" value="${escapeHtml(hs?.screentip || "")}" /></div>
    ${obj.type === "path" || obj.type === "polyline" ? `<p class="hint">节点：单击方块选中，拖动移动，双击线段添加，用“删除点”移除。吸附可命中点和线段。</p>` : ""}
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
