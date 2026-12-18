import { NodeResizer, type NodeProps } from "@xyflow/react";
import { getStroke } from "perfect-freehand";
import { useEffect, useRef } from "react";
import { useCanvas } from "../store/canvasStore";
import {
  FONT_FAMILY,
  type Dash,
  type FrameNode,
  type NoteNode,
  type ShapeNode,
  type StrokeNode,
  type TextNode,
} from "../store/types";
import { cardNodeTypes } from "../cards/Cards";
import { isNone, paintCss, parseGradient, svgPaint } from "./paint";
import { PropertyBar } from "./PropertyBar";
import { Transformable } from "./Transformable";
import { resizerProps } from "./resizer";
import "./nodes.css";


const dashArray = (dash: Dash | undefined, w: number) =>
  dash === "dashed" ? `${w * 3} ${w * 2.2}` : dash === "dotted" ? `0 ${w * 2.2}` : undefined;

/* ---------- Şekil ---------- */

export function ShapeNodeView(props: NodeProps<ShapeNode>) {
  const { id, data, selected, width = 160, height = 100 } = props;
  const sw = data.strokeWidth;
  const pad = sw / 2 + (data.kind === "arrow" ? sw * 2 : 0);
  const w = Math.max(width, 1);
  const h = Math.max(height, 1);
  const lineLike = data.kind === "line" || data.kind === "arrow";
  const fill = svgPaint(`f-${id}`, lineLike ? "transparent" : data.fill, w, h);
  const stroke = svgPaint(`s-${id}`, data.stroke, w, h);

  let body: React.ReactNode = null;
  if (data.kind === "rect") {
    const rx = data.radius ?? Math.min(12, w / 6, h / 6);
    body = <rect x={sw / 2} y={sw / 2} width={Math.max(w - sw, 0)} height={Math.max(h - sw, 0)} rx={Math.min(rx, w / 2, h / 2)} />;
  } else if (data.kind === "ellipse") {
    body = <ellipse cx={w / 2} cy={h / 2} rx={Math.max(w / 2 - sw / 2, 0)} ry={Math.max(h / 2 - sw / 2, 0)} />;
  } else if (data.kind === "star") {
    body = <polygon points={starPoints(w, h, sw / 2)} strokeLinejoin="round" />;
  } else {
    const [x1, x2] = data.flipX ? [w - pad, pad] : [pad, w - pad];
    const [y1, y2] = data.flipY ? [h - pad, pad] : [pad, h - pad];
    body = (
      <>
        <line x1={x1} y1={y1} x2={x2} y2={y2} strokeLinecap="round" />
        {data.kind === "arrow" && <ArrowHead x1={x1} y1={y1} x2={x2} y2={y2} size={10 + sw * 2} />}
        {data.kind === "arrow" && data.arrowBoth && <ArrowHead x1={x2} y1={y2} x2={x1} y2={y1} size={10 + sw * 2} />}
      </>
    );
  }

  return (
    <>
      <PropertyBar node={props as unknown as ShapeNode} />
      <NodeResizer {...resizerProps} isVisible={selected} minWidth={8} minHeight={8} />
      <Transformable id={id} data={data} selected={selected}>
        <svg className="shape-svg" width={w} height={h} style={{ opacity: data.opacity }}>
          <defs>
            {fill.defs}
            {stroke.defs}
          </defs>
          <g
            fill={fill.ref}
            stroke={isNone(data.stroke) ? "none" : stroke.ref}
            strokeWidth={sw}
            strokeDasharray={dashArray(data.dash, sw)}
            strokeLinecap={data.dash === "dotted" ? "round" : undefined}
          >
            {body}
          </g>
        </svg>
      </Transformable>
    </>
  );
}

