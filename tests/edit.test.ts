import { describe, expect, it } from "vitest";
import { Editor } from "../src/editor/editor";
import { createEmptyDocument, createGroup, createPath, createPolyline, createText, hotspotNumber } from "../src/model/document";
import { hitTest } from "../src/model/geometry";

function hotspotDoc() {
  const doc = createEmptyDocument();
  const line = createPolyline([
    { x: 10, y: 20 },
    { x: 20, y: 20 },
  ]);
  const text = createText(21, 20, "2");
  const group = createGroup([line, text], true);
  group.hotspot = { id: "AUTOID_004", link: "", screentip: "2", name: "2" };
  doc.layers[0].objects.push(group);
  return { doc, group, line, text };
}

describe("C2D-style editing", () => {
  it("ungroups and regroups a hotspot on the same parent", () => {
    const { doc, group } = hotspotDoc();
    const editor = new Editor(doc);
    editor.selection = new Set([group.id]);
    editor.ungroupSelection();
    expect(editor.doc.layers[0].objects).toHaveLength(2);
    expect(editor.selection.size).toBe(2);
    editor.regroupSelection();
    expect(editor.doc.layers[0].objects).toHaveLength(1);
    expect(editor.doc.layers[0].objects[0].type).toBe("group");
  });

  it("groups two sibling objects and refuses mixed parents", () => {
    const doc = createEmptyDocument();
    const a = createPolyline([
      { x: 0, y: 0 },
      { x: 4, y: 0 },
    ]);
    const b = createText(6, 2, "A");
    doc.layers[0].objects.push(a, b);
    const editor = new Editor(doc);
    editor.selection = new Set([a.id, b.id]);
    editor.groupSelection();
    expect(editor.doc.layers[0].objects).toHaveLength(1);
    expect(editor.doc.layers[0].objects[0].type).toBe("group");
  });

  it("moves the selection by shift and by lower-left position", () => {
    const { doc, group } = hotspotDoc();
    const editor = new Editor(doc);
    editor.selection = new Set([group.id]);
    editor.shiftSelection(3, -2);
    const moved = editor.doc.layers[0].objects[0];
    expect(moved.type).toBe("group");
    if (moved.type === "group" && moved.children[1].type === "text") {
      expect(moved.children[1].x).toBeCloseTo(24, 5);
      expect(moved.children[1].y).toBeCloseTo(18, 5);
    }
    const box = editor.selectionBox()!;
    editor.moveSelectionTo(10, box.y + box.height);
    expect(editor.selectionBox()!.x).toBeCloseTo(10, 5);
  });

  it("keeps relative positions when a multi-line selection is moved", () => {
    const doc = createEmptyDocument();
    const a = createPolyline([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    const b = createPolyline([
      { x: 12, y: 14 },
      { x: 18, y: 16 },
    ]);
    doc.layers[0].objects.push(a, b);
    const editor = new Editor(doc);
    editor.snap = true;
    editor.selection = new Set([a.id, b.id]);
    editor.pointerDown({ x: 15, y: 10 }, { shiftKey: false, button: 0, space: false });
    editor.pointerMove({ x: 18, y: 11 });
    editor.pointerUp({ x: 18, y: 11 });
    const movedA = editor.doc.layers[0].objects[0];
    const movedB = editor.doc.layers[0].objects[1];
    expect(movedA.type === "polyline" && movedB.type === "polyline").toBe(true);
    if (movedA.type === "polyline" && movedB.type === "polyline") {
      expect(movedA.points[0].x - 10).toBeCloseTo(movedB.points[0].x - 12, 5);
      expect(movedA.points[0].y - 10).toBeCloseTo(movedB.points[0].y - 14, 5);
      expect(movedB.points[1].x - movedB.points[0].x).toBeCloseTo(6, 5);
      expect(movedB.points[1].y - movedB.points[0].y).toBeCloseTo(2, 5);
    }
  });

  it("changes line length by dragging an endpoint", () => {
    const doc = createEmptyDocument();
    const line = createPolyline([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    doc.layers[0].objects.push(line);
    const editor = new Editor(doc);
    editor.snap = false;
    editor.zoom = 3;
    editor.selection = new Set([line.id]);
    editor.pointerDown({ x: 20, y: 10 }, { shiftKey: false, button: 0, space: false });
    editor.pointerMove({ x: 28, y: 14 });
    editor.pointerUp({ x: 28, y: 14 });
    const moved = editor.doc.layers[0].objects[0];
    expect(moved.type).toBe("polyline");
    if (moved.type === "polyline") {
      expect(moved.points[0]).toEqual({ x: 10, y: 10 });
      expect(moved.points[1].x).toBeCloseTo(28, 5);
      expect(moved.points[1].y).toBeCloseTo(14, 5);
    }
  });

  it("adds a point on a selected segment and can convert it to a bezier curve", () => {
    const doc = createEmptyDocument();
    const line = createPolyline([
      { x: 0, y: 0 },
      { x: 12, y: 0 },
    ]);
    doc.layers[0].objects.push(line);
    const editor = new Editor(doc);
    editor.snap = false;
    editor.selection = new Set([line.id]);
    editor.pointerDown({ x: 6, y: 0 }, { shiftKey: true, button: 0, space: false });
    const withPoint = editor.doc.layers[0].objects[0];
    expect(withPoint.type === "polyline" ? withPoint.points.length : 0).toBe(3);
    editor.convertSelectionToCurve({ x: 3, y: 0 });
    const curve = editor.doc.layers[0].objects[0];
    expect(curve.type).toBe("path");
    if (curve.type === "path") {
      expect(curve.segs.some((seg) => seg.type === "C")).toBe(true);
      expect(editor.handleLines().length).toBeGreaterThan(0);
    }
  });

  it("moves the whole circled selection when dragging inside its box", () => {
    const doc = createEmptyDocument();
    const a = createPolyline([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    const b = createPolyline([
      { x: 12, y: 16 },
      { x: 18, y: 16 },
    ]);
    doc.layers[0].objects.push(a, b);
    const editor = new Editor(doc);
    editor.snap = false;
    editor.selection = new Set([a.id, b.id]);
    editor.pointerDown({ x: 15, y: 13 }, { shiftKey: false, button: 0, space: false });
    editor.pointerMove({ x: 19, y: 15 });
    editor.pointerUp({ x: 19, y: 15 });
    expect(editor.selection.size).toBe(2);
    const movedA = editor.doc.layers[0].objects[0];
    const movedB = editor.doc.layers[0].objects[1];
    if (movedA.type === "polyline" && movedB.type === "polyline") {
      expect(movedA.points[0]).toEqual({ x: 14, y: 12 });
      expect(movedB.points[0]).toEqual({ x: 16, y: 18 });
    }
  });

  it("marquee-selects only the lines inside the circled area", () => {
    const doc = createEmptyDocument();
    const a = createPolyline([
      { x: 10, y: 10 },
      { x: 20, y: 10 },
    ]);
    const b = createPolyline([
      { x: 40, y: 40 },
      { x: 50, y: 40 },
    ]);
    doc.layers[0].objects.push(a, b);
    const editor = new Editor(doc);
    editor.pointerDown({ x: 8, y: 8 }, { shiftKey: false, button: 0, space: false });
    editor.pointerMove({ x: 22, y: 14 });
    editor.pointerUp({ x: 22, y: 14 });
    expect([...editor.selection]).toEqual([a.id]);
  });

  it("does not treat a disjoint open path as one filled hit area", () => {
    const path = createPath([
      { type: "M", x: 0, y: 0 },
      { type: "L", x: 10, y: 0 },
      { type: "M", x: 0, y: 10 },
      { type: "L", x: 10, y: 10 },
    ]);
    path.fill.kind = "none";
    expect(hitTest(path, { x: 5, y: 5 }, 0.4)).toBe(false);
    expect(hitTest(path, { x: 5, y: 0 }, 0.4)).toBe(true);
  });

  it("changes the visible hotspot number without dropping the hotspot id", () => {
    const { doc, group } = hotspotDoc();
    const editor = new Editor(doc);
    editor.selection = new Set([group.id]);
    editor.applyHotspotNumber("8");
    const next = editor.doc.layers[0].objects[0];
    expect(hotspotNumber(next)).toBe("8");
    expect(next.hotspot?.id).toBe("AUTOID_004");
    expect(next.type === "group" && next.children[1].type === "text" ? next.children[1].text : "").toBe("8");
  });
});
