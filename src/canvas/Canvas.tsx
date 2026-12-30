import {
  Background,
  BackgroundVariant,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  type Node,
  type NodeChangeset,
} from "@xyflow/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { edgeTypes } from "../cards/Cards";
import { CARD_SPECS, inHandle, outHandle, portOf, sourcesFor, targetsFor, type CardKind, type PortType } from "../cards/cardTypes";
import { newId, useCanvas } from "../store/canvasStore";
import type { CanvasNode, FrameNode, ShapeNode, StrokeNode } from "../store/types";
import { AddMenu, type MenuPick } from "./AddMenu";
import { nodeTypes } from "./nodes";
import { StrokeShape } from "./brushes";
import { addTldrawCard } from "./TldrawNode";
import { paintSolid } from "./paint";
import { useDropPaste } from "./useDropPaste";
import { useShortcuts } from "./useShortcuts";
import { openWithDraft } from "../agent/agentStore";
import { registerFlow } from "../agent/tools";
import { fillVars, notePromptUse, placeTemplate, savePrompt, saveTemplate, templateVars, useLibrary, variablesOf } from "../library/library";
import { askFields } from "../ui/Ask";
import { toast } from "../ui/Toast";

/** Kart sağ tık menüsü: kütüphaneye kaydetme ve ajana sorma (yeni buton yerine). */
function NodeMenu({ x, y, id, onClose }: { x: number; y: number; id: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as HTMLElement) && onClose();
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [onClose]);
  const st = useCanvas.getState();
  const n = st.nodes.find((x) => x.id === id);
  if (!n) return null;
  const selected = st.nodes.filter((x) => x.selected).map((x) => x.id);
  const text = (n.data as { text?: string }).text?.trim();
  const items: { label: string; run: () => void | Promise<void> }[] = [];
  if (text)
    items.push({
      label: "Prompt'u kaydet",
      run: async () => {
        const got = await askFields("PROMPT KAYDET", ["Ad", "Etiketler (virgülle)"]);
        if (!got) return;
        await savePrompt(got["Ad"]?.trim() || text.slice(0, 40), text, (got["Etiketler (virgülle)"] ?? "").split(","));
        toast("Prompt kaydedildi.");
      },
    });
  items.push({
    label: selected.length > 1 ? `Şablon olarak kaydet (${selected.length} kart)` : "Şablon olarak kaydet",
    run: async () => {
      const got = await askFields("ŞABLON KAYDET", ["Ad"], "Metinlerdeki {değişken} alanları şablon açılırken sorulur.");
      if (!got?.["Ad"]?.trim()) return;
      await saveTemplate(got["Ad"].trim(), selected.length ? selected : [id]);
      toast("Şablon kaydedildi.");
    },
  });
  items.push({ label: "Ajana sor", run: () => openWithDraft("") });
  items.push({ label: "Çoğalt", run: () => void st.duplicate(selected.length ? selected : [id]) });
  items.push({ label: "Sil", run: () => st.removeNodes(selected.length ? selected : [id]) });
  return (
    <div className="add-menu chrome-panel node-menu" ref={ref} style={{ left: Math.min(x, window.innerWidth - 240), top: Math.min(y, window.innerHeight - 240) }}>
      {items.map((it) => (
        <button
          key={it.label}
          className="add-item"
          onClick={() => {
            onClose();
            void it.run();
          }}
        >
          <span>{it.label}</span>
        </button>
      ))}
    </div>
  );
}

/** Şablonu yerleştirir; {değişken} varsa önce sorar. */
async function openTemplate(id: string, at: { x: number; y: number }) {
  const t = useLibrary.getState().templates.find((x) => x.id === id);
  if (!t) return;
  const vars = templateVars(t);
  let vals: Record<string, string> = {};
  if (vars.length) {
    const got = await askFields(t.name.toLocaleUpperCase("tr"), vars, "Boş bırakılan alan kartta {değişken} olarak kalır.");
    if (!got) return;
    vals = got;
  }
  placeTemplate(t, at, vals);
}

/** Kayıtlı prompt'u yeni bir prompt kartı olarak koyar. */
async function insertPrompt(id: string, at: { x: number; y: number }) {
  const p = useLibrary.getState().prompts.find((x) => x.id === id);
  if (!p) return;
  const vars = variablesOf(p.text);
  let text = p.text;
  if (vars.length) {
    const got = await askFields(p.name.toLocaleUpperCase("tr"), vars);
    if (!got) return;
    text = fillVars(p.text, got);
  }
  notePromptUse(p.id);
  useCanvas.getState().addCard("prompt", at, { text, title: p.name });
}

