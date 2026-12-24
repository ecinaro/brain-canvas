/**
 * Üretim işleri (arayüz tarafı): kartın girdilerini toplar, maliyeti tahmin eder, toplu işte onay ister,
 * işleri çekirdeğe gönderir ve "job" olaylarıyla kartı günceller.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { CARD_SPECS, portOf, type CardData, type CardKind, type GenResult, type Kunye } from "../cards/cardTypes";
import { isDesktop } from "../lib/backend";
import { ensureProviders, refreshProviders, useProviders } from "../providers/providerStore";
import { cardModel, costText, creditsToUsd, loadCatalog, noteUsage, paramsWithDefaults, pickOffer, rankOffers, sampleInputs, whyNone, type OfferRow } from "../providers/registry";
import { toast } from "../ui/Toast";
import { newId, useCanvas } from "./canvasStore";
import { markEmpty, settleFunds, useFunds } from "./funds";
import type { CardNode } from "./types";

export type Step =
  | "queued"
  | "uploading"
  | "submitted"
  | "waiting"
  | "generating"
  | "downloading"
  | "done"
  | "error"
  | "cancelled";

export const STEP_LABEL: Record<Step, string> = {
  queued: "Bekliyor",
  uploading: "Gönderiliyor",
  submitted: "Gönderiliyor",
  waiting: "Sırada",
  generating: "Üretiliyor",
  downloading: "Hazırlanıyor",
  done: "Hazır",
  error: "Hata",
  cancelled: "İptal edildi",
};

/** Adım sırası (kartın kenarındaki ilerleme ışığı için). */
export const STEP_ORDER: Step[] = ["queued", "submitted", "waiting", "generating", "downloading", "done"];

export type JobView = {
  id: string;
  cardId: string;
  projectId: string;
  label: string;
  step: Step;
  message?: string;
  progress?: number;
  startedAt: number;
  provider?: string;
  /** Bitince: çıkan dosyalar (göreli yol) ve gerçek maliyet */
  files?: string[];
  credits?: number | null;
};

export type JobSpec = {
  id: string;
  project_id: string;
  card_id: string;
  provider: string;
  model: string;
  model_label: string;
  kind: string;
  input: Record<string, unknown>;
  prompt: string;
  params: Record<string, unknown>;
  aspect: string | null;
  seed: string | null;
  estimate: number | null;
  source_cards: string[];
  remove_bg: boolean;
};

export type Confirm = {
  specs: JobSpec[];
  model: string;
  /** Seçilen sağlayıcılar */
  providers: string[];
  total: number;
  exact: boolean;
  /** Tutar bağlı videonun ya da sesin süresine göre değişiyorsa bilinen kısmı ("$0.10/sn") */
  source?: string;
  /** Zincir: sırayla çalışacak kartlar. Bu durumda specs boştur; işleri chain.ts gönderir */
  steps?: { title: string; model: string; price: string }[];
  /** Fiyatı yayımlanmamış iş var */
  unknown?: boolean;
  cardTitle: string;
  /** Hesabı olmayan ama daha ucuz sağlayıcı */
  cheaper?: { provider: string; label: string; usd: number };
  /** Kim istedi (ajan adı); boşsa kullanıcı */
  by?: string;
  resolve?: (ok: boolean) => void;
};

type JobsState = {
  jobs: Record<string, JobView>;
  /** Kartta gösterilen son hata */
  cardErrors: Record<string, string>;
  confirm: Confirm | null;
  concurrency: number;
};

export const useJobs = create<JobsState>(() => ({
  jobs: {},
  cardErrors: {},
  confirm: null,
  concurrency: Number(localStorage.getItem("braincanvas:concurrency") ?? 3),
}));

export const isActive = (s: Step) => !["done", "error", "cancelled"].includes(s);

/* ---------- Girdi toplama ---------- */

type Gathered = { texts: string[]; images: string[]; videos: string[]; audios: string[]; sources: string[] };

/**
 * Karta bağlı kartlardan metin ve dosyaları kablo sırasıyla toplar.
 * `pending`: zincirde henüz çalışmamış kartlar; sonuçları varmış gibi yer tutucu konur (fiyat hesabı için).
 */
