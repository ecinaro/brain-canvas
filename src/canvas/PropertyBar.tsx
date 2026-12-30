import { NodeToolbar, Position, useViewport } from "@xyflow/react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpToLine,
  Copy,
  Download,
  FlipHorizontal2,
  Info,
  FlipVertical2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useCanvas } from "../store/canvasStore";
import type { Align, CanvasNode, Dash, FontKey, NoteTone, ShapeKind, Transform } from "../store/types";
import type { CardData } from "../cards/cardTypes";
import { KunyePanel } from "../cards/GenCard";
import { exportMedia } from "../lib/export";
import { ColorPicker } from "./ColorPicker";
import { paintCss, isNone } from "./paint";
import { SHAPE_ICONS } from "./shapeIcons";
import { BRUSHES, BrushSample } from "./brushes";
import "./propertyBar.css";

const DRAWABLE = new Set(["shape", "stroke", "text", "note"]);

/** Seçili nesnenin hemen üstünde beliren küçük özellik çubuğu. Ayrı panel yok. */
export function PropertyBar({ node }: { node: CanvasNode }) {
  const multi = useCanvas((s) => s.nodes.filter((n) => n.selected).length > 1);
  const vp = useViewport();
  if (multi) return null;

  // Nesne ekranın üstüne yakınsa çubuk altta açılır (üstte taşmasın).
  const absY = (node as unknown as { positionAbsoluteY?: number }).positionAbsoluteY ?? node.position.y;
  const below = absY * vp.zoom + vp.y < 150;
  const offset = DRAWABLE.has(node.type ?? "") && !below ? 52 : 14;

  return (
    <NodeToolbar isVisible={!!node.selected} position={below ? Position.Bottom : Position.Top} offset={offset}>
      <div className="prop-bar chrome-panel" onPointerDown={(e) => e.stopPropagation()}>
        <Controls node={node} />
        {DRAWABLE.has(node.type ?? "") && (
          <>
            <div className="divider" />
            <TransformControls id={node.id} data={node.data as Transform} />
          </>
        )}
        <div className="divider" />
        <Common id={node.id} />
      </div>
    </NodeToolbar>
  );
}

function Controls({ node }: { node: CanvasNode }) {
  const update = useCanvas((s) => s.updateData);
  const set = (patch: Record<string, unknown>) => update(node.id, patch);
  const live = (patch: Record<string, unknown>) => update(node.id, patch, { commit: false });

  switch (node.type) {
    case "shape": {
      const d = node.data;
      const lineLike = d.kind === "line" || d.kind === "arrow";
      return (
        <>
          <Group>
            {(Object.keys(SHAPE_ICONS) as ShapeKind[]).map((k) => (
              <IconBtn key={k} active={d.kind === k} onClick={() => set({ kind: k })} label={SHAPE_ICONS[k].label}>
                {SHAPE_ICONS[k].icon}
              </IconBtn>
            ))}
          </Group>
          <div className="divider" />
          <PaintButton label="Kenar" value={d.stroke} onChange={(c) => live({ stroke: c })} allowNone={!lineLike} />
          {!lineLike && <PaintButton label="Dolgu" value={d.fill} onChange={(c) => live({ fill: c })} allowNone />}
          <div className="divider" />
          <Widths value={d.strokeWidth} onChange={(w) => set({ strokeWidth: w })} />
          <DashPick value={d.dash ?? "solid"} onChange={(v) => set({ dash: v })} />
          {d.kind === "rect" && (
            <Slider label="Köşe" min={0} max={80} value={d.radius ?? 12} onChange={(v) => live({ radius: v })} />
          )}
          {d.kind === "arrow" && (
            <IconBtn label="İki uçlu ok" active={!!d.arrowBoth} onClick={() => set({ arrowBoth: !d.arrowBoth })}>
              <ArrowLeftRight size={15} />
            </IconBtn>
          )}
          <Opacity value={d.opacity} onChange={(o) => live({ opacity: o })} />
        </>
      );
    }
    case "stroke": {
      const d = node.data;
      return (
        <>
          <Group>
            {BRUSHES.map((b) => (
              <IconBtn key={b.id} active={(d.brush ?? "ink") === b.id} onClick={() => set({ brush: b.id })} label={b.label}>
                <BrushSample brush={b.id} />
              </IconBtn>
            ))}
          </Group>
          <div className="divider" />
          <PaintButton label="Renk" value={d.color} onChange={(c) => live({ color: c })} />
          <div className="divider" />
          <Opacity value={d.opacity} onChange={(o) => live({ opacity: o })} />
        </>
      );
    }
    case "text": {
      const d = node.data;
      return (
        <>
          <Fonts value={d.font} onChange={(f) => set({ font: f })} />
          <div className="divider" />
          <Sizes value={d.fontSize} options={[16, 24, 40, 72]} onChange={(s) => set({ fontSize: s })} />
          <div className="divider" />
          <Aligns value={d.align} onChange={(a) => set({ align: a })} />
          <div className="divider" />
          <PaintButton label="Renk" value={d.color} onChange={(c) => live({ color: c })} />
        </>
      );
    }
    case "note": {
      const d = node.data;
      const tones: { k: NoteTone; c: string; label: string }[] = [
        { k: "graphite", c: "#2a2a2d", label: "Grafit" },
        { k: "smoke", c: "#5b5b60", label: "Duman" },
        { k: "silver", c: "#b9b9bd", label: "Gümüş" },
        { k: "pearl", c: "#ececee", label: "İnci" },
      ];
      return (
        <>
          <Group>
            {tones.map((t) => (
              <button
                key={t.k}
                className={`swatch ${d.tone === t.k ? "is-on" : ""}`}
                style={{ background: t.c }}
                title={t.label}
                onClick={() => set({ tone: t.k })}
              />
            ))}
          </Group>
          <div className="divider" />
          <Sizes value={d.fontSize} options={[13, 16, 22, 32]} onChange={(s) => set({ fontSize: s })} />
        </>
      );
    }
    case "frame":
      return <Label>Frame · içindekiler birlikte taşınır</Label>;
    default: {
      const media = (node.data as CardData).media;
      if (!media) return null;
      return <MediaControls media={media} />;
    }
  }
}

