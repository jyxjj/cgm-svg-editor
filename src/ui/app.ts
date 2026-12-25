import { Editor } from "../editor/editor";
import { findInDocument, hotspotNumber, setHotspotNumber } from "../model/document";
import { objectBBox } from "../model/geometry";
import type { FillKind, IllustrationObject } from "../model/types";
import { exportCgm } from "../io/cgm";
import { importCgmPreferred } from "../io/cgm-backend";
import { exportGif } from "../io/gif";
import { exportSvg, importSvg } from "../io/svg";
import { blitCache, blitSprite, paintLiveObjects, SceneCache } from "../render/canvas-view";

export function mountApp(root: HTMLElement): Editor {
  const editor = new Editor();
  root.innerHTML = layout();
  const stage = root.querySelector<HTMLElement>("#stage")!;
  const overlay = root.querySelector<SVGSVGElement>("#overlay")!;
  const fileInput = root.querySelector<HTMLInputElement>("#file-input")!;
  let space = false;
  let lastScreen: { x: number; y: number } | null = null;
  let frame = 0;
  const cache = new SceneCache();
  const view = document.createElement("canvas");
  view.id = "view";
  stage.appendChild(view);

  const placeView = () => {
    view.style.position = "absolute";
    view.style.left = `${editor.panX}px`;
    view.style.top = `${editor.panY}px`;
    view.style.background = "#fff";
    view.style.boxShadow = "0 8px 24px rgba(0,0,0,.25)";
  };

  const paintView = (live: boolean) => {
    const kind = editor.dragKind();
    const skipIds =
      live && (kind === "move" || kind === "node" || kind === "resize" || kind === "rotate")
        ? new Set(editor.selection)
        : undefined;
    const grid = editor.snap ? editor.grid : 0;
    cache.ensure(editor.doc, { zoom: editor.zoom, grid, showHotspots: true, skipIds });
    const ctx = blitCache(view, cache.canvas, editor.doc, editor.zoom);
    if (!ctx) return;
    if (skipIds && kind === "move") {
      const selected = editor.selectedObjects();
      cache.ensureSprite(selected, editor.doc, editor.zoom);
      const delta = editor.previewMove();
      blitSprite(view, cache.sprite, delta.x, delta.y, editor.zoom);
    } else if (skipIds) {
      paintLiveObjects(ctx, editor.selectedObjects(), {
        zoom: editor.zoom,
        showHotspots: true,
      });
    }
    if (editor.draft) {
      paintLiveObjects(ctx, [editor.draft], { zoom: editor.zoom, showHotspots: true });
    }
    placeView();
  };

  const redraw = () => {
    frame = 0;
    const kind = editor.dragKind();
    const viewNotify = editor.takePendingView();
    const live = kind === "move" || kind === "node" || kind === "resize" || kind === "rotate" || !!editor.draft;
    if (viewNotify === "full" || (!kind && viewNotify === "geometry") || !live) {
      if (!kind) cache.invalidate();
    }
    paintView(live);
    drawOverlay(overlay, editor, stage.getBoundingClientRect());
    if (!kind || viewNotify === "full") {
      syncChrome(root, editor);
      syncTextEditor(root, editor);
    } else if (kind === "node" || kind === "resize" || kind === "rotate") {
      (root.querySelector("#status") as HTMLElement).textContent = editor.status;
    }
  };

  const scheduleRedraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(redraw);
  };

  editor.subscribe(scheduleRedraw);
  editor.subscribeHover(() => {
    const hover = editor.hover;
    (root.querySelector("#cursor") as HTMLElement).textContent = hover
      ? `${hover.x.toFixed(2)}, ${hover.y.toFixed(2)} ${editor.doc.unit}`
      : "";
  });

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
  root.querySelector("#btn-regroup")?.addEventListener("click", () => editor.regroupSelection());
  root.querySelector("#btn-hotspot")?.addEventListener("click", () => editor.convertToHotspot());
  root.querySelector("#btn-move")?.addEventListener("click", () => openMoveDialog(root, editor));
  root.querySelector("#btn-hs-number")?.addEventListener("click", () => openHotspotDialog(root, editor));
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
        const t0 = performance.now();
        editor.status = "正在导入 CGM…";
        editor.notify();
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
        const imported = await importCgmPreferred(await file.arrayBuffer());
        editor.setDoc(imported.doc);
        fitDocument(editor, stageWrap.getBoundingClientRect());
        editor.status = `已导入 CGM（${imported.source === "python" ? "Python 后端" : "浏览器解析"}），用时 ${Math.round(performance.now() - t0)} ms`;
        editor.notify();
      }
    } catch (err) {
      editor.status = err instanceof Error ? err.message : "导入失败";
      editor.notify();
    }
  });

  const stageWrap = root.querySelector<HTMLElement>("#stage-wrap")!;
  stageWrap.addEventListener("pointerdown", (ev) => {
    hideMenu(root);
    if (ev.button === 2) return;
    stageWrap.setPointerCapture(ev.pointerId);
    const rect = stageWrap.getBoundingClientRect();
    const p = editor.screenToDoc(ev.clientX, ev.clientY, rect);
    lastScreen = { x: ev.clientX, y: ev.clientY };
    editor.pointerDown(p, { shiftKey: ev.shiftKey, button: ev.button, space });
  });
  stageWrap.addEventListener("contextmenu", (ev) => {
    ev.preventDefault();
    const rect = stageWrap.getBoundingClientRect();
    const p = editor.screenToDoc(ev.clientX, ev.clientY, rect);
    editor.contextPoint = p;
    const hit = editor.hitObject(p);
    if (hit && !editor.selection.has(hit.id)) {
      editor.selection = new Set([hit.id]);
      editor.notify();
    }
    showContextMenu(root, editor, ev.clientX, ev.clientY, hit);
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
    cache.invalidate();
    paintView(false);
    drawOverlay(overlay, editor, stage.getBoundingClientRect());
  }, { passive: false });

  window.addEventListener("keydown", (ev) => {
    if (ev.code === "Space") space = true;
    if (isTyping(ev)) return;
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(ev.key) || ((ev.ctrlKey || ev.metaKey) && ["a", "c", "x", "v", "d", "g", "z", "y"].includes(ev.key.toLowerCase()))) {
      ev.preventDefault();
    }
    editor.keyDown(ev.key, { ctrl: ev.ctrlKey, meta: ev.metaKey, shiftKey: ev.shiftKey });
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
  root.querySelector("#hotspots")?.addEventListener("click", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-hotspot-id]");
    if (!row?.dataset.hotspotId) return;
    editor.selectHotspot(row.dataset.hotspotId);
  });
  root.querySelector("#hotspots")?.addEventListener("dblclick", (ev) => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>("[data-hotspot-id]");
    if (!row?.dataset.hotspotId) return;
    editor.selectHotspot(row.dataset.hotspotId);
    openHotspotDialog(root, editor);
  });
  root.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (!t.closest("#ctx-menu")) hideMenu(root);
    const act = t.closest<HTMLElement>("[data-cmd]")?.dataset.cmd;
    if (act) runCommand(root, editor, act);
  });
  root.querySelector("#move-dialog")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    applyMoveDialog(root, editor);
  });
  root.querySelector("#hotspot-dialog")?.addEventListener("submit", (ev) => {
    ev.preventDefault();
    applyHotspotDialog(root, editor);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => root.querySelector(`#${btn.dataset.closeDialog}`)?.classList.add("hidden"));
  });
  root.querySelector("#text-editor")?.addEventListener("keydown", (ev) => {
    const keyEv = ev as KeyboardEvent;
    const input = ev.target as HTMLInputElement;
    if (keyEv.key === "Enter") {
      keyEv.preventDefault();
      editor.commitTextEdit(input.value);
    } else if (keyEv.key === "Escape") {
      keyEv.preventDefault();
      editor.cancelTextEdit();
    }
  });
  root.querySelector("#text-editor")?.addEventListener("blur", (ev) => {
    if (!editor.editingTextId) return;
    editor.commitTextEdit((ev.target as HTMLInputElement).value);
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
    importCgm: async (bytes: Uint8Array) => {
      const imported = await importCgmPreferred(bytes);
      editor.setDoc(imported.doc);
      return imported;
    },
  };
  return editor;
}

