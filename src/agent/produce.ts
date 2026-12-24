/**
 * Botların tek adımlık işleri: "en ucuz nerede?" ve "şunu üret".
 * Karar tablodan verilir; bot fiyat karşılaştırması yapmaz, sadece sonucu aktarır.
 */
import { mediaKindFor } from "../cards/cardTypes";
import { getDataDir } from "../lib/backend";
import { ensureProviders, refreshPrices, refreshProviders, useProviders } from "../providers/providerStore";
import {
  allModels, costText, creditsToUsd, findModel, loadCatalog, manifests, searchCatalog, paramsWithDefaults, pickOffer, providerLabel, rankOffers, sampleInputs, usdText,
  type Model, type OfferRow,
} from "../providers/registry";
import type { ParamDef, ParamValue } from "../providers/types";
import { useCanvas } from "../store/canvasStore";
import type { RunResult } from "../store/jobs";
import { spending } from "../store/spending";
import { isDaily, newProject, openProject, openToday, useSession } from "../store/session";

type Args = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const round = (n: number) => Math.round(n * 10000) / 10000;

async function modelArg(a: Args): Promise<Model> {
  const q = text(a.model);
  await loadCatalog();
  const m = q ? findModel(q) : undefined;
  const near = q && !m ? searchCatalog({ q }).filter((x) => !x.needs).slice(0, 12) : [];
  if (near.length) throw new Error(`"${q}" birden çok modele uyuyor. Kimliğiyle söyle: ${near.map((x) => x.id).join(", ")}`);
  if (!m) throw new Error(`Model bulunamadı: ${q ?? "(boş)"}. Diğer modeller: modeller aracında 'ara'. Öncü olanlar: ${allModels().map((x) => x.label).join(", ")}`);
  return m;
}

function checked(p: ParamDef, v: unknown): ParamValue {
  if (p.type === "number") {
    const n = Number(v);
    if (!Number.isFinite(n) || (p.min !== undefined && n < p.min) || (p.max !== undefined && n > p.max))
      throw new Error(`${p.label} ${p.min}–${p.max} arasında olmalı (gelen: ${v}).`);
    return n;
  }
  if (p.type === "toggle") return v === true || v === "true";
  if (p.type === "voice" || p.type === "text") return String(v);
  const hit = p.options?.find((o) => String(o).toLowerCase() === String(v).toLowerCase());
  if (hit === undefined) throw new Error(`${p.label} "${v}" yok. Seçenekler: ${p.options?.join(", ")}`);
  return hit;
}

/**
 * oran / cozunurluk / sure kısa adlarını modelin kendi ayarlarına çevirir.
 * Yanlış değer sessizce varsayılana dönmez, hata verir: bot yanlış ayarla para harcamasın.
 */
function paramsArg(m: Model, a: Args): Record<string, ParamValue> {
  const out: Record<string, ParamValue> = {};
  const set = (keys: string[], v: unknown, name: string) => {
    if (v === undefined || v === null || v === "") return;
    const p = m.params.find((x) => keys.includes(x.key));
    if (!p) throw new Error(`${m.label} modelinde ${name} ayarı yok.`);
    out[p.key] = checked(p, v);
  };
  for (const [k, v] of Object.entries((a.ayarlar as Args) ?? {})) set([k], v, k);
  set(["aspect_ratio"], a.oran, "oran");
  set(["resolution", "size"], a.cozunurluk, "çözünürlük");
  set(["duration"], a.sure, "süre");
  return out;
}

const describe = (m: Model, p: Record<string, ParamValue>, count: number) =>
  [m.label, p.resolution ?? p.size, p.quality && `kalite ${p.quality}`, p.duration && `${p.duration} sn`, count > 1 && `${count} adet`].filter(Boolean).join(" · ");

const usdOf = (r: OfferRow) => creditsToUsd(r.est!.credits);