export function gatherInputs(cardId: string, pending?: Set<string>): Gathered {
  const { nodes, edges } = useCanvas.getState();
  const out: Gathered = { texts: [], images: [], videos: [], audios: [], sources: [] };
  for (const e of edges.filter((x) => x.target === cardId)) {
    const src = nodes.find((n) => n.id === e.source);
    if (!src) continue;
    const d = src.data as CardData;
    const port = portOf(e.targetHandle);
    const wait = pending?.has(src.id);
    if (port === "text") {
      const t = wait ? "(önceki kartın cevabı)" : src.type === "llm" ? d.answer : d.rows ? d.rows.map((r) => r.filter(Boolean).join(" · ")).filter(Boolean).join("\n") : d.text;
      if (t?.trim()) out.texts.push(t.trim());
    } else if (port) {
      const path = wait ? `@${src.id}` : (d.media?.path ?? d.results?.[d.sel ?? 0]?.path);
      if (path) out[`${port}s`].push(path);
    }
    if (!out.sources.includes(src.id)) out.sources.push(src.id);
  }
  return out;
}

/** Kartın şu anki ayarlarıyla gönderilecek isteği ve tahmini hazırlar (kart üstündeki maliyet yazısı için). */
export function prepare(card: CardNode, avoid: string[] = [], onlyCount?: number, pending?: Set<string>) {
  const kind = card.type as CardKind;
  const d = card.data;
  const m = cardModel(d.model, kind);
  if (!m) return null;
  const params = paramsWithDefaults(m, d.params);
  const g = gatherInputs(card.id, pending);
  const prompt = [...g.texts, d.text ?? ""].map((s) => s.trim()).filter(Boolean).join("\n\n");
  const count = onlyCount ?? Math.min(Math.max(d.count ?? 1, 1), 8);
  const rows = rankOffers(m, params, { prompt, images: g.images, videos: g.videos, audios: g.audios, transparent: !!d.transparent, count });
  const forced = d.provider && !avoid.includes(d.provider) ? d.provider : undefined;
  const pick = pickOffer(rows.filter((r) => !avoid.includes(r.provider)), forced);
  let error: string | undefined;
  if (!pick) error = whyNone(rows, forced);
  else if (pick.reason) error = pick.reason;
  else if (pick.badKey) error = `${pick.label} anahtarı geçersiz. Yenisini Ayarlar → Kurulum'dan gir.`;
  else if (!pick.connected) error = `${pick.label} anahtarı eklenmemiş (Ayarlar → Kurulum).`;
  const req = pick ? { ...pick.req, error } : { model: m.model, input: {}, removeBg: false, error };
  // Seçilen yoksa bile kartta fikir versin: en ucuz teklifin fiyatı; girdiler henüz boşsa dolu olsaydı ne tutacağı.
  const best = (list: OfferRow[]) => (pickOffer(list) ?? list.find((r) => r.est && !r.manual))?.est;
  const est = pick?.est ?? best(rows) ?? best(rankOffers(m, params, { prompt: prompt || "x", ...sampleInputs(m), transparent: !!d.transparent, count })) ?? { credits: 0, perJob: 0, exact: false, unknown: true };
  return { m, params, g, prompt, req, count, est, pick, rows };
}

/* ---------- Çalıştırma ---------- */

type Built = { specs: JobSpec[]; label: string; provider: OfferRow; cheaper: Confirm["cheaper"]; credits: number; exact: boolean; unknown: boolean; source?: string; title: string };