/** Medya kartları: dışa aktar ve (üretildiyse) künye. */
function MediaControls({ media }: { media: NonNullable<CardData["media"]> }) {
  const [info, setInfo] = useState<DOMRect | null>(null);
  return (
    <Group>
      <IconBtn label="Dışa aktar" onClick={() => void exportMedia(media.path, media.name, media.mime)}>
        <Download size={15} />
      </IconBtn>
      {media.kunye && (
        <span onClick={(e) => setInfo(info ? null : e.currentTarget.getBoundingClientRect())}>
          <IconBtn label="Künye" onClick={() => undefined}>
            <Info size={15} />
          </IconBtn>
        </span>
      )}
      {info && media.kunye && <KunyePanel k={media.kunye} anchor={info} onClose={() => setInfo(null)} />}
    </Group>
  );
}

/** Döndürme açısı (yazılabilir), sıfırla, yatay/dikey çevir. */
function TransformControls({ id, data }: { id: string; data: Transform }) {
  const update = useCanvas((s) => s.updateData);
  const r = Math.round(data.rotation ?? 0);
  return (
    <Group>
      <label className="deg-input" title="Açı">
        <input
          type="number"
          value={r}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = ((Number(e.target.value) % 360) + 360) % 360;
            update(id, { rotation: v });
          }}
        />
        °
      </label>
      <IconBtn label="Açıyı sıfırla" onClick={() => update(id, { rotation: 0 })}>
        <RotateCcw size={15} />
      </IconBtn>
      <IconBtn label="Yatay çevir" active={!!data.flipH} onClick={() => update(id, { flipH: !data.flipH })}>
        <FlipHorizontal2 size={15} />
      </IconBtn>
      <IconBtn label="Dikey çevir" active={!!data.flipV} onClick={() => update(id, { flipV: !data.flipV })}>
        <FlipVertical2 size={15} />
      </IconBtn>
    </Group>
  );
}

function Common({ id }: { id: string }) {
  const { duplicate, removeNodes, bringTo } = useCanvas.getState();
  return (
    <Group>
      <IconBtn label="Öne getir" onClick={() => bringTo(id, "front")}>
        <ArrowUpToLine size={15} />
      </IconBtn>
      <IconBtn label="Arkaya gönder" onClick={() => bringTo(id, "back")}>
        <ArrowDownToLine size={15} />
      </IconBtn>
      <IconBtn label="Çoğalt (Ctrl+D)" onClick={() => duplicate([id])}>
        <Copy size={15} />
      </IconBtn>
      <IconBtn label="Sil (Delete)" onClick={() => removeNodes([id])}>
        <Trash2 size={15} />
      </IconBtn>
    </Group>
  );
}

/* ---------- Küçük yapı taşları ---------- */

const Group = ({ children }: { children: ReactNode }) => <div className="prop-group">{children}</div>;
const Label = ({ children }: { children: ReactNode }) => <span className="prop-label">{children}</span>;