/** Kısa cevap: hangisiyle üretilecek, nereye kredi yüklemek daha iyi. */
function verdict(rows: OfferRow[]) {
  const possible = rows.filter((r) => r.est && !r.manual);
  const pick = pickOffer(rows);
  const best = possible[0];
  if (!best) return { ozet: rows.map((r) => `${r.label}: ${r.reason}`).join(" ") || "Bu modeli sunan sağlayıcı yok.", secilen: null, yukleme: null };
  const tied = possible.filter((r) => r.est!.credits === best.est!.credits);
  const names = tied.map((r) => r.label).join(" ve ");
  const parts = [best.est!.source ? `${names}: tutar kaynak videonun ya da sesin süresine göre değişir (${costText(best.est!)}).` : best.est!.unknown ? `${names} bu modelin fiyatını net yazmıyor${best.est!.credits ? ` (${usdText(usdOf(best))} ve üstü)` : ""}.` : `En ucuz: ${names}, ${best.est!.exact ? "" : "yaklaşık "}${usdText(usdOf(best))}.`];
  let topup: OfferRow | null = null;
  if (!pick) {
    const bad = possible.filter((r) => r.badKey);
    if (best.badKey) parts.push(`${best.label} anahtarı geçersiz; yenisini Ayarlar → Kurulum'a gir.`);
    else {
      topup = best;
      parts.push(`${best.label} hesabına kredi yükle, anahtarı Ayarlar → Kurulum'a ekle.`);
      if (bad.length) parts.push(`(Kayıtlı ${bad.map((r) => r.label).join(" ve ")} anahtarı geçersiz.)`);
    }
  } else {
    if (pick.est!.credits > best.est!.credits) {
      topup = best;
      const pct = Math.round((1 - best.est!.credits / pick.est!.credits) * 100);
      parts.push(`Şu an ${pick.label} ile üretilir (${usdText(usdOf(pick))}). ${best.label} %${pct} daha ucuz; ${best.connected ? "bakiyesi yetmiyor, oraya yükle" : best.badKey ? "anahtarı geçersiz, yenile" : "oraya yükleyip bağla"}.`);
    } else parts.push(`${pick.label} ile üretilir.`);
    if (!pick.enough) {
      topup ??= pick;
      parts.push(`${pick.label} bakiyesi yetmiyor (${usdText(pick.balanceUsd ?? 0)}).`);
    }
  }
  const cheap = rows.find((r) => r.est && r.manual && r.est.credits < best.est!.credits);
  if (cheap) parts.push(`(${cheap.label} ${usdText(usdOf(cheap))}: ${cheap.note} Kendiliğinden seçilmez.)`);
  return {
    ozet: parts.join(" "),
    secilen: pick && { saglayici: pick.provider, ad: pick.label, dolar: round(usdOf(pick)), bakiye_dolar: pick.balanceUsd, bakiye_yetiyor: pick.enough },
    yukleme: topup && { saglayici: topup.provider, ad: topup.label, baglanti: topup.topup },
  };
}

export async function cheapest(a: Args) {
  await ensureProviders();
  const count = Math.min(Math.max(Math.round(Number(a.adet) || 1), 1), 8);
  const nImages = Math.max(0, Math.round(Number(a.gorsel_sayisi) || 0));
  const run = (m: Model, given: Record<string, ParamValue>) => {
    const params = paramsWithDefaults(m, given);
    const need = sampleInputs(m);
    const n = Math.max(nImages, need.images.length);
    const prompt = "x".repeat(Math.max(1, Math.round(Number(a.karakter) || 1)));
    const rows = rankOffers(m, params, { prompt, ...need, images: Array.from({ length: n }, (_, i) => `g${i}`), transparent: a.seffaf === true, count });
    return { params, rows };
  };
  if (!text(a.model)) {
    // Model verilmezse: her modelin varsayılan ayarla en ucuzu ve hangi sağlayıcının neyde kazandığı.
    const wins = new Map<string, { baglanti?: string; modeller: string[] }>();
    const list = allModels().filter((m) => m.price.per !== "quota").map((m) => {
      const { params, rows } = run(m, {});
      const ok = rows.filter((r) => r.est && !r.manual);
      for (const r of ok.filter((x) => x.est!.credits === ok[0].est!.credits)) {
        const w = wins.get(r.label) ?? { baglanti: r.topup, modeller: [] };
        w.modeller.push(m.label);
        wins.set(r.label, w);
      }
      return {
        model: m.label,
        istek: describe(m, params, count),
        fiyatlar: Object.fromEntries(ok.map((r) => [r.label, round(usdOf(r))])),
        ozet: verdict(rows).ozet,
      };
    });
    const en_ucuz_oldugu = [...wins].map(([ad, w]) => ({ ad, ...w })).sort((a, b) => b.modeller.length - a.modeller.length);
    return { en_ucuz_oldugu, modeller: list };
  }
  const m = await modelArg(a);
  const { params, rows } = run(m, paramsArg(m, a));
  return {
    model: m.id,
    istek: describe(m, params, count),
    ...verdict(rows),
    siralama: rows.map((r) => ({
      ad: r.label,
      dolar: r.est ? round(usdOf(r)) : null,
      kesin: r.est?.exact,
      ...(r.est?.unknown ? { fiyat: r.est.source === "rate" ? "dolar bir saniyenin fiyatı; kaynağın süresiyle çarpılır" : "belirsiz; dolar sadece başlangıç fiyatı" } : {}),
      bagli: r.connected,
      ...(r.checked ? { fiyat_kontrol: r.checked } : {}),
      ...(r.note ? { not: r.note } : {}),
      ...(r.reason ? { neden: r.reason } : {}),
    })),
    fiyat_zamani: useProviders.getState().liveAt,
  };
}

