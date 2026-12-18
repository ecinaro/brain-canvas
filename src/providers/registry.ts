/**
 * Model kayıt defteri: manifestleri okur; model menüsü, maliyet tahmini ve istek gövdesi buradan çıkar.
 */
import kie from "./kie.json";
import type { Manifest, ModelDef, ParamValue } from "./types";

export const MANIFESTS: Manifest[] = [kie as Manifest];
export const MODELS: (ModelDef & { provider: string })[] = MANIFESTS.flatMap((m) =>
  m.models.map((x) => ({ ...x, provider: m.provider })),
);

export const getModel = (id: string | undefined) => MODELS.find((m) => m.id === id);
export const modelsFor = (card: string) => MODELS.filter((m) => m.card === card);
export const defaultModel = (card: string) => modelsFor(card).find((m) => m.featured) ?? modelsFor(card)[0];

/* ---------- En çok kullanılanlar (menüde öncülerin altında) ---------- */

const USAGE_KEY = "braincanvas:model-usage";
const usage = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(USAGE_KEY) ?? "{}");
  } catch {
    return {};
  }
};
export const noteUsage = (id: string) => {
  const u = usage();
  u[id] = (u[id] ?? 0) + 1;
  localStorage.setItem(USAGE_KEY, JSON.stringify(u));
};

/** Menü sırası: Öncü → Senin en çok kullandıkların → Diğerleri. */
export function groupedModels(card: string) {
  const all = modelsFor(card);
  const u = usage();
  const featured = all.filter((m) => m.featured);
  const used = all
    .filter((m) => !m.featured && (u[m.id] ?? 0) > 0)
    .sort((a, b) => (u[b.id] ?? 0) - (u[a.id] ?? 0));
  const rest = all.filter((m) => !m.featured && !used.includes(m));
  return [
    { label: "Öncü", items: featured },
    { label: "En çok kullandıkların", items: used },
    { label: "Diğerleri", items: rest },
  ].filter((g) => g.items.length);
}

/* ---------- Ayarlar ---------- */

export function paramsWithDefaults(m: ModelDef, params: Record<string, ParamValue> | undefined) {
  const out: Record<string, ParamValue> = {};
  for (const p of m.params) {
    const v = params?.[p.key];
    const valid = v !== undefined && (p.type !== "select" || p.options?.includes(v));
    out[p.key] = valid ? v! : p.default;
  }
  return out;
}

/* ---------- Maliyet tahmini ---------- */

export type Estimate = { credits: number; exact: boolean; perJob: number };

export function estimate(
  m: ModelDef,
  params: Record<string, ParamValue>,
  opts: { count: number; promptLength: number; removeBg: boolean },
): Estimate {
  const pr = m.price;
  let c = pr.base;
  for (const [key, table] of Object.entries(pr.factors ?? {})) {
    const v = String(params[key]);
    if (table[v] !== undefined) c *= table[v];
  }
  if (pr.per === "second") c *= Number(params[pr.durationKey ?? "duration"]) || 5;
  if (pr.per === "1kchar") c *= Math.max(1, Math.ceil(opts.promptLength / 1000));
  if (opts.removeBg) c += 1;
  const perJob = Math.round(c * 10) / 10;
  return { perJob, credits: Math.round(perJob * opts.count * 10) / 10, exact: !!pr.exact && !opts.removeBg };
}

/** 1 Kie kredisi ≈ 0,005 $ */
export const creditsToUsd = (c: number) => c * 0.005;

/* ---------- İstek gövdesi ---------- */

export type BuiltRequest = { model: string; input: Record<string, unknown>; removeBg: boolean; error?: string };

/** Yerel dosya yer tutucusu: çekirdek bunu yükleyip herkese açık adresle değiştirir. */
const asset = (rel: string) => ({ $asset: rel });

export function buildRequest(
  m: ModelDef,
  params: Record<string, ParamValue>,
  prompt: string,
  images: string[],
  transparent: boolean,
): BuiltRequest {
  const hasImages = images.length > 0;
  const input: Record<string, unknown> = {};

  if (m.promptField) {
    if (m.promptRequired && !prompt.trim()) return { model: m.model, input, removeBg: false, error: "Prompt boş." };
    if (prompt.trim()) input[m.promptField] = prompt.trim();
  }

  for (const p of m.params) {
    if (p.onlyWith === "image" && !hasImages) continue;
    if (p.onlyWith === "noImage" && hasImages) continue;
    input[p.key] = params[p.key];
  }
  // "auto" gibi değerler modele zaten varsayılan; gönderilmesi zararsız.

  const img = m.images;
  if (hasImages && !img) return { model: m.model, input, removeBg: false, error: "Bu model görsel girdisi almıyor." };
  if (img?.required && !hasImages) return { model: m.model, input, removeBg: false, error: "Bu model için bir görsel bağla." };
  if (img && hasImages) {
    const list = images.slice(0, img.max).map(asset);
    if (img.mode === "list") {
      input[img.field] = img.array ? list : list[0];
    } else {
      // Kareler: 1 görsel ilk kare, 2 görsel ilk+son kare, daha fazlası referans.
      if (list.length <= 2 || !img.refField) {
        input[img.field] = list[0];
        if (list[1] && img.lastField) input[img.lastField] = list[1];
      } else {
        input[img.refField] = list;
      }
    }
  }

  let removeBg = false;
  if (transparent && m.output === "image" && !m.caps.includes("removeBg")) {
    if (m.caps.includes("transparent")) {
      input.background = "transparent";
      // Şeffaflık JPEG'de olmaz.
      if (input.output_format === "jpeg" || input.output_format === "auto") input.output_format = "png";
    } else {
      removeBg = true;
    }
  }

  const model = hasImages && m.imageModel ? m.imageModel : m.model;
  return { model, input, removeBg };
}
