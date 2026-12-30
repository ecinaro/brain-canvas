import type { Connection, EdgeChangeset, NodeChangeset, XYPosition } from "@xyflow/react";
import { create } from "zustand";
import { CARD_SPECS, inHandle, outHandle, portOf, type CardData, type CardKind, type PortType } from "../cards/cardTypes";
import type { CanvasEdge, CanvasNode, CardNode, Tool, ToolStyle } from "./types";

type Snapshot = { nodes: CanvasNode[]; edges: CanvasEdge[] };

const HISTORY_LIMIT = 100;
const PREFS_KEY = "braincanvas:prefs";

/** Frame en altta durur ama tuval zemininin üstünde kalmalı (negatif z sürüklemeyi engeller). */
export const FRAME_Z = 0;

type CanvasState = {
  projectId: string | null;
  projectName: string;
  theme: "dark" | "light";
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  tool: Tool;
  toolStyle: ToolStyle;
  editingId: string | null;
  past: Snapshot[];
  future: Snapshot[];

  setProject: (id: string, name: string, nodes: CanvasNode[], edges: CanvasEdge[]) => void;
  setProjectName: (name: string) => void;
  setTheme: (theme: "dark" | "light") => void;
  setTool: (tool: Tool) => void;
  setToolStyle: (patch: Partial<ToolStyle>) => void;
  setEditing: (id: string | null) => void;

  /** Değişiklikten önce mevcut durumu geri alma geçmişine yazar. */
  commit: () => void;
  onNodesChange: (changes: NodeChangeset<CanvasNode>) => void;
  onEdgesChange: (changes: EdgeChangeset<CanvasEdge>) => void;
  connect: (c: Connection) => boolean;
  setNodes: (updater: (nodes: CanvasNode[]) => CanvasNode[]) => void;
  addNode: (node: CanvasNode, opts?: { edit?: boolean }) => void;
  addCard: (kind: CardKind, position: XYPosition, data?: Partial<CardData>, opts?: { size?: { w: number; h: number } }) => CardNode;
  updateData: (id: string, patch: Record<string, unknown>, opts?: { commit?: boolean }) => void;
  removeNodes: (ids: string[]) => void;
  removeEdges: (ids: string[]) => void;
  duplicate: (ids: string[], offset?: number) => string[];
  bringTo: (id: string, where: "front" | "back") => void;
  selectAll: () => void;
  undo: () => void;
  redo: () => void;
};

export const newId = () => crypto.randomUUID();

/** Geçmişe ve diske sadece kalıcı alanlar yazılır (seçim, sürükleme durumu değil). */
export const clean = (nodes: CanvasNode[]): CanvasNode[] =>
  nodes.map((n) => {
    const { selected: _s, dragging: _d, resizing: _r, measured: _m, ...rest } = n as CanvasNode & { resizing?: boolean };
    return rest as CanvasNode;
  });

export const cleanEdges = (edges: CanvasEdge[]): CanvasEdge[] =>
  edges.map((e) => {
    const { selected: _s, ...rest } = e;
    return rest;
  });

const maxZ = (nodes: CanvasNode[]) =>
  nodes.reduce((m, n) => (n.type === "frame" ? m : Math.max(m, n.zIndex ?? 0)), 0);

type Prefs = Pick<CanvasState, "theme" | "toolStyle">;
const prefs: Partial<Prefs> = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
  } catch {
    return {};
  }
})();