export async function listProviders() {
  await refreshProviders();
  const { states, errors, connectorsDir } = useProviders.getState();
  return {
    saglayicilar: manifests().map((m) => ({
      id: m.provider,
      ad: m.label,
      bagli: !!states?.[m.provider]?.connected,
      bakiye_dolar: states?.[m.provider]?.balance_usd ?? null,
      hata: states?.[m.provider]?.error ?? undefined,
      yukleme: m.topup,
      not: m.note,
      anahtar_adi: m.protocol.key_env,
    })),
    harcama: await spending()
      .then((s) => ({ bugun_dolar: round(s.today), bu_ay_dolar: round(s.month), saglayici: Object.fromEntries(s.rows.map((r) => [providerLabel(r.provider), round(r.month)])) }))
      .catch(() => undefined),
    baglayici_klasoru: connectorsDir,
    baglayici_hatalari: errors.length ? errors : undefined,
  };
}

export async function updatePrices() {
  const errors = await refreshPrices(true);
  const { live, liveAt } = useProviders.getState();
  return { fiyat_sayisi: Object.keys(live).length, zaman: liveAt, hatalar: errors.length ? errors : undefined };
}

/* ---------- Projeler ---------- */

export const listProjects = () => ({
  acik: useCanvas.getState().projectName,
  projeler: useSession.getState().projects.map((p) => ({ ad: p.name, gunluk: isDaily(p), son: p.updated_at })),
});

/** Adıyla projeyi açar, yoksa oluşturur. "bugun" günlük projedir. */
export async function goToProject(name: string) {
  const low = name.toLocaleLowerCase("tr");
  if (["bugun", "bugün"].includes(low)) await openToday();
  else {
    const p = useSession.getState().projects.find((x) => x.name.toLocaleLowerCase("tr") === low);
    if (!p) await newProject(name);
    else if (p.id !== useCanvas.getState().projectId) await openProject(p);
  }
  return { acik: useCanvas.getState().projectName };
}

/* ---------- Tek adımda üretim ---------- */

/** Üretim başlamadıysa bota nedeni: onaylanmadı ya da para yok. */
export function declined(r: Extract<RunResult, { cancelled: true }>) {
  if (!r.topup) return { basladi: false, neden: "Kullanıcı onaylamadı" };
  const { provider, label, needUsd, balanceUsd } = r.topup;
  const bal = balanceUsd == null ? "kredi yok ya da bağlı değil" : `${usdText(balanceUsd)} kaldı`;
  return {
    basladi: false,
    neden: `En ucuzu ${label} ama ${bal}; bu iş ${usdText(needUsd)}. Kullanıcı yüklemeden vazgeçti.`,
    yukleme: { saglayici: provider, ad: label, baglanti: manifests().find((m) => m.provider === provider)?.topup },
  };
}

type Deps = {
  addCard: (a: Args) => Promise<{ id: string }>;
  run: (ids: string[]) => Promise<RunResult | string>;
  wait: (jobIds: string[]) => Promise<unknown>;
};

/** Kart kurulumları birbirine karışmasın (iki bot aynı anda isterse). */
let chain: Promise<unknown> = Promise.resolve();
const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
  const p = chain.then(fn, fn);
  chain = p.catch(() => undefined);
  return p;
};

const mimeGuess = (p: string) => (/\.(mp4|mov|webm|mkv|m4v)(\?|$)/i.test(p) ? "video/x" : /\.(mp3|wav|ogg|m4a|flac)(\?|$)/i.test(p) ? "audio/x" : "image/x");

