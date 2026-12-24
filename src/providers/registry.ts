/**
 * Model kayıt defteri. Bir model birden çok sağlayıcıda bulunabilir (Kie AI, PoYo, Higgsfield, APIPod, Atlas Cloud..., eklenen bağlayıcılar).
 * Her sağlayıcının teklifi aynı ayarlarla fiyatlanır; bağlı olanların en ucuzu seçilir.
 * Seçim tablodan yapılır (ağ ya da yapay zekâ çağrısı yok), o yüzden anında biter.
 */
import apipod from "./apipod.json";
import apipodSaver from "./apipod-saver.json";
import atlas from "./atlas.json";
import elevenlabs from "./elevenlabs.json";
import higgsfield from "./higgsfield.json";
import kie from "./kie.json";
import poyo from "./poyo.json";
import { create } from "zustand";
import { useProviders } from "./providerStore";
import segmind from "./segmind.json";
import type { Manifest, ModelDef, Offer, ParamValue, Price } from "./types";
import wavespeed from "./wavespeed.json";

const BUILTIN = [kie, poyo, higgsfield, apipod, atlas, wavespeed, segmind, apipodSaver, elevenlabs] as unknown as Manifest[];

export type Model = ModelDef & { provider: string };

export const manifests = (): Manifest[] => [...BUILTIN, ...useProviders.getState().custom];
export const providerLabel = (id: string | undefined) => manifests().find((m) => m.provider === id)?.label ?? id ?? "";

export const allModels = (): Model[] =>
  manifests().flatMap((m) => (m.models ?? []).map((x) => ({ ...x, provider: m.provider })));

/** Sağlayıcı belgelerinden çıkarılan geniş liste (scripts/katalog.py); açılışta ayrı dosyadan gelir. Kimlikleri "sağlayıcı:model". */
export const useCatalog = create<{ models: Model[] }>(() => ({ models: [] }));
let catalogLoad: Promise<void> | null = null;
export const loadCatalog = () =>
  (catalogLoad ??= import("./catalog.json").then((x) => {
    const list = x.default as unknown as (ModelDef & { p: string })[];
    // Tabloda olmayan ayar birleşimi de "belirsiz" sayılır: model yine kullanılabilir ama onay istenir.
    useCatalog.setState({ models: list.map(({ p, ...m }) => ({ ...m, provider: p, price: { ...m.price, unknown: true } })) });
  }));
const isCatalogId = (id: string | undefined) => !!id?.includes(":");

export const getModel = (id: string | undefined) => (isCatalogId(id) ? useCatalog.getState().models : allModels()).find((m) => m.id === id);
/** Kartın modeli. Kayıtlı katalog modeli bulunamazsa başka modele kaymaz (yanlış modelle para harcanmasın). */
export const cardModel = (id: string | undefined, card: string) => getModel(id) ?? (isCatalogId(id) ? undefined : defaultModel(card));
export const modelsFor = (card: string) => allModels().filter((m) => m.card === card);
export const defaultModel = (card: string) => modelsFor(card).find((m) => m.featured) ?? modelsFor(card)[0];

/** "Seedance 2.5", "seedance-2-5", "seedance25" aynı modeli bulur; belirsizse bulmaz. */
export function findModel(q: string) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const n = norm(q);
  if (!n) return undefined;
  const all = allModels();
  const exact = all.find((m) => norm(m.id) === n || norm(m.label) === n);
  if (exact) return exact;
  const part = all.filter((m) => norm(m.label).includes(n));
  if (part.length) return part.length === 1 ? part[0] : undefined;
  const more = useCatalog.getState().models.filter((m) => !m.needs);
  const hit = more.find((m) => norm(m.id) === n) ?? more.filter((m) => norm(m.label) === n || norm(m.model) === n);
  // Aynı ad birkaç sağlayıcıda olabilir: belirsizse sağlayıcılı kimlik istenir.
  return Array.isArray(hit) ? (hit.length === 1 ? hit[0] : undefined) : hit;
}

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