type Menu = {
  x: number;
  y: number;
  flow: { x: number; y: number };
  connect?: { nodeId: string; port: PortType; dir: "out" | "in" };
} | null;
import "@xyflow/react/dist/style.css";
import "./canvas.css";
import { BrandLogo } from "../ui/ChromeDefs";

type Preview =
  | { kind: "pen"; pts: [number, number, number][] }
  | { kind: "rect"; x0: number; y0: number; x1: number; y1: number; shape: string }
  | { kind: "eraser"; x: number; y: number; r: number }
  | null;

const DRAW_TOOLS = new Set(["pen", "eraser", "shape", "text", "note", "frame"]);

/** Silgi: p noktası (tuval koordinatı) r yarıçapında bu kalem çizgisine değiyor mu. */
function strokeHit(n: StrokeNode, p: { x: number; y: number }, r: number) {
  const w = n.measured?.width ?? n.width ?? n.data.baseW;
  const h = n.measured?.height ?? n.height ?? n.data.baseH;
  const { x, y } = n.position;
  if (p.x < x - r || p.y < y - r || p.x > x + w + r || p.y > y + h + r) return false;
  const kx = w / (n.data.baseW || 1);
  const ky = h / (n.data.baseH || 1);
  const reach = r + (n.data.size * Math.max(kx, ky)) / 2;
  const pts = n.data.points;
  for (let i = 0; i < pts.length; i++) {
    const ax = x + pts[i][0] * kx;
    const ay = y + pts[i][1] * ky;
    const b = pts[i + 1] ?? pts[i];
    const bx = x + b[0] * kx;
    const by = y + b[1] * ky;
    // Noktanın parçaya en yakın uzaklığı
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / len)) : 0;
    if (Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)) <= reach) return true;
  }
  return false;
}

/** Bir düğümün tuvaldeki kutusu. */
export const boxOf = (n: Node) => ({
  x: n.position.x,
  y: n.position.y,
  w: n.measured?.width ?? n.width ?? 0,
  h: n.measured?.height ?? n.height ?? 0,
});