export async function quickRun(a: Args, d: Deps) {
  const m = await modelArg(a);
  const params = paramsArg(m, a);
  const prompt = text(a.prompt) ?? "";
  if (m.promptRequired && !prompt) throw new Error("Prompt boş.");
  // Videoda süre ve çözünürlük maliyeti katlar: bot kendi başına seçmesin, kullanıcıya sorsun.
  if (m.output === "video") {
    const has = (k: string) => m.params.some((p) => p.key === k);
    const missing = [has("duration") && params.duration === undefined && "süre (--sure)", has("resolution") && params.resolution === undefined && "çözünürlük (--cozunurluk)"].filter(Boolean);
    if (missing.length) throw new Error(`Video için ${missing.join(" ve ")} gerekli. Kullanıcıya sor, sonra tekrar dene.`);
  }
  const files = (v: unknown, kind: string, name: string) => {
    const list = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    for (const f of list) if (mediaKindFor(mimeGuess(f)) !== kind) throw new Error(`Bu bir ${name} değil: ${f}`);
    return list;
  };
  const videos = files(a.videolar, "video", "video");
  const audios = files(a.sesler, "audio", "ses");
  if (m.video?.required && !videos.length) throw new Error(`${m.label} kaynak video ister (--video).`);
  if (m.audio?.required && !audios.length) throw new Error(`${m.label} kaynak ses ister (--ses).`);
  const media = [...files(a.gorseller, "image", "görsel").map((g) => ["image", g]), ...videos.map((v) => ["video", v]), ...audios.map((s) => ["audio", s])];
  const provider = text(a.saglayici);
  if (provider && !manifests().some((x) => x.provider === provider))
    throw new Error(`Bilinmeyen sağlayıcı: ${provider}. Var olanlar: ${manifests().map((x) => x.provider).join(", ")}`);
  const count = a.adet === undefined ? 1 : Number(a.adet);
  if (!Number.isInteger(count) || count < 1 || count > 8) throw new Error("Adet 1 ile 8 arasında olmalı.");
  await ensureProviders();
  await refreshProviders();

  const { cardId, project } = await serial(async () => {
    const name = text(a.proje);
    if (name) await goToProject(name);
    else await openToday();
    // Yeni iş, var olanların altına yeni bir sıra olarak kurulur.
    const nodes = useCanvas.getState().nodes.filter((n) => !n.parentId);
    const bottom = Math.max(...nodes.map((n) => n.position.y + (n.height ?? n.measured?.height ?? 300)), 0);
    const left = nodes.length ? Math.min(...nodes.map((n) => n.position.x)) : 0;
    const y = nodes.length ? bottom + 80 : 0;
    const sources: string[] = [];
    for (const [i, [tur, f]] of media.entries()) sources.push((await d.addCard({ tur, medya: f, x: left, y: y + i * 330 })).id);
    const card = await d.addCard({
      tur: m.card, model: m.id, metin: prompt, ayarlar: params, adet: count, seffaf: a.seffaf === true, kaynaklar: sources,
      x: left + (sources.length ? 390 : 0), y, ...(text(a.baslik) ? { baslik: a.baslik } : {}),
    });
    if (provider) useCanvas.getState().updateData(card.id, { provider });
    return { cardId: card.id, project: useCanvas.getState().projectName };
  });

  const { rows } = offersOfCard(cardId);
  const res = await d.run([cardId]);
  if (typeof res === "string") throw new Error(res);
  if ("cancelled" in res) return { ...declined(res), proje: project, kart: cardId };
  const base = { proje: project, kart: cardId, saglayici: res.providers.map(providerLabel).join(", "), tahmini_dolar: round(res.usd) };
  const note = verdict(rows);
  const tip = note.yukleme ? { oneri: note.ozet } : {};
  if (a.bekle === false) return { basladi: true, ...base, isler: res.jobIds, ...tip };
  return { basladi: true, ...base, ...((await d.wait(res.jobIds)) as object), klasor: getDataDir(), ...tip };
}

let prepareCard: ((id: string) => { rows: OfferRow[] } | null) | null = null;
/** jobs.ts'deki prepare; döngüsel içe aktarma olmasın diye dışarıdan verilir. */
export const setPrepare = (fn: typeof prepareCard) => {
  prepareCard = fn;
};
const offersOfCard = (id: string) => {
  const p = prepareCard?.(id);
  return { rows: p?.rows ?? [] };
};
