import { getStroke, type StrokeOptions } from "perfect-freehand";
import type { PenBrush } from "../store/types";

type Pt = [number, number, number];

/** Pen styles. Each one changes how a stroke is drawn, not only its color. */
export const BRUSHES: { id: PenBrush; label: string }[] = [
  { id: "ink", label: "Mürekkep" },
  { id: "marker", label: "Keçeli" },
  { id: "pencil", label: "Kurşun kalem" },
  { id: "brush", label: "Fırça" },
  { id: "calligraphy", label: "Kaligrafi" },
  { id: "highlighter", label: "Fosforlu" },
  { id: "chalk", label: "Tebeşir · toz" },
  { id: "neon", label: "Neon" },
  { id: "dashed", label: "Kesik çizgi" },
  { id: "dotted", label: "Noktalı" },
];

const OPTS: Partial<Record<PenBrush, StrokeOptions>> = {
  ink: { thinning: 0.55, smoothing: 0.6, streamline: 0.45, simulatePressure: true },
  marker: { thinning: 0, smoothing: 0.5, streamline: 0.5, simulatePressure: false },
  pencil: { thinning: 0.25, smoothing: 0.4, streamline: 0.3, simulatePressure: true },
  brush: { thinning: 0.85, smoothing: 0.7, streamline: 0.5, simulatePressure: true },
  highlighter: { thinning: 0, smoothing: 0.6, streamline: 0.6, simulatePressure: false, start: { cap: false }, end: { cap: false } },
  chalk: { thinning: 0.15, smoothing: 0.5, streamline: 0.4, simulatePressure: true },
  neon: { thinning: 0, smoothing: 0.6, streamline: 0.5, simulatePressure: false },
};

/** Global SVG filter ids (defined in ui/ChromeDefs.tsx). */
const FILTER: Partial<Record<PenBrush, string>> = {
  pencil: "url(#bc-brush-pencil)",
  chalk: "url(#bc-brush-chalk)",
  neon: "url(#bc-brush-neon)",
};

/** Styles that glow or scatter past the stroke box. */
export const overflows = (b: PenBrush | undefined) => b === "neon" || b === "chalk";

function outlinePath(outline: number[][]) {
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

/** Filled outline for the outline-based styles. */
export function strokePath(points: Pt[], size: number, brush: PenBrush = "ink") {
  const base = OPTS[brush] ?? OPTS.ink!;
  const k = brush === "pencil" ? 0.7 : brush === "brush" ? 1.7 : 1;
  const opts: StrokeOptions = { size: size * k, ...base };
  if (brush === "brush") opts.start = opts.end = { taper: size * 4, cap: true };
  return outlinePath(getStroke(points, opts));
}

/** Smoothed center line, for the dash styles. */
function centerLine(points: Pt[]) {
  if (points.length < 2) return points.length ? `M ${points[0][0]} ${points[0][1]}` : "";
  const d = [`M ${points[0][0]} ${points[0][1]}`];
  for (let i = 1; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    d.push(`Q ${x0} ${y0} ${(x0 + x1) / 2} ${(y0 + y1) / 2}`);
  }
  const last = points[points.length - 1];
  d.push(`L ${last[0]} ${last[1]}`);
  return d.join(" ");
}

/** Flat nib held at 45 degrees: each segment sweeps a parallelogram. */
function calligraphyPath(points: Pt[], size: number) {
  const nx = (size / 2) * Math.cos(-Math.PI / 4);
  const ny = (size / 2) * Math.sin(-Math.PI / 4);
  const parts: string[] = [];
  const pts = points.length === 1 ? [points[0], points[0]] : points;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    parts.push(`M ${ax + nx} ${ay + ny} L ${bx + nx} ${by + ny} L ${bx - nx} ${by - ny} L ${ax - nx} ${ay - ny} Z`);
  }
  return parts.join(" ");
}

/** Draws one stroke in the given style. `paint` is a fill/stroke value (color or url(#...)). */
export function StrokeShape({ points, size, brush = "ink", paint }: { points: Pt[]; size: number; brush?: PenBrush; paint: string }) {
  if (brush === "dashed" || brush === "dotted") {
    const dash = brush === "dashed" ? `${size * 2.4} ${size * 1.8}` : `0 ${size * 1.9}`;
    return <path d={centerLine(points)} fill="none" stroke={paint} strokeWidth={size} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />;
  }
  if (brush === "calligraphy") {
    return <path d={calligraphyPath(points, size)} fill={paint} stroke={paint} strokeWidth={Math.max(0.6, size * 0.06)} strokeLinejoin="round" />;
  }
  const d = strokePath(points, size, brush);
  if (brush === "neon") {
    return (
      <g filter={FILTER.neon}>
        <path d={d} fill={paint} />
        <path d={strokePath(points, Math.max(1, size * 0.35), "neon")} fill="#ffffff" opacity={0.85} />
      </g>
    );
  }
  return <path d={d} fill={paint} filter={FILTER[brush]} />;
}

/** Small sample line for the style picker buttons. */
const SAMPLE: Pt[] = Array.from({ length: 13 }, (_, i) => [3 + i * 2.5, 9 + Math.sin(i / 2) * 4.5, 0.3 + Math.sin((i / 12) * Math.PI) * 0.6]);

export function BrushSample({ brush, color = "currentColor" }: { brush: PenBrush; color?: string }) {
  const size = brush === "highlighter" ? 6 : brush === "dotted" || brush === "dashed" ? 2.2 : 3;
  return (
    <svg className="no-chrome" width={38} height={18} viewBox="0 0 38 18" style={{ overflow: "visible" }}>
      <StrokeShape points={SAMPLE} size={size} brush={brush} paint={color} />
    </svg>
  );
}
