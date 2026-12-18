/**
 * Boya (paint) modeli. Tek bir string ile saklanır, böylece kayıt ve paylaşım basit kalır:
 *   "#rrggbb"                     düz renk
 *   "transparent"                 boya yok
 *   "chrome" | "chrome-dark" | "gold" | "holo"   hazır metal malzemeler
 *   "grad:<açı>:<renk>,<renk>[,<renk>]"           doğrusal degrade
 */
import type { ReactNode } from "react";

export type Paint = string;

export const MATERIALS: Record<string, { label: string; stops: string[] }> = {
  chrome: { label: "Krom", stops: ["#ffffff", "#8e8e93", "#f4f4f6", "#5c5c62", "#d6d6da"] },
  "chrome-dark": { label: "Koyu krom", stops: ["#9a9aa0", "#2a2a2e", "#6e6e74", "#141416", "#4c4c52"] },
  gold: { label: "Altın", stops: ["#fff3c4", "#b8892d", "#ffe9a0", "#7a5716", "#d9b25a"] },
  holo: { label: "Hologram", stops: ["#e8f4ff", "#9fe3d8", "#d9c3ff", "#ffd1e8", "#c8f0ff"] },
};

export type Gradient = { angle: number; stops: string[] };

export function parseGradient(p: Paint): Gradient | null {
  if (MATERIALS[p]) return { angle: 135, stops: MATERIALS[p].stops };
  if (!p.startsWith("grad:")) return null;
  const [, a, list] = p.split(":");
  const stops = (list ?? "").split(",").filter(Boolean);
  return stops.length >= 2 ? { angle: Number(a) || 0, stops } : null;
}

export const makeGradient = (g: Gradient): Paint => `grad:${Math.round(g.angle)}:${g.stops.join(",")}`;

export const isNone = (p: Paint) => !p || p === "transparent";

/** CSS arka planı olarak (renk örnekleri, metin degradesi için). */
export function paintCss(p: Paint): string {
  if (isNone(p)) return "transparent";
  const g = parseGradient(p);
  if (!g) return p;
  return `linear-gradient(${g.angle}deg, ${g.stops.join(", ")})`;
}

/** Degradenin ilk rengi; tek renk gereken yerlerde (ör. ok ucu gölgesi) yedek. */
export function paintSolid(p: Paint): string {
  const g = parseGradient(p);
  return g ? g.stops[Math.floor(g.stops.length / 2)] : p;
}

/**
 * SVG içinde kullanım: degrade ise <defs> üretir ve `url(#id)` döner.
 * Kullanıcı birimleriyle hesaplanır; böylece yatay/dikey çizgilerde de degrade görünür.
 */
export function svgPaint(id: string, p: Paint, w: number, h: number): { ref: string; defs: ReactNode } {
  if (isNone(p)) return { ref: "none", defs: null };
  const g = parseGradient(p);
  if (!g) return { ref: p, defs: null };
  const rad = (g.angle - 90) * (Math.PI / 180);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.max(Math.abs(Math.cos(rad) * w) + Math.abs(Math.sin(rad) * h), 1) / 2;
  const dx = Math.cos(rad) * r;
  const dy = Math.sin(rad) * r;
  const defs = (
    <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={cx - dx} y1={cy - dy} x2={cx + dx} y2={cy + dy}>
      {g.stops.map((c, i) => (
        <stop key={i} offset={g.stops.length === 1 ? 0 : i / (g.stops.length - 1)} stopColor={c} />
      ))}
    </linearGradient>
  );
  return { ref: `url(#${id})`, defs };
}

/* ---------- Renk dönüşümleri (renk seçici için) ---------- */

export function hexToHsv(hex: string): [number, number, number] {
  const m = hex.replace("#", "").match(/^([0-9a-f]{6})$/i);
  if (!m) return [0, 0, 1];
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

export function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const to = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${to(f(5))}${to(f(3))}${to(f(1))}`.toUpperCase();
}

export const isHex = (s: string) => /^#[0-9a-f]{6}$/i.test(s);