function fitDocument(editor: Editor, rect: DOMRect): void {
  const zx = (rect.width - 48) / Math.max(editor.doc.width, 1);
  const zy = (rect.height - 48) / Math.max(editor.doc.height, 1);
  editor.zoom = Math.min(8, Math.max(0.4, Math.min(zx, zy)));
  editor.panX = 24;
  editor.panY = 24;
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
      <button id="btn-regroup">重新组合</button>
      <button id="btn-move">移动</button>
      <button id="btn-hotspot">热点</button>
      <button id="btn-hs-number">热点号</button>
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
        <section class="panel hotspots">
          <h2>热点</h2>
          <div id="hotspots"></div>
        </section>
        <section class="panel props">
          <h2>属性</h2>
          <div id="props"></div>
        </section>
      </aside>
    </div>
    <footer class="statusbar"><span id="status">就绪</span><span id="cursor"></span></footer>
    <div id="ctx-menu" class="ctx-menu hidden"></div>
    <div id="move-dialog" class="dialog hidden">
      <form>
        <h3>移动</h3>
        <p class="hint">位置按选区包围盒左下角计算，与 Cortona2D 的 Move 对话框一致。</p>
        <div class="field"><label>位置 X</label><input name="x" type="number" step="any" /></div>
        <div class="field"><label>位置 Y</label><input name="y" type="number" step="any" /></div>
        <div class="field"><label>偏移 X</label><input name="dx" type="number" step="any" value="0" /></div>
        <div class="field"><label>偏移 Y</label><input name="dy" type="number" step="any" value="0" /></div>
        <div class="row-actions">
          <button type="submit" class="primary">应用</button>
          <button type="button" data-close-dialog="move-dialog">取消</button>
        </div>
      </form>
    </div>
    <div id="hotspot-dialog" class="dialog hidden">
      <form>
        <h3>修改热点</h3>
        <div class="field"><label>热点号</label><input name="number" /></div>
        <div class="field"><label>热点 ID</label><input name="id" /></div>
        <div class="field"><label>名称</label><input name="name" /></div>
        <div class="field"><label>屏幕提示</label><input name="tip" /></div>
        <div class="field"><label>链接</label><input name="link" /></div>
        <div class="row-actions">
          <button type="submit" class="primary">应用</button>
          <button type="button" data-close-dialog="hotspot-dialog">取消</button>
        </div>
      </form>
    </div>
    <input id="text-editor" class="text-editor hidden" />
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
      const objs = renderObjectRows(layer.objects, editor, 0);
      return `<div class="layer-row ${layer.id === editor.activeLayerId ? "active" : ""}" data-layer-id="${layer.id}">
        <button data-act="toggle-layer">${layer.visible ? "隐藏" : "显示"}</button>
        <strong>${escapeHtml(layer.name)}</strong>
        <button data-act="layer-up" title="上移图层">↑</button>
        <button data-act="layer-down" title="下移图层">↓</button>
      </div>${objs}`;
    })
    .join("");

  const hotspotsEl = root.querySelector("#hotspots")!;
  const hotspots = editor.hotspots();
  hotspotsEl.innerHTML = hotspots.length
    ? hotspots
        .map((o) => {
          const num = hotspotNumber(o) || "—";
          const active = editor.selection.has(o.id) ? "active" : "";
          return `<div class="obj-row ${active}" data-hotspot-id="${escapeHtml(o.hotspot!.id)}"><strong>${escapeHtml(num)}</strong><span>${escapeHtml(o.hotspot!.id)}</span></div>`;
        })
        .join("")
    : `<p class="hint">当前图中没有热点。选中图形后可用右键菜单创建热点。</p>`;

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
  const number = hotspotNumber(obj);
  return `
    <div class="field"><label>名称</label><input data-prop="name" value="${escapeHtml(obj.name)}" /></div>
    <div class="field"><label>热点号</label><input data-prop="hsNumber" value="${escapeHtml(number)}" /></div>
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
    <div class="field"><label>热点 ID</label><input data-prop="hsId" value="${escapeHtml(hs?.id || "")}" /></div>
    <div class="field"><label>链接</label><input data-prop="hsLink" value="${escapeHtml(hs?.link || "")}" /></div>
    <div class="field"><label>屏幕提示</label><input data-prop="hsTip" value="${escapeHtml(hs?.screentip || "")}" /></div>
    ${obj.type === "path" || obj.type === "polyline" ? `<p class="hint">线段靠拉点改变长短和形状。拖动方块端点；Shift+单击或双击线段添加点；右键可转为贝塞尔曲线，再拖动圆点控制柄。</p>` : ""}
  `;
}