export function Canvas() {
  const nodes = useCanvas((s) => s.nodes);
  const edges = useCanvas((s) => s.edges);
  const tool = useCanvas((s) => s.tool);
  const onNodesChange = useCanvas((s) => s.onNodesChange);
  const onEdgesChange = useCanvas((s) => s.onEdgesChange);
  const [menu, setMenu] = useState<Menu>(null);
  const rf = useReactFlow<CanvasNode>();
  const wrapRef = useRef<HTMLDivElement>(null);
  const spaceDown = useShortcuts();
  const [preview, setPreview] = useState<Preview>(null);
  const [panning, setPanning] = useState(false);
  const createdAt = useRef(0);
  useDropPaste(wrapRef);
  useEffect(() => registerFlow(rf), [rf]);
  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; id: string } | null>(null);

  const openPalette = (clientX: number, clientY: number) =>
    setMenu({ x: clientX, y: clientY, flow: rf.screenToFlowPosition({ x: clientX, y: clientY }) });

  /** Menüden seçim: palet kart/metin/not ekler; bağlantı menüsünde yeni kartı kabloyla bağlar. */
  const onMenuPick = (pick: MenuPick) => {
    const m = menu;
    setMenu(null);
    if (!m) return;
    const st = useCanvas.getState();
    if (pick === "text" || pick === "note") {
      createdAt.current = performance.now();
      st.addNode(
        pick === "note"
          ? { id: newId(), type: "note", position: m.flow, width: 220, height: 180, data: { text: "", tone: "graphite", fontSize: 16 } }
          : { id: newId(), type: "text", position: m.flow, width: 260, height: 52, data: { text: "", font: "anton", fontSize: 40, align: "left", color: "#F2F2F2" } },
        { edit: true },
      );
      return;
    }
    if (pick === "tldraw") return addTldrawCard(m.flow);
    if (pick.startsWith("skill:")) return openWithDraft(`/${pick.slice(6)} `);
    if (pick.startsWith("template:")) return void openTemplate(pick.slice(9), m.flow);
    if (pick.startsWith("prompt:")) return void insertPrompt(pick.slice(7), m.flow);
    const spec = CARD_SPECS[pick as CardKind];
    const c = m.connect;
    // Kablo ucunda: yeni kartın girişi (ya da çıkışı) imlecin olduğu yere gelsin.
    const pos = c
      ? { x: c.dir === "out" ? m.flow.x + 16 : m.flow.x - spec.width - 16, y: m.flow.y - spec.height / 2 }
      : m.flow;
    const card = st.addCard(pick as CardKind, pos);
    if (c) {
      if (c.dir === "out") st.connect({ source: c.nodeId, target: card.id, sourceHandle: outHandle(c.port), targetHandle: inHandle(c.port) });
      else st.connect({ source: card.id, target: c.nodeId, sourceHandle: outHandle(c.port), targetHandle: inHandle(c.port) });
    }
  };

  /* ---------- Çizim: kalem, şekil, metin, not, frame ---------- */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const onDown = (e: PointerEvent) => {
      const { tool, toolStyle, addNode, setTool } = useCanvas.getState();
      if (!DRAW_TOOLS.has(tool) || e.button !== 0 || spaceDown.current) return;
      const target = e.target as HTMLElement;
      if (target.closest(".react-flow__nodetoolbar, .react-flow__panel, .add-menu, textarea, input")) return;
      e.stopPropagation();
      e.preventDefault();

      const rect = el.getBoundingClientRect();
      const local = (ev: PointerEvent): [number, number] => [ev.clientX - rect.left, ev.clientY - rect.top];
      const flow = (ev: PointerEvent) => rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      const start = flow(e);
      const [sx, sy] = local(e);

      if (tool === "eraser") {
        const r = toolStyle.eraserSize;
        const erased = new Set<string>();
        let committed = false;
        let last = start;
        const rub = (p: { x: number; y: number }) => {
          const zoom = rf.getViewport().zoom;
          const fr = r / zoom;
          // Hızlı harekette arada boşluk kalmasın: önceki noktadan buraya adım adım.
          const steps = Math.max(1, Math.ceil(Math.hypot(p.x - last.x, p.y - last.y) / (fr / 2)));
          const st = useCanvas.getState();
          const hits: string[] = [];
          for (const n of st.nodes) {
            if (n.type !== "stroke" || erased.has(n.id)) continue;
            for (let i = 1; i <= steps; i++) {
              const q = { x: last.x + ((p.x - last.x) * i) / steps, y: last.y + ((p.y - last.y) * i) / steps };
              if (strokeHit(n as StrokeNode, q, fr)) {
                hits.push(n.id);
                break;
              }
            }
          }
          last = p;
          if (!hits.length) return;
          if (!committed) {
            st.commit(); // tek Ctrl+Z ile hepsi geri gelir
            committed = true;
          }
          hits.forEach((id) => erased.add(id));
          st.setNodes((ns) => ns.filter((n) => !erased.has(n.id)));
        };
        setPreview({ kind: "eraser", x: sx, y: sy, r });
        rub(start);
        const onMove = (ev: PointerEvent) => {
          const [lx, ly] = local(ev);
          setPreview({ kind: "eraser", x: lx, y: ly, r });
          rub(flow(ev));
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          setPreview(null);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        return;
      }

      if (tool === "text" || tool === "note") {
        const isNote = tool === "note";
        // Bu tıklamanın bırakılışı boş tuvale düşer; yeni kartın düzenlemesini kapatmasın.
        createdAt.current = performance.now();
        setTool("select");
        addNode(
          isNote
            ? { id: newId(), type: "note", position: start, width: 220, height: 180, data: { text: "", tone: "graphite", fontSize: 16 } }
            : { id: newId(), type: "text", position: start, width: 260, height: 52, data: { text: "", font: "anton", fontSize: 40, align: "left", color: "#F2F2F2" } },
          { edit: true },
        );
        return;
      }

      const flowPts: [number, number, number][] = [[start.x, start.y, e.pressure || 0.5]];
      const screenPts: [number, number, number][] = [[sx, sy, e.pressure || 0.5]];
      let end = start;
      let endLocal: [number, number] = [sx, sy];
      const shapeName = tool === "frame" ? "frame" : toolStyle.shapeKind;
      if (tool === "pen") setPreview({ kind: "pen", pts: screenPts });
      else setPreview({ kind: "rect", x0: sx, y0: sy, x1: sx, y1: sy, shape: shapeName });

      const onMove = (ev: PointerEvent) => {
        const p = flow(ev);
        const l = local(ev);
        if (tool === "pen") {
          flowPts.push([p.x, p.y, ev.pressure || 0.5]);
          screenPts.push([l[0], l[1], ev.pressure || 0.5]);
          setPreview({ kind: "pen", pts: [...screenPts] });
        } else {
          let [x1, y1] = l;
          if (ev.shiftKey && shapeName !== "line" && shapeName !== "arrow") {
            const s = Math.max(Math.abs(x1 - sx), Math.abs(y1 - sy));
            x1 = sx + Math.sign(x1 - sx || 1) * s;
            y1 = sy + Math.sign(y1 - sy || 1) * s;
          }
          endLocal = [x1, y1];
          end = rf.screenToFlowPosition({ x: x1 + rect.left, y: y1 + rect.top });
          setPreview({ kind: "rect", x0: sx, y0: sy, x1, y1, shape: shapeName });
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setPreview(null);
        const st = useCanvas.getState();
        const zoom = rf.getViewport().zoom;

        if (tool === "pen") {
          if (flowPts.length === 1) flowPts.push([start.x + 0.1, start.y + 0.1, 0.5]);
          const size = st.toolStyle.penSize / zoom;
          const pad = size;
          const xs = flowPts.map((p) => p[0]);
          const ys = flowPts.map((p) => p[1]);
          const minX = Math.min(...xs) - pad;
          const minY = Math.min(...ys) - pad;
          const baseW = Math.max(...xs) - minX + pad;
          const baseH = Math.max(...ys) - minY + pad;
          const node: StrokeNode = {
            id: newId(),
            type: "stroke",
            position: { x: minX, y: minY },
            width: baseW,
            height: baseH,
            data: {
              points: flowPts.map(([x, y, p]) => [x - minX, y - minY, p]),
              baseW,
              baseH,
              color: st.toolStyle.penColor,
              size,
              opacity: st.toolStyle.penOpacity,
              brush: st.toolStyle.penBrush,
            },
          };
          st.addNode(node);
          // Kalemde seçim kutusu göstermeden çizmeye devam edilir.
          st.setNodes((ns) => ns.map((n) => (n.id === node.id ? { ...n, selected: false } : n)));
          return;
        }

        const tiny = Math.abs(endLocal[0] - sx) < 4 && Math.abs(endLocal[1] - sy) < 4;
        const isFrame = tool === "frame";
        const defW = (isFrame ? 480 : 160) / zoom;
        const defH = (isFrame ? 320 : shapeName === "line" || shapeName === "arrow" ? 8 : 100) / zoom;
        const x = tiny ? start.x : Math.min(start.x, end.x);
        const y = tiny ? start.y : Math.min(start.y, end.y);
        const w = tiny ? defW : Math.max(Math.abs(end.x - start.x), 8 / zoom);
        const h = tiny ? defH : Math.max(Math.abs(end.y - start.y), 8 / zoom);

        if (isFrame) {
          const frame: FrameNode = { id: newId(), type: "frame", position: { x, y }, width: w, height: h, data: { label: "Frame" } };
          st.addNode(frame);
        } else {
          const shape: ShapeNode = {
            id: newId(),
            type: "shape",
            position: { x, y },
            width: w,
            height: h,
            data: {
              kind: st.toolStyle.shapeKind,
              fill: st.toolStyle.shapeFill,
              stroke: st.toolStyle.shapeStroke,
              strokeWidth: st.toolStyle.shapeStrokeWidth,
              opacity: 1,
              flipX: end.x < start.x,
              flipY: end.y < start.y,
            },
          };
          st.addNode(shape);
        }
        st.setTool("select");
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    el.addEventListener("pointerdown", onDown, { capture: true });
    return () => el.removeEventListener("pointerdown", onDown, { capture: true });
  }, [rf, spaceDown]);

  /* ---------- Ctrl + tekerlek (ve dokunmatik kıstırma): imlece doğru zoom. Alt + tekerlek: yavaş zoom ---------- */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.altKey && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const speed = e.altKey ? 0.0006 : e.deltaMode === 1 ? 0.05 : 0.0022;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const vp = rf.getViewport();
      const zoom = Math.min(8, Math.max(0.05, vp.zoom * Math.exp(-e.deltaY * speed)));
      const k = zoom / vp.zoom;
      rf.setViewport({ x: px - (px - vp.x) * k, y: py - (py - vp.y) * k, zoom });
    };
    el.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => el.removeEventListener("wheel", onWheel, { capture: true });
  }, [rf]);

  /* ---------- Sürükleme: geçmiş, Alt ile kopyalayarak taşıma, frame içindekiler ---------- */
  const frameDrag = useRef<Map<string, { start: { x: number; y: number }; kids: Map<string, { x: number; y: number }> }>>(new Map());

  const onNodeDragStart = useCallback((e: MouseEvent | TouchEvent, _n: CanvasNode, dragged: CanvasNode[]) => {
    const st = useCanvas.getState();
    st.commit();

    if (e.altKey) {
      // Alt + sürükle: kopyalar yerinde kalır, asıllar taşınır (görünürde kopyalayarak taşıma).
      const copies = dragged.map((n) => ({ ...structuredClone(n), id: newId(), selected: false, dragging: false }) as CanvasNode);
      st.setNodes((ns) => [...copies, ...ns]);
    }

    const draggedIds = new Set(dragged.map((d) => d.id));
    frameDrag.current.clear();
    for (const f of dragged.filter((d) => d.type === "frame")) {
      const fb = boxOf(f);
      const kids = new Map<string, { x: number; y: number }>();
      for (const n of st.nodes) {
        if (draggedIds.has(n.id) || n.id === f.id) continue;
        const b = boxOf(n);
        if (b.x >= fb.x && b.y >= fb.y && b.x + b.w <= fb.x + fb.w && b.y + b.h <= fb.y + fb.h) {
          kids.set(n.id, { ...n.position });
        }
      }
      frameDrag.current.set(f.id, { start: { ...f.position }, kids });
    }
  }, []);

  const onNodeDrag = useCallback((_e: MouseEvent | TouchEvent, _n: CanvasNode, dragged: CanvasNode[]) => {
    if (!frameDrag.current.size) return;
    const moves = new Map<string, { x: number; y: number }>();
    for (const f of dragged) {
      const info = frameDrag.current.get(f.id);
      if (!info) continue;
      const dx = f.position.x - info.start.x;
      const dy = f.position.y - info.start.y;
      info.kids.forEach((p, id) => moves.set(id, { x: p.x + dx, y: p.y + dy }));
    }
    if (moves.size) {
      useCanvas.getState().setNodes((ns) => ns.map((n) => (moves.has(n.id) ? { ...n, position: moves.get(n.id)! } : n)));
    }
  }, []);

  const handleChanges = useCallback(
    (changes: NodeChangeset<CanvasNode>) => {
      // Düzenleme sırasında Delete tuşu metni siler, kartı değil.
      if (useCanvas.getState().editingId && changes.getByType("remove").length) return;
      onNodesChange(changes);
    },
    [onNodesChange],
  );

  const isHand = tool === "hand";
  const isDraw = DRAW_TOOLS.has(tool);

  return (
    <div
      ref={wrapRef}
      className={`canvas-wrap tool-${tool} ${panning ? "is-panning" : ""}`}
      onPointerDown={(e) => e.button === 1 && setPanning(true)}
      onDoubleClick={(e) => {
        if (tool === "select" && (e.target as HTMLElement).classList.contains("react-flow__pane")) openPalette(e.clientX, e.clientY);
      }}
      onPointerUp={() => setPanning(false)}
    >
      <ReactFlow<CanvasNode>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={handleChanges}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onPaneClick={() => performance.now() - createdAt.current > 400 && useCanvas.getState().setEditing(null)}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          openPalette(e.clientX, e.clientY);
        }}
        onNodeContextMenu={(e, n) => {
          e.preventDefault();
          if (!n.selected) useCanvas.getState().setNodes((ns) => ns.map((x) => ({ ...x, selected: x.id === n.id }) as CanvasNode));
          setNodeMenu({ x: e.clientX, y: e.clientY, id: n.id });
        }}
        edgeTypes={edgeTypes}
        onEdgesChange={onEdgesChange}
        onConnect={(c) => useCanvas.getState().connect(c)}
        isValidConnection={(c) => {
          const from = portOf(c.sourceHandle);
          return !!from && from === portOf(c.targetHandle) && c.source !== c.target;
        }}
        onConnectEnd={(e, cs) => {
          // Kablo boş bir yere bırakıldı: sadece uyumlu kartları gösteren menü.
          if (cs.isValid || !cs.fromHandle || !cs.fromNode || cs.toNode) return;
          const port = portOf(cs.fromHandle.id);
          if (!port) return;
          const pt = "changedTouches" in e ? e.changedTouches[0] : e;
          const dir = cs.fromHandle.type === "source" ? "out" : "in";
          setMenu({
            x: pt.clientX,
            y: pt.clientY,
            flow: rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY }),
            connect: { nodeId: cs.fromNode.id, port, dir },
          });
        }}
        defaultEdgeOptions={{ type: "chrome" }}
        connectionRadius={28}
        minZoom={0.05}
        maxZoom={8}
        defaultViewport={{ x: 0, y: 0, zoom: 1 }}
        // Gezinme: tekerlek kaydırır, Ctrl + tekerlek yakınlaştırır, Space/orta tuş ile tutup kaydırır.
        panOnScroll
        zoomOnScroll={false}
        zoomActivationKeyCode={null}
        zoomOnPinch
        zoomOnDoubleClick={false}
        panActivationKeyCode="Space"
        panOnDrag={isHand ? [0, 1] : [1]}
        selectionOnDrag={tool === "select"}
        selectionMode={SelectionMode.Partial}
        multiSelectionKeyCode="Shift"
        deleteKeyCode={["Delete", "Backspace"]}
        nodesDraggable={tool === "select"}
        elementsSelectable={!isHand && !isDraw}
        nodeDragThreshold={2}
        elevateNodesOnSelect={false}
        attributionPosition="bottom-right"
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1.4} color="var(--dot)" />
      </ReactFlow>

      <DrawPreview preview={preview} />
      {nodes.length === 0 && <EmptyState />}
      {nodeMenu && <NodeMenu {...nodeMenu} onClose={() => setNodeMenu(null)} />}
      {menu && (
        <AddMenu
          x={menu.x}
          y={menu.y}
          only={menu.connect ? (menu.connect.dir === "out" ? targetsFor(menu.connect.port) : sourcesFor(menu.connect.port)) : undefined}
          title={menu.connect ? (menu.connect.dir === "out" ? "Bu çıktıyı kullanan kartlar" : "Bu girdiyi üreten kartlar") : undefined}
          onPick={onMenuPick}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function DrawPreview({ preview }: { preview: Preview }) {
  const { penColor, penSize, penOpacity, penBrush, shapeStroke, shapeStrokeWidth } = useCanvas((s) => s.toolStyle);
  if (!preview) return null;
  if (preview.kind === "pen") {
    return (
      <svg className="draw-preview" opacity={penOpacity}>
        <StrokeShape points={preview.pts} size={penSize} brush={penBrush} paint={paintSolid(penColor)} />
      </svg>
    );
  }
  if (preview.kind === "eraser") {
    return (
      <svg className="draw-preview">
        <circle cx={preview.x} cy={preview.y} r={preview.r} fill="rgba(242,242,242,0.08)" stroke="#A3A3A3" strokeWidth={1.2} />
      </svg>
    );
  }
  const { x0, y0, x1, y1, shape } = preview;
  const x = Math.min(x0, x1);
  const y = Math.min(y0, y1);
  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  const common = { fill: "none", stroke: paintSolid(shapeStroke), strokeWidth: shapeStrokeWidth };
  return (
    <svg className="draw-preview">
      {shape === "frame" && <rect x={x} y={y} width={w} height={h} rx={14} fill="none" stroke="#cfcfd4" strokeDasharray="6 5" />}
      {shape === "rect" && <rect x={x} y={y} width={w} height={h} rx={8} {...common} />}
      {shape === "ellipse" && <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />}
      {shape === "star" && <rect x={x} y={y} width={w} height={h} {...common} strokeDasharray="4 4" />}
      {(shape === "line" || shape === "arrow") && <line x1={x0} y1={y0} x2={x1} y2={y1} {...common} strokeLinecap="round" />}
    </svg>
  );
}

function EmptyState() {
  return (
    <div className="empty-state">
      <BrandLogo size={148} className="empty-logo" />
      <div className="title-font empty-title">BOŞ BİR TUVAL</div>
      <div className="serif-font empty-sub">bir şey çiz, bir kart ekle ya da bir görsel bırak.</div>
      <div className="empty-keys">
        <span>P kalem</span>
        <span>E silgi</span>
        <span>S şekil</span>
        <span>T metin</span>
        <span>N not</span>
        <span>F frame</span>
        <span>Çift tık / sağ tık: kart ekle</span>
        <span>Dosya sürükle ya da Ctrl V</span>
        <span>Ctrl + tekerlek yakınlaştır</span>
        <span>Space + sürükle kaydır</span>
      </div>
    </div>
  );
}
