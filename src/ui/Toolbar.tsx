import { useReactFlow, useViewport } from "@xyflow/react";
import { ChevronDown, Frame, Hand, MousePointer2, PenLine, Redo2, StickyNote, Type, Undo2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Opacity, PaintButton, Widths } from "../canvas/PropertyBar";
import { SHAPE_ICONS } from "../canvas/shapeIcons";
import { FIT_OPTIONS } from "../canvas/fit";
import { useCanvas } from "../store/canvasStore";
import type { ShapeKind, Tool } from "../store/types";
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
      {(tool === "pen" || tool === "shape") && <ToolOptions />}
      <div className="toolbar chrome-panel">
        {T("select", <MousePointer2 size={18} />, "Seçim", "V")}
        {T("hand", <Hand size={18} />, "El · ekranı tut", "H / Space")}
        <div className="divider" />
        {T("pen", <PenLine size={18} />, "Kalem", "P")}
        {T("shape", SHAPE_ICONS[shapeKind].icon, `Şekil · ${SHAPE_ICONS[shapeKind].label}`, "S")}
        {T("text", <Type size={18} />, "Metin", "T")}
        {T("note", <StickyNote size={18} />, "Not", "N")}
        {T("frame", <Frame size={18} />, "Frame", "F")}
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

function ToolOptions() {
  const tool = useCanvas((s) => s.tool);
  const st = useCanvas((s) => s.toolStyle);
  const set = useCanvas((s) => s.setToolStyle);
  return (
    <div className="tool-options chrome-panel">
      {tool === "pen" ? (
        <>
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