function applyProp(editor: Editor, input: HTMLInputElement): void {
  const obj = editor.selectedObjects()[0];
  if (!obj) return;
  const found = findInDocument(editor.doc, obj.id);
  if (!found) return;
  if (input.dataset.prop === "hsNumber") {
    editor.applyHotspotNumber(input.value);
    return;
  }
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
  if (prop === "text" && obj.type === "text") {
    obj.text = v;
    const host = editor.hotspotHost(obj.id);
    if (host?.hotspot) setHotspotNumber(host, v);
  }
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
    parts.push(`<rect x="${x}" y="${y}" width="${Math.max(w, 1)}" height="${Math.max(h, 1)}" fill="none" stroke="#3d8bfd" stroke-dasharray="4 3"/>`);
    if (!editor.editableSelection()) {
      const handles = [
        [x, y], [x + w / 2, y], [x + w, y], [x + w, y + h / 2],
        [x + w, y + h], [x + w / 2, y + h], [x, y + h], [x, y + h / 2],
      ];
      for (const [hx, hy] of handles) parts.push(`<rect x="${hx - 4}" y="${hy - 4}" width="8" height="8" fill="#fff" stroke="#3d8bfd"/>`);
      parts.push(`<circle cx="${x + w / 2}" cy="${y - 16}" r="5" fill="#3d8bfd"/>`);
    }
  }
  for (const line of editor.handleLines()) {
    parts.push(`<line x1="${editor.panX + line.a.x * editor.zoom}" y1="${editor.panY + line.a.y * editor.zoom}" x2="${editor.panX + line.b.x * editor.zoom}" y2="${editor.panY + line.b.y * editor.zoom}" stroke="#0f766e" stroke-width="1"/>`);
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

function renderObjectRows(objects: IllustrationObject[], editor: Editor, depth: number): string {
  const bulky = depth === 0 && objects.length > 40;
  const visible = bulky
    ? objects.filter((o) => o.hotspot || o.type === "group" || o.type === "text" || editor.selection.has(o.id))
    : objects;
  const rows = visible
    .map((o) => {
      const num = o.hotspot ? hotspotNumber(o) : "";
      const label = o.hotspot
        ? `◎ ${num || o.hotspot.id}`
        : o.type === "text"
          ? o.text || o.name
          : o.name;
      const row = `<div class="obj-row ${editor.selection.has(o.id) ? "active" : ""}" data-obj-id="${o.id}" style="padding-left:${8 + depth * 12}px">${escapeHtml(label)}</div>`;
      const kids = o.type === "group" ? renderObjectRows(o.children, editor, depth + 1) : "";
      return row + kids;
    })
    .join("");
  if (!bulky) return rows;
  const hidden = objects.length - visible.length;
  return `${rows}<p class="hint">图层中有 ${objects.length} 个图形。圈选或单击即可编辑对应的线，已选 ${editor.selection.size} 个。${hidden > 0 ? `未列出 ${hidden} 条线。` : ""}</p>`;
}

function hideMenu(root: HTMLElement): void {
  root.querySelector("#ctx-menu")?.classList.add("hidden");
}

function showContextMenu(
  root: HTMLElement,
  editor: Editor,
  x: number,
  y: number,
  hit: IllustrationObject | null,
): void {
  const menu = root.querySelector<HTMLElement>("#ctx-menu")!;
  const selected = editor.selectedObjects();
  const hasSel = selected.length > 0;
  const hasGroup = selected.some((o) => o.type === "group");
  const hasHotspot = selected.some((o) => o.hotspot);
  const canGroup = selected.length >= 2;
  const items: [string, string, boolean?][] = [
    ["group", "组合", !canGroup],
    ["ungroup", "取消组合", !hasGroup],
    ["regroup", "重新组合"],
    ["move", "移动...", !hasSel],
    ["dup", "克隆", !hasSel],
    ["front", "置于顶层", !hasSel],
    ["back", "置于底层", !hasSel],
    ["hotspot", "创建热点", !hasSel],
    ["hs-number", "修改热点号...", !hasSel],
    ["hs-remove", "取消热点", !hasHotspot],
    ["add-point", "添加点", !hasSel],
    ["to-curve", "转为曲线", !hasSel],
    ["to-line", "转为直线", !hasSel],
    ["edit-text", "编辑文字", !hit && !hasSel],
    ["delete", "删除", !hasSel],
    ["select-all", "全选"],
  ];
  menu.innerHTML = items
    .map(([cmd, label, disabled]) => `<button data-cmd="${cmd}" ${disabled ? "disabled" : ""}>${label}</button>`)
    .join("");
  menu.classList.remove("hidden");
  menu.style.left = `${Math.min(x, window.innerWidth - 180)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 320)}px`;
}

function runCommand(root: HTMLElement, editor: Editor, cmd: string): void {
  hideMenu(root);
  if (cmd === "group") editor.groupSelection(false);
  if (cmd === "ungroup") editor.ungroupSelection();
  if (cmd === "regroup") editor.regroupSelection();
  if (cmd === "move") openMoveDialog(root, editor);
  if (cmd === "dup") editor.duplicateSelection();
  if (cmd === "front") editor.changeOrder("front");
  if (cmd === "back") editor.changeOrder("back");
  if (cmd === "hotspot") editor.convertToHotspot();
  if (cmd === "hs-number") openHotspotDialog(root, editor);
  if (cmd === "hs-remove") editor.removeHotspot();
  if (cmd === "add-point" && editor.contextPoint) editor.addPointAt(editor.contextPoint);
  if (cmd === "to-curve") editor.convertSelectionToCurve(editor.contextPoint ?? undefined);
  if (cmd === "to-line") editor.convertSelectionToLine(editor.contextPoint ?? undefined);
  if (cmd === "edit-text") editor.beginTextEdit();
  if (cmd === "delete") editor.deleteSelection();
  if (cmd === "select-all") editor.selectAll();
}

function openMoveDialog(root: HTMLElement, editor: Editor): void {
  const box = editor.selectionBox();
  if (!box) {
    editor.status = "请先选择要移动的对象";
    editor.notify();
    return;
  }
  const dialog = root.querySelector<HTMLElement>("#move-dialog")!;
  (dialog.querySelector("[name=x]") as HTMLInputElement).value = box.x.toFixed(2);
  (dialog.querySelector("[name=y]") as HTMLInputElement).value = (box.y + box.height).toFixed(2);
  (dialog.querySelector("[name=dx]") as HTMLInputElement).value = "0";
  (dialog.querySelector("[name=dy]") as HTMLInputElement).value = "0";
  dialog.classList.remove("hidden");
}

function applyMoveDialog(root: HTMLElement, editor: Editor): void {
  const dialog = root.querySelector<HTMLElement>("#move-dialog")!;
  const dx = Number((dialog.querySelector("[name=dx]") as HTMLInputElement).value) || 0;
  const dy = Number((dialog.querySelector("[name=dy]") as HTMLInputElement).value) || 0;
  if (dx || dy) editor.shiftSelection(dx, dy);
  else {
    const x = Number((dialog.querySelector("[name=x]") as HTMLInputElement).value);
    const y = Number((dialog.querySelector("[name=y]") as HTMLInputElement).value);
    editor.moveSelectionTo(x, y);
  }
  dialog.classList.add("hidden");
}

function openHotspotDialog(root: HTMLElement, editor: Editor): void {
  const obj = editor.selectedObjects()[0];
  if (!obj) {
    editor.status = "请先选择热点";
    editor.notify();
    return;
  }
  const host = obj.hotspot ? obj : editor.hotspotHost(obj.id) ?? obj;
  const dialog = root.querySelector<HTMLElement>("#hotspot-dialog")!;
  (dialog.querySelector("[name=number]") as HTMLInputElement).value = hotspotNumber(host);
  (dialog.querySelector("[name=id]") as HTMLInputElement).value = host.hotspot?.id ?? "";
  (dialog.querySelector("[name=name]") as HTMLInputElement).value = host.hotspot?.name ?? "";
  (dialog.querySelector("[name=tip]") as HTMLInputElement).value = host.hotspot?.screentip ?? "";
  (dialog.querySelector("[name=link]") as HTMLInputElement).value = host.hotspot?.link ?? "";
  dialog.classList.remove("hidden");
  (dialog.querySelector("[name=number]") as HTMLInputElement).focus();
}

function applyHotspotDialog(root: HTMLElement, editor: Editor): void {
  const dialog = root.querySelector<HTMLElement>("#hotspot-dialog")!;
  const number = (dialog.querySelector("[name=number]") as HTMLInputElement).value;
  const id = (dialog.querySelector("[name=id]") as HTMLInputElement).value;
  const name = (dialog.querySelector("[name=name]") as HTMLInputElement).value;
  const tip = (dialog.querySelector("[name=tip]") as HTMLInputElement).value;
  const link = (dialog.querySelector("[name=link]") as HTMLInputElement).value;
  const obj = editor.selectedObjects()[0];
  if (!obj) return;
  if (!obj.hotspot) editor.convertToHotspot();
  if (number) editor.applyHotspotNumber(number);
  const currentId = editor.selectedObjects()[0]?.hotspot?.id;
  if (id && id !== currentId) editor.applyHotspotId(id);
  const host = editor.selectedObjects()[0];
  if (host?.hotspot) {
    editor.checkpoint();
    host.hotspot.name = name;
    host.hotspot.screentip = tip;
    host.hotspot.link = link;
    editor.notify();
  }
  dialog.classList.add("hidden");
}

function syncTextEditor(root: HTMLElement, editor: Editor): void {
  const input = root.querySelector<HTMLInputElement>("#text-editor")!;
  if (!editor.editingTextId) {
    input.classList.add("hidden");
    return;
  }
  const found = findInDocument(editor.doc, editor.editingTextId);
  if (!found || found.object.type !== "text") {
    input.classList.add("hidden");
    return;
  }
  const wrap = root.querySelector("#stage-wrap")!.getBoundingClientRect();
  const text = found.object;
  input.classList.remove("hidden");
  input.style.left = `${wrap.left + editor.panX + text.x * editor.zoom}px`;
  input.style.top = `${wrap.top + editor.panY + (text.y - text.fontSize) * editor.zoom}px`;
  input.style.minWidth = `${Math.max(56, text.fontSize * editor.zoom * Math.max(text.text.length, 2))}px`;
  if (document.activeElement !== input) {
    input.value = text.text;
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
  }
}