/** Kartın iş tanımlarını kurar; hata varsa metin döner. */
export function buildSpecs(cardId: string, avoid: string[] = [], onlyCount?: number): Built | string {
  const st = useCanvas.getState();
  const card = st.nodes.find((n) => n.id === cardId) as CardNode | undefined;
  if (!card || !st.projectId) return "Kart bulunamadı.";
  if (!CARD_SPECS[card.type as CardKind]?.generator) return `"${card.data.title ?? card.type}" bir üretim kartı değil.`;
  const p = prepare(card, avoid, onlyCount);
  if (!p) return "Bu kartın modeli listede yok. Üstteki model adından yeniden seç.";
  if (p.req.error || !p.pick) return p.req.error ?? "Sağlayıcı bulunamadı.";
  const provider = p.pick;
  const specs: JobSpec[] = Array.from({ length: p.count }, () => ({
    id: newId(),
    project_id: st.projectId!,
    card_id: cardId,
    provider: provider.provider,
    model: p.req.model,
    model_label: p.m.label,
    kind: p.m.output,
    input: p.req.input,
    prompt: p.prompt,
    params: { ...p.params, ...(card.data.transparent ? { transparent: true } : {}) },
    aspect: (p.params.aspect_ratio as string) ?? null,
    seed: p.params.seed !== undefined ? String(p.params.seed) : null,
    // Belirsiz fiyat harcama özetine gerçek tutar gibi girmesin.
    estimate: p.est.unknown ? null : p.est.perJob,
    source_cards: p.g.sources,
    remove_bg: p.req.removeBg,
  }));
  noteUsage(p.m.id);
  const best = p.rows.find((r) => r.est && !r.manual);
  const cheaper = best && !best.connected && best.est!.credits < p.est.credits ? { provider: best.provider, label: best.label, usd: creditsToUsd(best.est!.credits) } : undefined;
  return {
    specs,
    label: p.m.label,
    provider,
    cheaper,
    credits: p.est.credits,
    exact: p.est.exact,
    unknown: !!p.est.unknown,
    source: p.est.source && costText(p.est),
    title: card.data.title ?? CARD_SPECS[card.type as CardKind].label,
  };
}

/** Kartların o anki teklifleri (para kontrolü için). */
export const offersOf = (cardIds: string[], onlyCount?: number, pending?: Set<string>) => (avoid: string[]) =>
  cardIds.flatMap((id) => {
    const card = useCanvas.getState().nodes.find((n) => n.id === id) as CardNode | undefined;
    const p = card && CARD_SPECS[card.type as CardKind]?.generator ? prepare(card, avoid, onlyCount, pending) : null;
    return p ? [{ what: p.m.label, rows: p.rows, forced: card!.data.provider && !avoid.includes(card!.data.provider) ? card!.data.provider : undefined }] : [];
  });

export type RunResult =
  | { jobIds: string[]; providers: string[]; usd: number }
  | { cancelled: true; topup?: { provider: string; label: string; needUsd: number; balanceUsd: number | null } };

/**
 * Ajanın üretim isteği: birden çok kart, her zaman tek onay kartı.
 * En ucuz sağlayıcıda para yoksa önce yönlendirme kartı çıkar. Hata varsa metin döner.
 */
export function requestRun(cardIds: string[], by: string): Promise<RunResult | string> {
  if (!isDesktop) return Promise.resolve("Üretim masaüstü uygulamasında çalışır.");
  if (!cardIds.length) return Promise.resolve("Üretilecek kart yok.");
  const projectId = useCanvas.getState().projectId;
  // Sıra beklerken başka bir bot proje değiştirmiş olabilir: kartların projesine dön.
  const back = async () => {
    if (useCanvas.getState().projectId === projectId) return;
    const { openProject, useSession } = await import("./session");
    const p = useSession.getState().projects.find((x) => x.id === projectId);
    if (p) await openProject(p);
  };
  // Botlar aynı anda isterse kartlar sıraya girer; biri diğerini düşürmez.
  return inQueue(async (): Promise<RunResult | string> => {
    await back();
    await loadCatalog();
    const funds = await settleFunds(offersOf(cardIds), by);
    if ("cancelled" in funds) {
      const { provider, label, needUsd, balanceUsd } = funds.cancelled;
      return { cancelled: true, topup: { provider, label, needUsd, balanceUsd } };
    }
    await back();
    const built: Built[] = [];
    for (const id of cardIds) {
      const b = buildSpecs(id, funds.avoid);
      if (typeof b === "string") return b;
      built.push(b);
    }
    const specs = built.flatMap((b) => b.specs);
    const providers = [...new Set(built.map((b) => b.provider.provider))];
    const total = Math.round(built.reduce((s, b) => s + b.credits, 0) * 100) / 100;
    const ok = await new Promise<boolean>((resolve) => {
      useJobs.setState({
        confirm: {
          specs,
          model: [...new Set(built.map((b) => b.label))].join(", "),
          providers,
          total,
          exact: built.every((b) => b.exact),
          unknown: built.some((b) => b.unknown),
          source: built.length === 1 ? built[0].source : built.some((b) => b.source) ? "toplamı önceden belli değil" : undefined,
          cardTitle: built.length === 1 ? built[0].title : `${built.length} kart`,
          cheaper: built.length === 1 ? built[0].cheaper : undefined,
          by,
          resolve,
        },
      });
      // Pencere öne alınmaz (Enter onaylıyor); sadece görev çubuğunda yanıp söner.
      void invoke("flash_window").catch(() => undefined);
    });
    return ok ? { jobIds: specs.map((s) => s.id), providers, usd: creditsToUsd(total) } : { cancelled: true };
  });
}

