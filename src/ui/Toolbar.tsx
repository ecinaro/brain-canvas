import { useReactFlow, useViewport } from "@xyflow/react";
import { ChevronDown, Eraser, Frame, Hand, MousePointer2, PenLine, PenTool, Plus, Redo2, StickyNote, Type, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Opacity, PaintButton, Widths } from "../canvas/PropertyBar";
import { SHAPE_ICONS } from "../canvas/shapeIcons";
import { paintSolid } from "../canvas/paint";
import { BRUSHES, BrushSample } from "../canvas/brushes";
import { FIT_OPTIONS } from "../canvas/fit";
import { addTldrawCard } from "../canvas/TldrawNode";
import { useCanvas } from "../store/canvasStore";
import type { PenPreset, ShapeKind, Tool } from "../store/types";
import "./ui.css";

/** Alt araç çubuğu. Kalem ve şekil seçiliyken üstünde küçük ayar şeridi açılır. */
export function Toolbar() {
  const tool = useCanvas((s) => s.tool);
  const setTool = useCanvas((s) => s.setTool);
  const shapeKind = useCanvas((s) => s.toolStyle.shapeKind);
  const canUndo = useCanvas((s) => s.past.length > 0);
  const canRedo = useCanvas((s) => s.future.length > 0);

  const T = (t: Tool, icon: ReactNode, label: string, key: string) => (
    <button className={`chrome-btn has-tip ${tool === t ? "is-active" : ""}`} onClick={() => setTool(t)}>
      {icon}
      <span className="tip">
        {label}
        <kbd>{key}</kbd>
      </span>
    </button>
  );

  return (
    <div className="toolbar-dock">
      {(tool === "pen" || tool === "shape" || tool === "eraser") && <ToolOptions />}
      <div className="toolbar chrome-panel">
        {T("select", <MousePointer2 size={18} />, "Seçim", "V")}
        {T("hand", <Hand size={18} />, "El · ekranı tut", "H / Space")}
        <div className="divider" />
        {T("pen", <PenLine size={18} />, "Kalem", "P")}
        {T("eraser", <Eraser size={18} />, "Silgi · çizgilerin üstünden geç", "E")}
        {T("shape", SHAPE_ICONS[shapeKind].icon, `Şekil · ${SHAPE_ICONS[shapeKind].label}`, "S")}
        {T("text", <Type size={18} />, "Metin", "T")}
        {T("note", <StickyNote size={18} />, "Not", "N")}
        {T("frame", <Frame size={18} />, "Frame", "F")}
        <TldrawButton />
        <div className="divider" />
        <button className="chrome-btn has-tip" disabled={!canUndo} onClick={() => useCanvas.getState().undo()}>
          <Undo2 size={18} />
          <span className="tip">
            Geri al<kbd>Ctrl Z</kbd>
          </span>
        </button>
        <button className="chrome-btn has-tip" disabled={!canRedo} onClick={() => useCanvas.getState().redo()}>
          <Redo2 size={18} />
          <span className="tip">
            Yinele<kbd>Ctrl Y</kbd>
          </span>
        </button>
        <div className="divider" />
        <ZoomMenu />
      </div>
    </div>
  );
}

/** Puts a tldraw board card in the middle of the screen. */
function TldrawButton() {
  const rf = useReactFlow();
  return (
    <button
      className="chrome-btn has-tip"
      onClick={() => {
        useCanvas.getState().setTool("select");
        addTldrawCard(rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 }));
      }}
    >
      <PenTool size={18} />
      <span className="tip">tldraw tahtası · kart olarak ekle</span>
    </button>
  );
}

function ToolOptions() {
  const tool = useCanvas((s) => s.tool);
  const st = useCanvas((s) => s.toolStyle);
  const set = useCanvas((s) => s.setToolStyle);
  return (
    <div className="tool-options chrome-panel">
      {tool === "eraser" ? (
        <div className="prop-group">
          {[8, 14, 28, 48].map((s) => (
            <button
              key={s}
              className={`chrome-btn prop-btn ${st.eraserSize === s ? "is-active" : ""}`}
              title={`Silgi boyutu ${s}`}
              onClick={() => set({ eraserSize: s })}
            >
              <span className="eraser-dot" style={{ width: Math.min(s, 18), height: Math.min(s, 18) }} />
            </button>
          ))}
        </div>
      ) : tool === "pen" ? (
        <>
          <PenSlots />
          <div className="divider" />
          <BrushMenu />
          <div className="divider" />
          <PaintButton label="Renk" value={st.penColor} onChange={(c) => set({ penColor: c })} history={false} up />
          <div className="divider" />
          <div className="prop-group">
            {[3, 6, 12, 24].map((s) => (
              <button
                key={s}
                className={`chrome-btn prop-btn ${st.penSize === s ? "is-active" : ""}`}
                title={`Kalınlık ${s}`}
                onClick={() => set({ penSize: s })}
              >
                <span className="width-dot" style={{ width: Math.min(s, 16), height: Math.min(s, 16), borderRadius: "50%" }} />
              </button>
            ))}
          </div>
          <div className="divider" />
          <Opacity value={st.penOpacity} onChange={(o) => set({ penOpacity: o })} history={false} />
        </>
      ) : (
        <>
          <div className="prop-group">
            {(Object.keys(SHAPE_ICONS) as ShapeKind[]).map((k) => (
              <button
                key={k}
                className={`chrome-btn prop-btn ${st.shapeKind === k ? "is-active" : ""}`}
                title={SHAPE_ICONS[k].label}
                onClick={() => set({ shapeKind: k })}
              >
                {SHAPE_ICONS[k].icon}
              </button>
            ))}
          </div>
          <div className="divider" />
          <PaintButton label="Kenar" value={st.shapeStroke} onChange={(c) => set({ shapeStroke: c })} history={false} up />
          <PaintButton label="Dolgu" value={st.shapeFill} onChange={(c) => set({ shapeFill: c })} history={false} allowNone up />
          <div className="divider" />
          <Widths value={st.shapeStrokeWidth} onChange={(w) => set({ shapeStrokeWidth: w })} />
        </>
      )}
    </div>
  );
}

