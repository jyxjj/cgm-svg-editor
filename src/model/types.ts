export type Unit = "mm" | "in";

export type FillKind = "none" | "solid" | "hatch";

export interface HatchStyle {
  /** WebCGM hatch index 1–6, or a negative custom index. */
  index: number;
  angle: number;
  spacing: number;
  cross: boolean;
  color: string;
}

export interface StrokeStyle {
  color: string;
  width: number;
  dash: number[];
}

export interface FillStyle {
  kind: FillKind;
  color: string;
  hatch: HatchStyle;
}

export interface Hotspot {
  id: string;
  link: string;
  screentip: string;
  name: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface PathSeg {
  type: "M" | "L" | "C" | "Z";
  x?: number;
  y?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
}

export type ObjectType =
  | "polyline"
  | "rectangle"
  | "ellipse"
  | "arc"
  | "path"
  | "text"
  | "group";

export interface BaseObject {
  id: string;
  type: ObjectType;
  name: string;
  visible: boolean;
  locked: boolean;
  rotation: number;
  stroke: StrokeStyle;
  fill: FillStyle;
  hotspot: Hotspot | null;
}

export interface PolylineObject extends BaseObject {
  type: "polyline";
  points: Point[];
  closed: boolean;
}

export interface RectangleObject extends BaseObject {
  type: "rectangle";
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface EllipseObject extends BaseObject {
  type: "ellipse";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}

export interface ArcObject extends BaseObject {
  type: "arc";
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  startAngle: number;
  endAngle: number;
}

export interface PathObject extends BaseObject {
  type: "path";
  segs: PathSeg[];
}

export type TextAlignH = "left" | "centre" | "right";
export type TextAlignV = "top" | "cap" | "half" | "base" | "bottom";

export interface TextObject extends BaseObject {
  type: "text";
  x: number;
  y: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  alignH: TextAlignH;
  alignV: TextAlignV;
}

export interface GroupObject extends BaseObject {
  type: "group";
  children: IllustrationObject[];
}

export type IllustrationObject =
  | PolylineObject
  | RectangleObject
  | EllipseObject
  | ArcObject
  | PathObject
  | TextObject
  | GroupObject;

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  objects: IllustrationObject[];
}

export interface IllustrationDocument {
  name: string;
  unit: Unit;
  width: number;
  height: number;
  background: string;
  layers: Layer[];
}

export type ToolId =
  | "select"
  | "polyline"
  | "rectangle"
  | "ellipse"
  | "arc"
  | "path"
  | "text"
  | "pan";

export const DEFAULT_HATCH: HatchStyle = {
  index: 1,
  angle: 0,
  spacing: 2,
  cross: false,
  color: "#1a1a1a",
};

export const DEFAULT_STROKE: StrokeStyle = {
  color: "#1a1a1a",
  width: 0.35,
  dash: [],
};

export const DEFAULT_FILL: FillStyle = {
  kind: "none",
  color: "#d9e4f2",
  hatch: { ...DEFAULT_HATCH },
};