let confirmQueue: Promise<unknown> = Promise.resolve();
/** Onay isteyen işler sıraya girer: ekranda aynı anda tek kart olur. */
export function inQueue<T>(fn: () => Promise<T>): Promise<T> {
  const turn = confirmQueue.then(fn);
  confirmQueue = turn.catch(() => undefined);
  return turn;
}

/** Ekrandaki kart cevaplanınca bu onayı gösterir. */
export async function askConfirm(c: Omit<Confirm, "resolve">): Promise<boolean> {
  if (useJobs.getState().confirm)
    await new Promise<void>((r) => {
      const off = useJobs.subscribe((s) => {
        if (s.confirm) return;
        off();
        r();
      });
    });
  return new Promise((resolve) => {
    useJobs.setState({ confirm: { ...c, resolve } });
    void invoke("flash_window").catch(() => undefined);
  });
}

export async function runCard(cardId: string, onlyCount?: number) {
  if (!isDesktop) return toast("Üretim masaüstü uygulamasında çalışır.");
  if (useJobs.getState().confirm || useFunds.getState().card) return toast("Önce ekrandaki kartı cevapla.");
  await ensureProviders().catch((e) => toast(`Sağlayıcı durumu okunamadı: ${e}`));
  await loadCatalog();
  const funds = await settleFunds(offersOf([cardId], onlyCount));
  if ("cancelled" in funds) return;
  const b = buildSpecs(cardId, funds.avoid, onlyCount);
  if (typeof b === "string") return toast(b);
  useJobs.setState((s) => {
    const cardErrors = { ...s.cardErrors };
    delete cardErrors[cardId];
    return { cardErrors };
  });

  // Toplu üretimde ve fiyatı bilinmeyen modelde onay kartı.
  if (b.specs.length > 1 || b.unknown) {
    useJobs.setState({
      confirm: { specs: b.specs, model: b.label, providers: [b.provider.provider], total: b.credits, exact: b.exact, unknown: b.unknown, source: b.source, cardTitle: b.title, cheaper: b.cheaper },
    });
    return;
  }
  void submit(b.specs);
}

/** Kredi yetmediği için düşen işler, kart başına. Kartın tüm işleri bitince sadece düşenler için yönlendirme kartı çıkar. */
const broke = new Map<string, number>();
function onNoCredit(cardId: string, projectId: string, provider: string | undefined) {
  if (provider) markEmpty(provider);
  broke.set(cardId, (broke.get(cardId) ?? 0) + 1);
  if (Object.values(useJobs.getState().jobs).some((j) => j.cardId === cardId && isActive(j.step))) return;
  const n = broke.get(cardId)!;
  broke.delete(cardId);
  if (useCanvas.getState().projectId === projectId && !useFunds.getState().card && !useJobs.getState().confirm) void runCard(cardId, n);
}

export async function submit(specs: JobSpec[]): Promise<boolean> {
  const now = Date.now();
  useJobs.setState((s) => {
    const jobs = { ...s.jobs };
    for (const sp of specs) {
      jobs[sp.id] = { id: sp.id, cardId: sp.card_id, projectId: sp.project_id, label: sp.model_label, provider: sp.provider, step: "queued", startedAt: now };
    }
    return { jobs };
  });
  try {
    await invoke("submit_jobs", { specs });
    return true;
  } catch (e) {
    toast(`Gönderilemedi: ${e}`);
    useJobs.setState((s) => {
      const jobs = { ...s.jobs };
      for (const sp of specs) delete jobs[sp.id];
      return { jobs };
    });
    return false;
  }
}

export const cancelJob = (id: string) => void invoke("cancel_job", { id });

export function setConcurrency(n: number) {
  localStorage.setItem("braincanvas:concurrency", String(n));
  useJobs.setState({ concurrency: n });
  if (isDesktop) void invoke("set_concurrency", { n });
}

/** Bakiyeleri ve bağlı sağlayıcıları yeniler. */
export const refreshCredits = () => refreshProviders().catch((e) => console.error("Bakiye okunamadı", e));

