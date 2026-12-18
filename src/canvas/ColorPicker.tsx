import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  MATERIALS,
  hexToHsv,
  hsvToHex,
  isHex,
  isNone,
  makeGradient,
  paintCss,
  parseGradient,
  type Gradient,
  type Paint,
} from "./paint";
import "./colorPicker.css";

const PALETTE = [
  "#FFFFFF", "#D9D9DC", "#A3A3A3", "#6B6B70", "#3A3A3E", "#0E0E10",
  "#E5322D", "#FF7A1A", "#F5C518", "#B8E04A", "#2ECC71", "#12B5A6",
  "#2BB3F0", "#2F6FED", "#6C5CE7", "#B14FE0", "#E84393", "#8B5E3C",
];

const GRADIENT_PRESETS: Gradient[] = [
  { angle: 135, stops: ["#FFFFFF", "#8E8E93", "#2A2A2E"] },
  { angle: 120, stops: ["#E8F4FF", "#9FE3D8", "#D9C3FF", "#FFD1E8"] },
  { angle: 135, stops: ["#FF7A1A", "#E5322D", "#6C5CE7"] },
  { angle: 90, stops: ["#2BB3F0", "#6C5CE7"] },
  { angle: 160, stops: ["#F5C518", "#FF7A1A"] },
  { angle: 180, stops: ["#12B5A6", "#0E0E10"] },
];

const RECENT_KEY = "braincanvas:recent-colors";
const loadRecent = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
  } catch {
    return [];
  }
};
const pushRecent = (c: string) => {
  if (!isHex(c)) return;
  const next = [c, ...loadRecent().filter((x) => x !== c)].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
};

/**
 * Renk paneli: düz renk (palet + özel renk + hex), degrade (duraklar + açı) ve hazır metal malzemeler.
 * onChange her harekette çağrılır; onStart ilk değişiklikten hemen önce bir kez (geri alma için).
 */
