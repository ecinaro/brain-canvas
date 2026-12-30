import type { Edge, Node } from "@xyflow/react";
import type { CardData, CardKind } from "../cards/cardTypes";

export type Tool = "select" | "hand" | "pen" | "eraser" | "shape" | "text" | "note" | "frame";
export type ShapeKind = "rect" | "ellipse" | "line" | "arrow" | "star";
export type FontKey = "anton" | "serif" | "arimo";
export type Align = "left" | "center" | "right";
export type NoteTone = "graphite" | "silver" | "pearl" | "smoke";
export type Dash = "solid" | "dashed" | "dotted";

/** Her nesnede ortak dönüşüm: 360° döndürme ve çevirme. */
export type Transform = {
  rotation?: number;
  flipH?: boolean;
  flipV?: boolean;
};

export type ShapeData = Transform & {
  kind: ShapeKind;
  /** Boya: düz renk, degrade ya da malzeme (bkz. canvas/paint.tsx) */
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  dash?: Dash;
  radius?: number;
  /** Ok: iki uçta da başlık */
  arrowBoth?: boolean;
  /** Çizgi ve ok için çizim yönü */
  flipX?: boolean;
  flipY?: boolean;
};

export type StrokeData = Transform & {
  /** Düğümün sol üst köşesine göre noktalar: [x, y, basınç] */
  points: [number, number, number][];
  /** Çizildiği andaki kutu boyutu; yeniden boyutlandırmada ölçek için */
  baseW: number;
  baseH: number;
  color: string;
  size: number;
  opacity: number;
  /** Kalem stili; eski çizgilerde yok, "ink" sayılır */
  brush?: PenBrush;
};

export type PenBrush =
  | "ink"
  | "marker"
  | "pencil"
  | "brush"
  | "calligraphy"
  | "highlighter"
  | "chalk"
  | "neon"
  | "dashed"
  | "dotted";

export type TextData = Transform & {
  text: string;
  font: FontKey;
  fontSize: number;
  align: Align;
  color: string;
};

export type NoteData = Transform & {
  text: string;
  tone: NoteTone;
  fontSize: number;
};

export type FrameData = {
  label: string;
};

/** A card holding a full tldraw board; doc is tldraw's own document snapshot. */
export type TldrawData = {
  title?: string;
  doc?: unknown;
};

export type ShapeNode = Node<ShapeData, "shape">;
export type TldrawNode = Node<TldrawData, "tldraw">;
export type StrokeNode = Node<StrokeData, "stroke">;
export type TextNode = Node<TextData, "text">;
export type NoteNode = Node<NoteData, "note">;
export type FrameNode = Node<FrameData, "frame">;
export type CardNode = Node<CardData, CardKind>;

export type CanvasNode = ShapeNode | StrokeNode | TextNode | NoteNode | FrameNode | TldrawNode | CardNode;
export type CanvasEdge = Edge;

/** Kayıtlı bir kalem: kendi rengi, kalınlığı ve saydamlığı. */
export type PenPreset = { color: string; size: number; opacity: number; brush?: PenBrush };

export type ToolStyle = {
  /** Etkin kalemin değerleri (pens[penIndex] ile aynı tutulur) */
  penColor: string;
  penSize: number;
  penOpacity: number;
  penBrush: PenBrush;
  pens: PenPreset[];
  penIndex: number;
  /** Silgi yarıçapı (ekran pikseli) */
  eraserSize: number;
  shapeKind: ShapeKind;
  shapeStroke: string;
  shapeFill: string;
  shapeStrokeWidth: number;
};

export const NO_FILL = "transparent";

export const FONT_FAMILY: Record<FontKey, string> = {
  anton: '"Anton", Impact, sans-serif',
  serif: '"Instrument Serif", Georgia, serif',
  arimo: '"Arimo", Arial, sans-serif',
};