/* ---------- Sonuçları karta işleme ---------- */

type AssetOut = { rel_path: string; name: string; mime: string; kunye: Kunye };

function applyResults(cardId: string, assets: AssetOut[]): boolean {
  const st = useCanvas.getState();
  const card = st.nodes.find((n) => n.id === cardId);
  if (!card) return false;
  const fresh: GenResult[] = assets.map((a) => ({ path: a.rel_path, name: a.name, mime: a.mime, kunye: a.kunye }));
  const old = (card.data as CardData).results ?? [];
  st.updateData(cardId, { results: [...fresh, ...old].slice(0, 40), sel: 0 });
  return true;
}

/** Proje açılınca: uygulama kapalıyken ya da başka projedeyken biten işleri kartlara işler. */
export async function applyPending(projectId: string) {
  if (!isDesktop) return;
  type Row = { id: string; card_id: string; state: string; result: string | null; error: string | null };
  const rows = await invoke<Row[]>("unapplied_jobs", { projectId });
  const ids: string[] = [];
  for (const r of rows) {
    if (r.state === "done" && r.result) {
      try {
        applyResults(r.card_id, JSON.parse(r.result) as AssetOut[]);
      } catch {
        /* bozuk sonuç kaydı */
      }
    }
    ids.push(r.id);
  }
  if (ids.length) await invoke("mark_jobs_applied", { ids });
}

const sumCredits = (list: (number | null | undefined)[]) =>
  list.length && list.every((c) => typeof c === "number") ? (list as number[]).reduce((a, b) => a + b, 0) : null;

let listening = false;

/** Çekirdekten gelen iş olaylarını dinler; açılışta yarım kalan işleri devam ettirir. */
export async function startJobs() {
  if (!isDesktop || listening) return;
  listening = true;
  await listen<{
    id: string;
    project_id: string;
    card_id: string;
    step: Step;
    progress: number | null;
    message: string | null;
    assets: AssetOut[];
  }>("job", (e) => {
    const ev = e.payload;
    useJobs.setState((s) => {
      const prev = s.jobs[ev.id];
      const jobs = {
        ...s.jobs,
        [ev.id]: {
          id: ev.id,
          cardId: ev.card_id,
          projectId: ev.project_id,
          label: prev?.label ?? "",
          provider: prev?.provider,
          startedAt: prev?.startedAt ?? Date.now(),
          step: ev.step,
          message: ev.message ?? prev?.message,
          progress: ev.progress ?? prev?.progress,
          ...(ev.step === "done"
            ? { files: ev.assets.map((a) => a.rel_path), credits: sumCredits(ev.assets.map((a) => a.kunye.credits)) }
            : {}),
        },
      };
      const cardErrors = { ...s.cardErrors };
      if (ev.step === "error" && ev.message) cardErrors[ev.card_id] = ev.message;
      return { jobs, cardErrors };
    });

    if (ev.step === "done") {
      const current = useCanvas.getState().projectId === ev.project_id;
      if (current) {
        const ok = applyResults(ev.card_id, ev.assets);
        if (!ok) toast("Sonucun kartı silinmiş; dosya Kütüphane'de duruyor.");
        void invoke("mark_jobs_applied", { ids: [ev.id] });
      }
      void refreshCredits();
    }
    if (ev.step === "error") {
      toast(ev.message ?? "Üretim başarısız.");
      if (ev.message?.includes("kredisi yetersiz")) onNoCredit(ev.card_id, ev.project_id, useJobs.getState().jobs[ev.id]?.provider);
      if (useCanvas.getState().projectId === ev.project_id) void invoke("mark_jobs_applied", { ids: [ev.id] });
      void refreshCredits();
    }
    // Biten işler birkaç saniye sonra listeden düşer.
    if (!isActive(ev.step)) {
      window.setTimeout(() => {
        useJobs.setState((s) => {
          const jobs = { ...s.jobs };
          delete jobs[ev.id];
          return { jobs };
        });
      }, 5000);
    }
  });
  void invoke("set_concurrency", { n: useJobs.getState().concurrency });
  await ensureProviders().catch((e) => console.error("Sağlayıcı durumu okunamadı", e));
  for (const e of useProviders.getState().errors) toast(`Bağlayıcı okunamadı: ${e}`);
  await invoke("resume_jobs");
}