function ArrowHead({ x1, y1, x2, y2, size }: { x1: number; y1: number; x2: number; y2: number; size: number }) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const p = (da: number) => `${x2 - size * Math.cos(a + da)},${y2 - size * Math.sin(a + da)}`;
  return (
    <polyline
      points={`${p(0.45)} ${x2},${y2} ${p(-0.45)}`}
      fill="none"
      strokeDasharray="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function starPoints(w: number, h: number, pad: number) {
  const cx = w / 2;
  const cy = h / 2;
  const rx = w / 2 - pad;
  const ry = h / 2 - pad;
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 1 : 0.42;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${cx + Math.cos(a) * rx * r},${cy + Math.sin(a) * ry * r}`);
  }
  return pts.join(" ");
}

/* ---------- Kalem çizgisi ---------- */

export function strokePath(points: [number, number, number][], size: number) {
  const outline = getStroke(points, { size, thinning: 0.55, smoothing: 0.6, streamline: 0.45, simulatePressure: true });
  if (!outline.length) return "";
  const d = outline.reduce(
    (acc, [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ["M", ...outline[0], "Q"] as (string | number)[],
  );
  d.push("Z");
  return d.join(" ");
}

export function StrokeNodeView(props: NodeProps<StrokeNode>) {
  const { id, data, selected, width = data.baseW, height = data.baseH } = props;
  const paint = svgPaint(`p-${id}`, data.color, data.baseW, data.baseH);
  return (
    <>
      <PropertyBar node={props as unknown as StrokeNode} />
      <NodeResizer {...resizerProps} isVisible={selected} minWidth={6} minHeight={6} />
      <Transformable id={id} data={data} selected={selected}>
        <svg
          className="shape-svg"
          width={width}
          height={height}
          viewBox={`0 0 ${data.baseW} ${data.baseH}`}
          preserveAspectRatio="none"
          style={{ opacity: data.opacity }}
        >
          <defs>{paint.defs}</defs>
          <path d={strokePath(data.points, data.size)} fill={paint.ref} />
        </svg>
      </Transformable>
    </>
  );
}

/* ---------- Metin ---------- */

export function useEditable(id: string) {
  const editing = useCanvas((s) => s.editingId === id);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (editing && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [editing]);
  return { editing, ref };
}

/** Yazarken her tuş geçmişe yazılmaz; düzenleme başında bir kez yazılır. */
export function editHandlers(id: string, field = "text") {
  const s = useCanvas.getState();
  return {
    onFocus: () => s.commit(),
    onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
      useCanvas.getState().updateData(id, { [field]: e.target.value }, { commit: false }),
    onBlur: () => {
      const st = useCanvas.getState();
      st.setEditing(null);
      // Boş bırakılan metin kutusu tuvalde kalmaz (not kartları kalır).
      const n = st.nodes.find((x) => x.id === id);
      if (n?.type === "text" && !n.data.text.trim()) {
        st.setNodes((ns) => ns.filter((x) => x.id !== id));
      }
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") (e.target as HTMLTextAreaElement).blur();
    },
    onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  };
}

export function TextNodeView(props: NodeProps<TextNode>) {
  const { id, data, selected } = props;
  const { editing, ref } = useEditable(id);
  const gradient = !!parseGradient(data.color);
  const style: React.CSSProperties = {
    fontFamily: FONT_FAMILY[data.font],
    fontStyle: data.font === "serif" ? "italic" : "normal",
    fontSize: data.fontSize,
    textAlign: data.align,
    color: gradient ? "transparent" : data.color,
    ...(gradient
      ? { backgroundImage: paintCss(data.color), WebkitBackgroundClip: "text", backgroundClip: "text", caretColor: "#fff" }
      : {}),
  };
  return (
    <>
      <PropertyBar node={props as unknown as TextNode} />
      <NodeResizer {...resizerProps} isVisible={selected && !editing} minWidth={40} minHeight={20} />
      <Transformable id={id} data={data} selected={selected && !editing}>
        <div className="text-node" onDoubleClick={() => useCanvas.getState().setEditing(id)}>
          {editing ? (
            <textarea ref={ref} className="nodrag nowheel text-edit" style={style} value={data.text} {...editHandlers(id)} />
          ) : (
            <div className="text-view" style={style}>
              {data.text || <span className="placeholder">Metin</span>}
            </div>
          )}
        </div>
      </Transformable>
    </>
  );
}

/* ---------- Not ---------- */

export function NoteNodeView(props: NodeProps<NoteNode>) {
  const { id, data, selected } = props;
  const { editing, ref } = useEditable(id);
  const style: React.CSSProperties = { fontSize: data.fontSize };
  return (
    <>
      <PropertyBar node={props as unknown as NoteNode} />
      <NodeResizer {...resizerProps} isVisible={selected && !editing} minWidth={120} minHeight={90} />
      <Transformable id={id} data={data} selected={selected && !editing}>
        <div className={`note-node tone-${data.tone}`} onDoubleClick={() => useCanvas.getState().setEditing(id)}>
          {editing ? (
            <textarea ref={ref} className="nodrag nowheel note-edit" style={style} value={data.text} {...editHandlers(id)} />
          ) : (
            <div className="note-view" style={style}>
              {data.text || <span className="placeholder">Not yaz…</span>}
            </div>
          )}
        </div>
      </Transformable>
    </>
  );
}

/* ---------- Frame ---------- */

export function FrameNodeView(props: NodeProps<FrameNode>) {
  const { id, data, selected } = props;
  const editing = useCanvas((s) => s.editingId === id);
  return (
    <>
      <PropertyBar node={props as unknown as FrameNode} />
      <NodeResizer {...resizerProps} isVisible={selected} minWidth={120} minHeight={80} />
      <div className={`frame-node ${selected ? "is-selected" : ""}`}>
        <div className="frame-label title-font" onDoubleClick={() => useCanvas.getState().setEditing(id)}>
          {editing ? (
            <input
              autoFocus
              className="nodrag frame-input title-font"
              defaultValue={data.label}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
              }}
              onBlur={(e) => {
                const v = e.target.value.trim() || "Frame";
                if (v !== data.label) useCanvas.getState().updateData(id, { label: v });
                useCanvas.getState().setEditing(null);
              }}
            />
          ) : (
            data.label
          )}
        </div>
      </div>
    </>
  );
}

export const nodeTypes = {
  shape: ShapeNodeView,
  stroke: StrokeNodeView,
  text: TextNodeView,
  note: NoteNodeView,
  frame: FrameNodeView,
  ...cardNodeTypes,
};