export function IconBtn({
  children,
  label,
  active,
  onClick,
}: {
  children: ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`chrome-btn prop-btn ${active ? "is-active" : ""}`} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** Mevcut boyayı gösteren yuvarlak; tıklanınca renk paneli açılır. */
export function PaintButton({
  label,
  value,
  onChange,
  allowNone,
  history = true,
  up,
}: {
  label: string;
  value: string;
  onChange: (p: string) => void;
  allowNone?: boolean;
  history?: boolean;
  /** Panel yukarı açılsın (alt araç çubuğunda) */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [open]);

  return (
    <div className="paint-btn-wrap" ref={ref}>
      <button className={`chrome-btn prop-btn paint-btn ${open ? "is-open" : ""}`} title={label} onClick={() => setOpen(!open)}>
        <span className={`paint-dot ${isNone(value) ? "swatch-none" : ""}`} style={{ background: paintCss(value) }} />
        <span className="prop-label">{label}</span>
      </button>
      {open && (
        <div className={`paint-pop ${up ? "is-up" : ""}`}>
          <ColorPicker
            value={value}
            onChange={onChange}
            onStart={() => history && useCanvas.getState().commit()}
            allowNone={allowNone}
          />
        </div>
      )}
    </div>
  );
}

export function Widths({ value, onChange }: { value: number; onChange: (w: number) => void }) {
  return (
    <div className="prop-group">
      {[1, 2, 4, 8].map((w) => (
        <button
          key={w}
          className={`chrome-btn prop-btn ${value === w ? "is-active" : ""}`}
          title={`Kalınlık ${w}`}
          onClick={() => onChange(w)}
        >
          <span className="width-dot" style={{ height: Math.max(1, w), width: 14 }} />
        </button>
      ))}
    </div>
  );
}

function DashPick({ value, onChange }: { value: Dash; onChange: (d: Dash) => void }) {
  const items: { k: Dash; label: string; dash?: string }[] = [
    { k: "solid", label: "Düz" },
    { k: "dashed", label: "Kesik", dash: "4 3" },
    { k: "dotted", label: "Noktalı", dash: "0.5 3.5" },
  ];
  return (
    <div className="prop-group">
      {items.map((it) => (
        <button
          key={it.k}
          className={`chrome-btn prop-btn ${value === it.k ? "is-active" : ""}`}
          title={it.label}
          onClick={() => onChange(it.k)}
        >
          <svg width="18" height="6">
            <line x1="2" y1="3" x2="16" y2="3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={it.dash} />
          </svg>
        </button>
      ))}
    </div>
  );
}

function Slider({
  label,
  min,
  max,
  value,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="prop-opacity" title={label}>
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onPointerDown={() => useCanvas.getState().commit()}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Opacity({
  value,
  onChange,
  history = true,
}: {
  value: number;
  onChange: (o: number) => void;
  /** Araç ayarı değiştirilirken geri alma geçmişine yazılmaz. */
  history?: boolean;
}) {
  return (
    <label className="prop-opacity" title="Opaklık">
      <input
        type="range"
        min={0.1}
        max={1}
        step={0.05}
        value={value}
        onPointerDown={() => history && useCanvas.getState().commit()}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span>{Math.round(value * 100)}%</span>
    </label>
  );
}

function Fonts({ value, onChange }: { value: FontKey; onChange: (f: FontKey) => void }) {
  const fonts: { k: FontKey; label: string; cls: string }[] = [
    { k: "anton", label: "Anton", cls: "title-font" },
    { k: "serif", label: "Serif", cls: "serif-font" },
    { k: "arimo", label: "Arimo", cls: "" },
  ];
  return (
    <div className="prop-group">
      {fonts.map((f) => (
        <button
          key={f.k}
          className={`chrome-btn prop-btn ${f.cls} ${value === f.k ? "is-active" : ""}`}
          onClick={() => onChange(f.k)}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}

function Sizes({ value, options, onChange }: { value: number; options: number[]; onChange: (s: number) => void }) {
  const names = ["S", "M", "L", "XL"];
  return (
    <div className="prop-group">
      {options.map((s, i) => (
        <button
          key={s}
          className={`chrome-btn prop-btn ${value === s ? "is-active" : ""}`}
          title={`${s}px`}
          onClick={() => onChange(s)}
        >
          {names[i]}
        </button>
      ))}
    </div>
  );
}

function Aligns({ value, onChange }: { value: Align; onChange: (a: Align) => void }) {
  const items: { k: Align; icon: ReactNode }[] = [
    { k: "left", icon: <AlignLeft size={15} /> },
    { k: "center", icon: <AlignCenter size={15} /> },
    { k: "right", icon: <AlignRight size={15} /> },
  ];
  return (
    <div className="prop-group">
      {items.map((it) => (
        <IconBtn key={it.k} label="Hizala" active={value === it.k} onClick={() => onChange(it.k)}>
          {it.icon}
        </IconBtn>
      ))}
    </div>
  );
}