const MAX_PENS = 8;

/** Kalem stili seçici: düğmede etkin stilin örneği, tıklayınca tüm stiller. */
function BrushMenu() {
  const brush = useCanvas((s) => s.toolStyle.penBrush);
  const set = useCanvas((s) => s.setToolStyle);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  const cur = BRUSHES.find((b) => b.id === brush) ?? BRUSHES[0];
  return (
    <div className="zoom-menu" ref={ref}>
      <button className="chrome-btn prop-btn brush-btn" title={`Kalem stili · ${cur.label}`} onClick={() => setOpen(!open)}>
        <BrushSample brush={brush} />
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="menu chrome-panel brush-menu">
          {BRUSHES.map((b) => (
            <button
              key={b.id}
              className={`menu-item brush-item ${b.id === brush ? "is-active" : ""}`}
              onClick={() => {
                set({ penBrush: b.id, ...(b.id === "highlighter" && brush !== "highlighter" ? { penOpacity: 0.4 } : {}) });
                setOpen(false);
              }}
            >
              <BrushSample brush={b.id} />
              <span>{b.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Kalem yuvaları: her biri kendi stilini, rengini, kalınlığını ve saydamlığını hatırlar. Sağ tık siler. */
function PenSlots() {
  const st = useCanvas((s) => s.toolStyle);
  const set = useCanvas((s) => s.setToolStyle);
  const apply = (p: PenPreset) => ({ penColor: p.color, penSize: p.size, penOpacity: p.opacity, penBrush: p.brush ?? "ink" });
  const pick = (i: number) => set({ penIndex: i, ...apply(st.pens[i]), pens: st.pens });
  const add = () => {
    const pens = [...st.pens, { color: st.penColor, size: st.penSize, opacity: st.penOpacity, brush: st.penBrush }];
    set({ pens, penIndex: pens.length - 1 });
  };
  const remove = (i: number) => {
    if (st.pens.length <= 1) return;
    const pens = st.pens.filter((_, j) => j !== i);
    const idx = Math.min(i <= st.penIndex ? Math.max(0, st.penIndex - 1) : st.penIndex, pens.length - 1);
    set({ pens, penIndex: idx, ...apply(pens[idx]) });
  };
  return (
    <div className="prop-group pen-slots">
      {st.pens.map((p, i) => (
        <button
          key={i}
          className={`chrome-btn prop-btn pen-slot ${st.penIndex === i ? "is-active" : ""}`}
          title={`Kalem ${i + 1} · ${BRUSHES.find((b) => b.id === (p.brush ?? "ink"))?.label}${st.pens.length > 1 ? " · sağ tık: sil" : ""}`}
          onClick={() => pick(i)}
          onContextMenu={(e) => {
            e.preventDefault();
            remove(i);
          }}
        >
          <span style={{ opacity: Math.max(0.45, p.opacity), display: "flex" }}>
            <BrushSample brush={p.brush ?? "ink"} color={paintSolid(p.color)} />
          </span>
        </button>
      ))}
      {st.pens.length < MAX_PENS && (
        <button className="chrome-btn prop-btn" title="Kalem ekle (şu anki ayarların kopyası)" onClick={add}>
          <Plus size={13} />
        </button>
      )}
    </div>
  );
}

function ZoomMenu() {
  const { zoom } = useViewport();
  const rf = useReactFlow();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);

  const item = (label: string, key: string, fn: () => void) => (
    <button
      className="menu-item"
      onClick={() => {
        fn();
        setOpen(false);
      }}
    >
      <span>{label}</span>
      <kbd>{key}</kbd>
    </button>
  );

  return (
    <div className="zoom-menu" ref={ref}>
      <button className="chrome-btn zoom-btn" onClick={() => setOpen(!open)}>
        {Math.round(zoom * 100)}%
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="menu chrome-panel">
          {item("Yakınlaştır", "Ctrl +", () => rf.zoomIn({ duration: 160 }))}
          {item("Uzaklaştır", "Ctrl −", () => rf.zoomOut({ duration: 160 }))}
          {item("%100", "Ctrl 0", () => rf.zoomTo(1, { duration: 160 }))}
          {item("Hepsini sığdır", "Shift 1", () => rf.fitView(FIT_OPTIONS))}
          <div className="menu-note">Ctrl + tekerlek · Alt + tekerlek yavaş zoom</div>
        </div>
      )}
    </div>
  );
}