export const useCanvas = create<CanvasState>((set, get) => ({
  projectId: null,
  projectName: "",
  theme: prefs.theme ?? "dark",
  nodes: [],
  edges: [],
  tool: "select",
  toolStyle: (() => {
    const base: ToolStyle = {
      penColor: "#F2F2F2",
      penSize: 6,
      penOpacity: 1,
      penBrush: "ink",
      pens: [],
      penIndex: 0,
      eraserSize: 14,
      shapeKind: "rect",
      shapeStroke: "#C9C9CC",
      shapeFill: "transparent",
      shapeStrokeWidth: 2,
      ...prefs.toolStyle,
    };
    // Eski kayıtta kalem listesi yok: mevcut kalem + kırmızı + fosforlu ile başla.
    if (!base.pens?.length)
      base.pens = [
        { color: base.penColor, size: base.penSize, opacity: base.penOpacity },
        { color: "#E5322D", size: 6, opacity: 1 },
        { color: "#FFE14D", size: 24, opacity: 0.4, brush: "highlighter" },
        { color: "#F2F2F2", size: 10, opacity: 1, brush: "chalk" },
      ];
    // Stil gelmeden önceki kayıt: fosforluyu tanı, tebeşir kalemini ekle.
    if (base.pens.every((p) => !p.brush)) {
      base.pens = base.pens.map((p) => ({ ...p, brush: p.size >= 20 && p.opacity < 0.6 ? "highlighter" : "ink" }));
      if (base.pens.length < 8) base.pens.push({ color: "#F2F2F2", size: 10, opacity: 1, brush: "chalk" });
    }
    base.penIndex = Math.min(Math.max(0, base.penIndex ?? 0), base.pens.length - 1);
    const p = base.pens[base.penIndex];
    return { ...base, penColor: p.color, penSize: p.size, penOpacity: p.opacity, penBrush: p.brush ?? "ink" };
  })(),
  editingId: null,
  past: [],
  future: [],

  setProject: (projectId, projectName, nodes, edges) =>
    set({ projectId, projectName, nodes, edges, past: [], future: [], editingId: null, tool: "select" }),
  setProjectName: (projectName) => set({ projectName }),
  setTheme: (theme) => set({ theme }),
  setTool: (tool) => set({ tool, editingId: null }),
  setToolStyle: (patch) => {
    const next = { ...get().toolStyle, ...patch };
    // Etkin kalemin rengi/kalınlığı değişince o kalem yuvası da güncellenir.
    if (("penColor" in patch || "penSize" in patch || "penOpacity" in patch || "penBrush" in patch) && !("pens" in patch)) {
      next.pens = next.pens.map((p, i) =>
        i === next.penIndex ? { color: next.penColor, size: next.penSize, opacity: next.penOpacity, brush: next.penBrush } : p,
      );
    }
    set({ toolStyle: next });
  },
  setEditing: (editingId) => set({ editingId }),

  commit: () => {
    const { nodes, edges, past } = get();
    const next = [...past, { nodes: clean(nodes), edges: cleanEdges(edges) }];
    if (next.length > HISTORY_LIMIT) next.shift();
    set({ past: next, future: [] });
  },

  onNodesChange: (changes) => {
    if (changes.getByType("remove").length) get().commit();
    set({ nodes: changes.applyTo(get().nodes) });
  },

  onEdgesChange: (changes) => {
    if (changes.getByType("remove").length) get().commit();
    set({ edges: changes.applyTo(get().edges) });
  },

  /** Sadece aynı veri türündeki çıkış → giriş bağlanır (metin → metin, görsel → görsel). */
  connect: (c) => {
    const from = portOf(c.sourceHandle);
    const to = portOf(c.targetHandle);
    if (!from || from !== to || c.source === c.target) return false;
    const exists = get().edges.some(
      (e) => e.source === c.source && e.target === c.target && e.sourceHandle === c.sourceHandle && e.targetHandle === c.targetHandle,
    );
    if (exists) return false;
    get().commit();
    const edge: CanvasEdge = {
      id: newId(),
      source: c.source,
      target: c.target,
      sourceHandle: c.sourceHandle,
      targetHandle: c.targetHandle,
      type: "chrome",
      data: { port: from },
    };
    set({ edges: [...get().edges, edge] });
    return true;
  },

  setNodes: (updater) => set({ nodes: updater(get().nodes) }),

  addNode: (node, opts) => {
    get().commit();
    const nodes = get().nodes.map((n) => (n.selected ? { ...n, selected: false } : n));
    const z = node.type === "frame" ? FRAME_Z : maxZ(nodes) + 1;
    set({
      nodes: [...nodes, { ...node, zIndex: z, selected: true } as CanvasNode],
      editingId: opts?.edit ? node.id : null,
    });
  },

  addCard: (kind, position, data, opts) => {
    const spec = CARD_SPECS[kind];
    const node: CardNode = {
      id: newId(),
      type: kind,
      position,
      width: opts?.size?.w ?? spec.width,
      height: opts?.size?.h ?? spec.height,
      data: { title: spec.label, ...(kind === "table" ? { rows: [["", "", ""], ["", "", ""], ["", "", ""]] } : {}), ...data },
    };
    get().addNode(node);
    return node;
  },

  updateData: (id, patch, opts) => {
    if (opts?.commit !== false) get().commit();
    set({
      nodes: get().nodes.map((n) => (n.id === id ? ({ ...n, data: { ...n.data, ...patch } } as CanvasNode) : n)),
    });
  },

  removeNodes: (ids) => {
    if (!ids.length) return;
    get().commit();
    const drop = new Set(ids);
    set({
      nodes: get().nodes.filter((n) => !drop.has(n.id)),
      edges: get().edges.filter((e) => !drop.has(e.source) && !drop.has(e.target)),
      editingId: null,
    });
  },

  removeEdges: (ids) => {
    if (!ids.length) return;
    get().commit();
    const drop = new Set(ids);
    set({ edges: get().edges.filter((e) => !drop.has(e.id)) });
  },

  duplicate: (ids, offset = 24) => {
    if (!ids.length) return [];
    get().commit();
    const src = get().nodes.filter((n) => ids.includes(n.id));
    let z = maxZ(get().nodes);
    const copies = src.map(
      (n) =>
        ({
          ...structuredClone(clean([n])[0]),
          id: newId(),
          position: { x: n.position.x + offset, y: n.position.y + offset },
          zIndex: n.type === "frame" ? FRAME_Z : ++z,
          selected: true,
        }) as CanvasNode,
    );
    set({
      nodes: [...get().nodes.map((n) => ({ ...n, selected: false }) as CanvasNode), ...copies],
    });
    return copies.map((c) => c.id);
  },

  bringTo: (id, where) => {
    get().commit();
    const nodes = get().nodes;
    if (where === "front") {
      const z = maxZ(nodes) + 1;
      set({ nodes: nodes.map((n) => (n.id === id ? { ...n, zIndex: z } : n)) });
    } else {
      // Arkaya: bu nesne 1 olur, diğerleri bir kademe yukarı kayar (frame'ler hep 0).
      set({
        nodes: nodes.map((n) =>
          n.type === "frame" ? n : n.id === id ? { ...n, zIndex: 1 } : { ...n, zIndex: (n.zIndex ?? 1) + 1 },
        ),
      });
    }
  },

  selectAll: () => set({ nodes: get().nodes.map((n) => ({ ...n, selected: true }) as CanvasNode) }),

  undo: () => {
    const { past, future, nodes, edges } = get();
    const prev = past[past.length - 1];
    if (!prev) return;
    set({
      past: past.slice(0, -1),
      future: [{ nodes: clean(nodes), edges: cleanEdges(edges) }, ...future],
      nodes: prev.nodes,
      edges: prev.edges,
      editingId: null,
    });
  },

  redo: () => {
    const { past, future, nodes, edges } = get();
    const next = future[0];
    if (!next) return;
    set({
      past: [...past, { nodes: clean(nodes), edges: cleanEdges(edges) }],
      future: future.slice(1),
      nodes: next.nodes,
      edges: next.edges,
      editingId: null,
    });
  },
}));

/** İki kartı uygun portlardan bağlar (menüden kart eklerken). */
export function connectCards(sourceId: string, targetId: string, port: PortType) {
  return useCanvas.getState().connect({
    source: sourceId,
    target: targetId,
    sourceHandle: outHandle(port),
    targetHandle: inHandle(port),
  });
}

// Uygulama tercihleri (tema, araç ayarları) tarayıcı deposunda; tuval içeriği canvas.db'de.
let prefsTimer: number | undefined;
useCanvas.subscribe((s, prev) => {
  if (s.theme === prev.theme && s.toolStyle === prev.toolStyle) return;
  window.clearTimeout(prefsTimer);
  prefsTimer = window.setTimeout(() => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme: s.theme, toolStyle: s.toolStyle }));
  }, 200);
});