/** Model bağlı videoyu ya da sesi alabiliyor mu (herhangi bir sağlayıcıda). */
export const takesMedia = (m: Model, k: "video" | "audio") => !!m[k] || manifests().some((x) => x.offers?.[m.id]?.[k]);

/** Katalogda arama (her kelime ad, marka, sağlayıcı ya da kimlikte geçmeli). Kullanılabilenler önce. */
export function searchCatalog(filter: { card?: string; output?: string; provider?: string; q?: string; takes?: ("video" | "audio")[] }) {
  const words = (filter.q ?? "").toLocaleLowerCase("tr").split(/\s+/).filter(Boolean);
  const list = useCatalog.getState().models.filter((m) => {
    if ((filter.card && m.card !== filter.card) || (filter.output && m.output !== filter.output) || (filter.provider && m.provider !== filter.provider)) return false;
    if (filter.takes?.some((k) => !takesMedia(m, k))) return false;
    const hay = `${m.label} ${m.vendor} ${providerLabel(m.provider)} ${m.model}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return [...list.filter((m) => !m.needs), ...list.filter((m) => m.needs)];
}

/* ---------- Same model at several providers ---------- */

const KEY_STOP = new Set(["to", "video", "ai", "model", "the", "api", "official", "generation", "generate", "gen"]);
const KEY_ALIAS: Record<string, string> = { t2v: "text", i2v: "image", r2v: "reference", txt: "text", img: "image", ref: "reference" };

/** Provider-independent key: "PixVerse V7 Text-to-Video" (Kie) and "PixVerse V7 Text to Video" (APIPod) match. */
export function modelKey(m: Model) {
  const s = `${m.vendor} ${m.label}`
    .toLowerCase()
    .replace(/\bv(\d)/g, "$1")
    .replace(/(\d)[-_ ](\d)/g, "$1.$2");
  const words = new Set((s.match(/[a-z]+|\d+(?:\.\d+)*/g) ?? []).map((w) => KEY_ALIAS[w] ?? w).filter((w) => !KEY_STOP.has(w)));
  return `${m.card}|${[...words].sort().join(" ")}`;
}

/** Catalog models grouped by model, in first-seen order. One entry per model, all its providers inside. */
export function groupByModel(list: Model[]): Model[][] {
  const out = new Map<string, Model[]>();
  for (const m of list) {
    const k = modelKey(m);
    const g = out.get(k);
    if (g) g.push(m);
    else out.set(k, [m]);
  }
  return [...out.values()];
}

/* ---------- Pinned models (always on top of the menu, in pin order) ---------- */

const PIN_KEY = "braincanvas:model-pins";
export const pinnedIds = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(PIN_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export const togglePin = (id: string) => {
  const p = pinnedIds();
  localStorage.setItem(PIN_KEY, JSON.stringify(p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
};

/**
 * Featured ("Öncü") rows, in curated order. Each row is one model; its ids are the same model
 * at different providers (curated id and/or catalog ids), shown together behind "N firma".
 * Cards without a list here fall back to the `featured` flag.
 */
export const FEATURED: Record<string, { name: string; ids: string[] }[]> = {
  imageGen: [
    { name: "Nano Banana Pro", ids: ["kie:nano-banana-pro", "poyo:nano-banana-pro", "apipod:nano-banana-pro", "atlas:google/nano-banana-pro/text-to-image", "atlas:google/nano-banana-pro/edit"] },
    { name: "Nano Banana 3", ids: ["nano-banana-3"] },
    { name: "Seedream 5.5", ids: ["seedream-5-5"] },
    { name: "GPT Image 2.6", ids: ["gpt-image-2-6"] },
  ],
  videoGen: [
    { name: "HappyWan", ids: ["kie:happywan/video", "poyo:happywan", "apipod:happywan", "apipod:happywan-t2v", "apipod:happywan-i2v", "apipod:happywan-r2v", "atlas:alibaba/happywan/text-to-video", "atlas:alibaba/happywan/image-to-video", "atlas:alibaba/happywan/reference-to-video"] },
    { name: "Seedance 2.6", ids: ["kie:bytedance/seedance-2-6", "poyo:seedance-2.6", "apipod:seedance-2.6-t2v", "apipod:seedance-2.6-i2v", "apipod:seedance-2.6-r2v", "atlas:bytedance/seedance-2.6/text-to-video", "atlas:bytedance/seedance-2.6/image-to-video", "atlas:bytedance/seedance-2.6/reference-to-video"] },
    { name: "Seedance 2.5", ids: ["seedance-2-5"] },
    { name: "Muse Video 2.0", ids: ["kie:muse/video-2-0", "poyo:muse-video-2", "apipod:muse-video-2-t2v", "apipod:muse-video-2-i2v", "apipod:muse-video-2-r2v", "atlas:meta/muse-video-2/text-to-video", "atlas:meta/muse-video-2/reference-to-video"] },
    { name: "Kling 4.5", ids: ["kling-4-5"] },
  ],
};

export type MenuRow = { name?: string; models: Model[] };

/** Menü sırası: Sabitlediklerin → Öncü → Senin en çok kullandıkların → Diğerleri. */
export function groupedModels(card: string): { label: string; rows: MenuRow[] }[] {
  const pins = pinnedIds();
  const u = usage();
  const catalog = useCatalog.getState().models;
  const all = [...modelsFor(card), ...catalog.filter((m) => m.card === card && (u[m.id] || pins.includes(m.id)))];
  const pinned = pins.map((id) => all.find((m) => m.id === id)).filter((m): m is Model => !!m);
  const list = FEATURED[card];
  const featuredRows: MenuRow[] = list
    ? list
        .map((f) => ({ name: f.name, models: f.ids.map((id) => getModel(id)).filter((m): m is Model => !!m && !m.needs && !pins.includes(m.id)) }))
        .filter((r) => r.models.length)
    : all.filter((m) => m.featured && !pins.includes(m.id)).map((m) => ({ models: [m] }));
  const isFeatured = (m: Model) => (list ? list.some((f) => f.ids.includes(m.id)) : !!m.featured);
  const free = all.filter((m) => !pins.includes(m.id) && !isFeatured(m));
  const used = free.filter((m) => (u[m.id] ?? 0) > 0).sort((a, b) => (u[b.id] ?? 0) - (u[a.id] ?? 0));
  const rest = free.filter((m) => !used.includes(m));
  const one = (ms: Model[]) => ms.map((m) => ({ models: [m] }));
  return [
    { label: "Sabitlediklerin", rows: one(pinned) },
    { label: "Öncü", rows: featuredRows },
    { label: "En çok kullandıkların", rows: one(used) },
    { label: "Diğerleri", rows: one(rest) },
  ].filter((g) => g.rows.length);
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

/** credits: uygulamanın ortak birimi (1 kredi = 0,005 $), sağlayıcı ne olursa olsun. */
export type Estimate = { credits: number; exact: boolean; perJob: number; /** Fiyatı yayımlanmamış; tutar en fazla bir başlangıç fiyatıdır */ unknown?: boolean; /** Tutar bağlı videonun ya da sesin süresine göre değişir; "rate": credits sadece bir saniyenin fiyatı */ source?: "rate" | "about" };

const CREDIT_USD = 0.005;
export const creditsToUsd = (c: number) => c * CREDIT_USD;
/** Küçük tutarlar kaybolmasın: 0,1 $ altı üç hane. */
export const usdText = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 0.1 ? 3 : 2)}`;

/** Fiyat yazısı: kotadan düşenlerde dolar yerine "kotandan". */
export const costText = (est: Estimate, quota?: boolean) => (quota ? "kotandan" : est.source ? `≈ ${usdText(creditsToUsd(est.credits))}${est.source === "rate" ? "/sn" : ""}` : est.unknown ? (est.credits ? `${usdText(creditsToUsd(est.credits))}+` : "fiyat belirsiz") : `${est.exact ? "" : "≈ "}${usdText(creditsToUsd(est.credits))}`);

type Opts = { count: number; promptLength: number; images: number; removeBg: boolean; /** Zorunlu olmayan video bağlı: sağlayıcı farklı fiyat uygular */ extraVideo?: boolean };

export function estimate(price: Price, params: Record<string, ParamValue>, opts: Opts): Estimate | null {
  if (price.per === "quota") return { perJob: 0, credits: 0, exact: true };
  const key = price.by.length ? price.by.map((k) => String(params[k])).join("|") : "*";
  const live = price.live?.[key];
  let usd = (live !== undefined ? useProviders.getState().live[live] : undefined) ?? price.usd[key];
  if (!usd) {
    if (!price.unknown) return null;
    const perJob = (price.from ?? 0) / CREDIT_USD;
    return { perJob, credits: perJob * opts.count, exact: false, unknown: true };
  }
  if (price.bySource) {
    const perJob = Math.round((usd / CREDIT_USD) * 100) / 100;
    return { perJob, credits: perJob, exact: false, unknown: true, source: "rate" };
  }
  if (price.per === "second") usd *= Number(params[price.durationKey ?? "duration"]) || 5;
  if (price.per === "1kchar") usd *= Math.max(1, Math.ceil(opts.promptLength / 1000));
  usd += (price.perInputImage ?? 0) * opts.images;
  if (opts.removeBg) usd += CREDIT_USD;
  const perJob = Math.round((usd / CREDIT_USD) * 100) / 100;
  return { perJob, credits: Math.round(perJob * opts.count * 100) / 100, exact: !!price.exact && !opts.extraVideo, ...(opts.extraVideo ? { unknown: true, source: "about" as const } : {}) };
}

/* ---------- İstek gövdesi ---------- */

export type BuiltRequest = { model: string; input: Record<string, unknown>; removeBg: boolean; error?: string };

/** Yerel dosya yer tutucusu: çekirdek bunu yükleyip herkese açık adresle değiştirir. */
const asset = (rel: string) => ({ $asset: rel });

export function buildRequest(
  m: ModelDef,
  offer: Offer,
  rawParams: Record<string, ParamValue>,
  { prompt, images, videos = [], audios = [], transparent }: Omit<OfferInput, "count">,
): BuiltRequest {
  const input: Record<string, unknown> = { ...offer.fixed };
  const fail = (error: string): BuiltRequest => ({ model: offer.model, input, removeBg: false, error });
  const params = { ...rawParams };
  const hasImages = images.length > 0;

  let removeBg = false;
  if (transparent && m.output === "image" && !m.caps.includes("removeBg")) {
    if (m.caps.includes("transparent")) {
      if (offer.noTransparent) return fail("Şeffaf arka plan desteklenmiyor.");
      input.background = "transparent";
      // Şeffaflık JPEG'de olmaz.
      if (params.output_format === "jpeg" || params.output_format === "auto") params.output_format = "png";
    } else {
      removeBg = true;
    }
  }

  if (m.needs) return fail(`Bu model ${m.needs} istiyor; kart bunu henüz gönderemiyor.`);
  const promptField = offer.promptField ?? m.promptField;
  if (promptField) {
    if ((m.promptRequired || offer.promptRequired) && !prompt.trim()) return fail("Prompt boş.");
    if (prompt.trim()) input[promptField] = prompt.trim();
  }

  for (const [kind, list, def] of [["video", videos, offer.video], ["ses", audios, offer.audio]] as const) {
    if (!list.length) {
      if (def?.required) return fail(`Bu karta bir ${kind} bağla.`);
      continue;
    }
    if (!def) return fail(`Bu model ${kind} girdisi almıyor.`);
    if (list.length > def.max) return fail(`En fazla ${def.max} ${kind} alıyor.`);
    input[def.field] = def.array ? list.map(asset) : asset(list[0]);
  }
  // Referans video ya da ses, ilk/son kareyle birlikte gönderilemez: görseller de referans olur.
  const mediaRefs = (!!videos.length && /ref/.test(offer.video!.field)) || (!!audios.length && /ref/.test(offer.audio!.field));
  if (m.params.some((p) => p.type === "voice" && !params[p.key])) return fail("Bir ses seç.");

  const img = offer.images;
  if (hasImages && !img) return fail("Bu model görsel girdisi almıyor.");
  if (img?.required && !hasImages) return fail("Bu model için bir görsel bağla.");
  if (img?.min && hasImages && images.length < img.min) return fail(`En az ${img.min} görsel bağla.`);
  if (img && images.length > img.max) return fail(`En fazla ${img.max} görsel alıyor.`);
  // Kareler: 1 görsel ilk kare, 2 görsel ilk+son kare, daha fazlası referans.
  const asRefs = !!img && img.mode !== "list" && (images.length > 2 || (mediaRefs && hasImages && !!img.refField));
  if (asRefs && !img.refField) return fail("En fazla 2 görsel (ilk ve son kare) alıyor.");

  if (offer.combine) {
    const v = offer.combine.values[offer.combine.params.map((k) => String(params[k])).join("|")];
    if (!v) return fail(`${offer.combine.params.map((k) => params[k]).join(" + ")} birlikte desteklenmiyor.`);
    input[offer.combine.key] = v;
  }

  for (const p of m.params) {
    if (offer.combine?.params.includes(p.key)) continue;
    if (p.onlyWith === "image" && !hasImages) continue;
    if (p.onlyWith === "noImage" && hasImages) continue;
    const map = offer.map?.[p.key];
    const v = params[p.key];
    if (p.type === "text" && v === "") {
      if (p.required) return fail(`"${p.label}" boş.`);
      continue;
    }
    if (map?.only && !map.only.includes(v)) return fail(`${p.label} "${v}" desteklenmiyor.`);
    if (map?.notWithFrames && hasImages && !asRefs) continue;
    const out = map?.values && String(v) in map.values ? map.values[String(v)] : v;
    if (out === null) continue;
    input[map?.key ?? p.key] = out;
  }

  if (img && hasImages) {
    const list = images.map(asset);
    if (img.mode === "list") input[img.field] = img.array ? list : list[0];
    else if (asRefs) input[img.refField!] = list;
    else if (img.mode === "framesList") input[img.field] = list;
    else {
      input[img.field] = list[0];
      if (list[1] && img.lastField) input[img.lastField] = list[1];
    }
  }

  const model = asRefs || mediaRefs ? (offer.refModel ?? offer.model) : hasImages ? (offer.imageModel ?? offer.model) : offer.model;
  return { model, input, removeBg };
}

/* ---------- En ucuz sağlayıcı ---------- */

export type OfferRow = {
  provider: string;
  label: string;
  topup?: string;
  req: BuiltRequest;
  /** Fiyatı bilinmiyorsa ya da istek desteklenmiyorsa null */
  est: Estimate | null;
  connected: boolean;
  /** Anahtar kayıtlı ama sağlayıcı kabul etmiyor */
  badKey: boolean;
  balanceUsd: number | null;
  /** Bakiye bu işe yetiyor mu (bakiye bilinmiyorsa evet sayılır) */
  enough: boolean;
  /** Dolar değil, hesabın kotasından düşer */
  quota: boolean;
  /** Fiyatın elle kontrol edildiği gün (canlı listesi olmayanlarda) */
  checked?: string;
  /** Kendiliğinden seçilmez; sadece elle */
  manual: boolean;
  note?: string;
  /** Neden kullanılamaz */
  reason?: string;
};

export type OfferInput = { prompt: string; images: string[]; videos?: string[]; audios?: string[]; transparent: boolean; count: number };

/** Fiyat göstermek için: modelin zorunlu girdileri bağlıymış gibi. */
export const sampleInputs = (m: ModelDef) => ({
  images: m.images?.required ? Array<string>(m.images.min ?? 1).fill("x") : [],
  videos: m.video?.required ? ["x"] : [],
  audios: m.audio?.required ? ["x"] : [],
});

const offerOf = (mf: Manifest, m: Model): Offer | undefined =>
  mf.provider === m.provider
    ? { model: m.model, imageModel: m.imageModel, images: m.images, video: m.video, audio: m.audio, price: m.price }
    : mf.offers?.[m.id];

/** Bu isteği karşılayan sağlayıcılar, ucuzdan pahalıya; karşılamayanlar nedeniyle sonda. */
export function rankOffers(m: Model, params: Record<string, ParamValue>, inp: OfferInput): OfferRow[] {
  const { states, empty } = useProviders.getState();
  const rows: OfferRow[] = [];
  for (const mf of manifests()) {
    const offer = offerOf(mf, m);
    if (!offer) continue;
    const req = buildRequest(m, offer, params, inp);
    const st = states?.[mf.provider];
    let reason = req.error;
    // Ayrı arka plan silme adımı Kie'de çalışır.
    if (!reason && req.removeBg && mf.provider !== "kie") reason = "Şeffaf arka plan desteklenmiyor.";
    const est = reason
      ? null
      : estimate(offer.price, params, { count: inp.count, promptLength: inp.prompt.length, images: inp.images.length, removeBg: req.removeBg, extraVideo: !!inp.videos?.length && !offer.video?.required });
    if (!reason && !est) reason = "Bu ayarın fiyatı bilinmiyor.";
    const balanceUsd = st?.balance_usd ?? null;
    rows.push({
      provider: mf.provider,
      label: mf.label,
      topup: mf.topup,
      req,
      est,
      // Durumlar henüz gelmediyse ana sağlayıcı bağlı sayılır.
      connected: states ? !!st?.connected : mf.provider === "kie",
      badKey: !!st && !st.connected && !!st.error,
      balanceUsd,
      enough: !empty.includes(mf.provider) && (balanceUsd === null || !est || balanceUsd >= creditsToUsd(est.credits)),
      quota: offer.price.per === "quota",
      checked: offer.price.checked,
      manual: !!mf.manual,
      note: offer.note ?? (mf.manual ? mf.note : undefined),
      reason,
    });
  }
  // Eşit fiyatta: önce kesin fiyat, sonra bakiyesi çok olan.
  return rows.sort(
    (a, b) =>
      Number(!a.est) - Number(!b.est) ||
      (a.est && b.est ? a.est.credits - b.est.credits || Number(b.est.exact) - Number(a.est.exact) : 0) ||
      (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0),
  );
}

/**
 * Kullanılacak teklif: elle seçilen sağlayıcı, yoksa bağlı ve bakiyesi yetenlerin en ucuzu,
 * hiçbirinin bakiyesi yetmiyorsa bağlıların en ucuzu.
 */
export function pickOffer(rows: OfferRow[], forced?: string): OfferRow | null {
  if (forced) return rows.find((r) => r.provider === forced) ?? null;
  const ok = rows.filter((r) => r.est && r.connected && !r.manual);
  return ok.find((r) => r.enough) ?? ok[0] ?? null;
}

/** Hiçbir teklif seçilemediğinde gösterilecek neden. */
export function whyNone(rows: OfferRow[], forced?: string): string {
  if (forced && !rows.some((r) => r.provider === forced)) return `Bu model ${providerLabel(forced)} üzerinde yok.`;
  const possible = rows.filter((r) => r.est && !r.manual);
  const bad = possible.filter((r) => r.badKey);
  if (bad.length) return `${bad.map((r) => r.label).join(" ve ")} anahtarı geçersiz. Yenisini Ayarlar → Kurulum'dan gir.`;
  if (possible.length) return `Bu iş için bağlı sağlayıcı yok. En ucuzu ${possible[0].label}: anahtarını Ayarlar → Kurulum'dan ekle.`;
  // "Prompt boş" gibi ortak hata bir kez, sağlayıcıya özel olanlar adıyla.
  const reasons = [...new Set(rows.map((r) => r.reason))];
  return reasons.length === 1 ? (reasons[0] ?? "Bu istek desteklenmiyor.") : rows.map((r) => `${r.label}: ${r.reason}`).join(" ");
}