export function ColorPicker({
  value,
  onChange,
  onStart,
  allowNone,
}: {
  value: Paint;
  onChange: (p: Paint) => void;
  onStart?: () => void;
  allowNone?: boolean;
}) {
  const grad = parseGradient(value);
  const [mode, setMode] = useState<"solid" | "gradient">(grad && !MATERIALS[value] ? "gradient" : "solid");
  const [stopIdx, setStopIdx] = useState(0);
  const started = useRef(false);

  const emit = (p: Paint) => {
    if (!started.current) {
      started.current = true;
      onStart?.();
    }
    onChange(p);
  };

  const currentGrad: Gradient =
    grad && !MATERIALS[value] ? grad : { angle: 135, stops: [isHex(value) ? value : "#FFFFFF", "#2A2A2E"] };
  const editingHex =
    mode === "gradient" ? currentGrad.stops[Math.min(stopIdx, currentGrad.stops.length - 1)] : isHex(value) ? value : "#FFFFFF";

  const setHex = (hex: string) => {
    if (mode === "solid") emit(hex);
    else {
      const stops = [...currentGrad.stops];
      stops[Math.min(stopIdx, stops.length - 1)] = hex;
      emit(makeGradient({ ...currentGrad, stops }));
    }
  };

  // Panel kapanınca son kullanılan rengi hatırla.
  const last = useRef(value);
  last.current = value;
  useEffect(() => () => pushRecent(last.current), []);

  return (
    <div className="cpick chrome-panel" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className="cpick-tabs">
        <button className={`chrome-btn prop-btn ${mode === "solid" ? "is-active" : ""}`} onClick={() => setMode("solid")}>
          Renk
        </button>
        <button
          className={`chrome-btn prop-btn ${mode === "gradient" ? "is-active" : ""}`}
          onClick={() => {
            setMode("gradient");
            if (!grad || MATERIALS[value]) emit(makeGradient(currentGrad));
          }}
        >
          Degrade
        </button>
        {allowNone && (
          <button className={`chrome-btn prop-btn ${isNone(value) ? "is-active" : ""}`} onClick={() => emit("transparent")}>
            Yok
          </button>
        )}
      </div>

      {mode === "gradient" && (
        <div className="cpick-grad">
          <div className="cpick-grad-bar" style={{ background: paintCss(makeGradient({ ...currentGrad, angle: 90 })) }}>
            {currentGrad.stops.map((c, i) => (
              <button
                key={i}
                className={`cpick-stop ${i === stopIdx ? "is-on" : ""}`}
                style={{ left: `${(i / (currentGrad.stops.length - 1)) * 100}%`, background: c }}
                onClick={() => setStopIdx(i)}
                title={`Durak ${i + 1}`}
              />
            ))}
          </div>
          <div className="cpick-row">
            <span className="cpick-label">Açı</span>
            <input
              type="range"
              min={0}
              max={360}
              value={currentGrad.angle}
              onChange={(e) => emit(makeGradient({ ...currentGrad, angle: Number(e.target.value) }))}
            />
            <span className="cpick-num">{Math.round(currentGrad.angle)}°</span>
            <button
              className="chrome-btn prop-btn"
              title="Durak ekle"
              disabled={currentGrad.stops.length >= 5}
              onClick={() => {
                const stops = [...currentGrad.stops, currentGrad.stops.at(-1)!];
                emit(makeGradient({ ...currentGrad, stops }));
                setStopIdx(stops.length - 1);
              }}
            >
              <Plus size={14} />
            </button>
            <button
              className="chrome-btn prop-btn"
              title="Seçili durağı sil"
              disabled={currentGrad.stops.length <= 2}
              onClick={() => {
                const stops = currentGrad.stops.filter((_, i) => i !== stopIdx);
                emit(makeGradient({ ...currentGrad, stops }));
                setStopIdx(0);
              }}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <HsvPicker hex={editingHex} onChange={setHex} />

      <div className="cpick-section">Palet</div>
      <div className="cpick-swatches">
        {PALETTE.map((c) => (
          <button key={c} className={`swatch ${editingHex === c ? "is-on" : ""}`} style={{ background: c }} onClick={() => setHex(c)} />
        ))}
      </div>

      {loadRecent().length > 0 && (
        <>
          <div className="cpick-section">Son kullanılanlar</div>
          <div className="cpick-swatches">
            {loadRecent().map((c) => (
              <button key={c} className="swatch" style={{ background: c }} onClick={() => setHex(c)} />
            ))}
          </div>
        </>
      )}

      <div className="cpick-section">Malzeme ve degradeler</div>
      <div className="cpick-swatches">
        {Object.entries(MATERIALS).map(([k, m]) => (
          <button
            key={k}
            className={`swatch swatch-material ${value === k ? "is-on" : ""}`}
            style={{ background: paintCss(k) }}
            title={m.label}
            onClick={() => {
              setMode("solid");
              emit(k);
            }}
          />
        ))}
        {GRADIENT_PRESETS.map((g, i) => (
          <button
            key={i}
            className="swatch"
            style={{ background: paintCss(makeGradient(g)) }}
            onClick={() => {
              setMode("gradient");
              setStopIdx(0);
              emit(makeGradient(g));
            }}
          />
        ))}
      </div>
    </div>
  );
}

/** Doygunluk/parlaklık karesi + ton çubuğu + hex alanı. */
function HsvPicker({ hex, onChange }: { hex: string; onChange: (hex: string) => void }) {
  const [hsv, setHsv] = useState(() => hexToHsv(hex));
  const [text, setText] = useState(hex);
  const sqRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);

  // Dışarıdan renk değişirse (palet, durak seçimi) karşılık gelen HSV'ye geç.
  useEffect(() => {
    if (hsvToHex(...hsv) !== hex.toUpperCase()) setHsv(hexToHsv(hex));
    setText(hex.toUpperCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hex]);

  const drag = (ref: React.RefObject<HTMLDivElement | null>, fn: (x: number, y: number) => void) => (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    const move = (ev: PointerEvent | React.PointerEvent) => {
      const r = el.getBoundingClientRect();
      fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
    };
    move(e);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const set = (h: number, s: number, v: number) => {
    setHsv([h, s, v]);
    onChange(hsvToHex(h, s, v));
  };

  const [h, s, v] = hsv;
  return (
    <div className="hsv">
      <div
        ref={sqRef}
        className="hsv-square"
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${h} 100% 50%))` }}
        onPointerDown={drag(sqRef, (x, y) => set(h, x, 1 - y))}
      >
        <span className="hsv-knob" style={{ left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: hsvToHex(h, s, v) }} />
      </div>
      <div ref={hueRef} className="hsv-hue" onPointerDown={drag(hueRef, (x) => set(x * 360, s, v))}>
        <span className="hsv-hue-knob" style={{ left: `${(h / 360) * 100}%` }} />
      </div>
      <div className="cpick-row">
        <span className="hsv-preview" style={{ background: hsvToHex(h, s, v) }} />
        <input
          className="hsv-hex"
          value={text}
          spellCheck={false}
          onChange={(e) => {
            const t = e.target.value.startsWith("#") ? e.target.value : `#${e.target.value}`;
            setText(t.toUpperCase());
            if (isHex(t)) {
              setHsv(hexToHsv(t));
              onChange(t.toUpperCase());
            }
          }}
        />
      </div>
    </div>
  );
}
