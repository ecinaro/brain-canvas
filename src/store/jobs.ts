/**
 * Üretim işleri (arayüz tarafı): kartın girdilerini toplar, maliyeti tahmin eder, toplu işte onay ister,
 * işleri çekirdeğe gönderir ve "job" olaylarıyla kartı günceller.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { CARD_SPECS, portOf, type CardData, type CardKind, type GenResult, type Kunye } from "../cards/cardTypes";
import { isDesktop } from "../lib/backend";
import { buildRequest, defaultModel, estimate, getModel, noteUsage, paramsWithDefaults } from "../providers/registry";
import { toast } from "../ui/Toast";
import { newId, useCanvas } from "./canvasStore";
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

type Confirm = {
  specs: JobSpec[];
  model: string;
  total: number;
  exact: boolean;
  cardTitle: string;
  /** Kim istedi (ajan adı); boşsa kullanıcı */
  by?: string;
  resolve?: (ok: boolean) => void;
};

type JobsState = {
  jobs: Record<string, JobView>;
  /** Kartta gösterilen son hata */
  cardErrors: Record<string, string>;
  credits: number | null;
  creditsError: string | null;
  confirm: Confirm | null;
  concurrency: number;
};

export const useJobs = create<JobsState>(() => ({
  jobs: {},
  cardErrors: {},
  credits: null,
  creditsError: null,
  confirm: null,
  concurrency: Number(localStorage.getItem("braincanvas:concurrency") ?? 3),
}));

export const isActive = (s: Step) => !["done", "error", "cancelled"].includes(s);

/* ---------- Girdi toplama ---------- */

type Gathered = { texts: string[]; images: string[]; sources: string[] };

/** Karta bağlı kartlardan metin ve görselleri kablo sırasıyla toplar. */
export function gatherInputs(cardId: string): Gathered {
  const { nodes, edges } = useCanvas.getState();
  const out: Gathered = { texts: [], images: [], sources: [] };
  for (const e of edges.filter((x) => x.target === cardId)) {
    const src = nodes.find((n) => n.id === e.source);
    if (!src) continue;
    const d = src.data as CardData;
    const port = portOf(e.targetHandle);
    if (port === "text") {
      const t = d.rows ? d.rows.map((r) => r.filter(Boolean).join(" · ")).filter(Boolean).join("\n") : d.text;
      if (t?.trim()) out.texts.push(t.trim());
    } else if (port === "image") {
      const path = d.media?.path ?? d.results?.[d.sel ?? 0]?.path;
      if (path) out.images.push(path);
    }
    if (!out.sources.includes(src.id)) out.sources.push(src.id);
  }
  return out;
}

/** Kartın şu anki ayarlarıyla gönderilecek isteği ve tahmini hazırlar (kart üstündeki maliyet yazısı için). */
export function prepare(card: CardNode) {
  const kind = card.type as CardKind;
  const d = card.data;
  const m = getModel(d.model) ?? defaultModel(kind);
  if (!m) return null;
  const params = paramsWithDefaults(m, d.params);
  const g = gatherInputs(card.id);
  const prompt = [...g.texts, d.text ?? ""].map((s) => s.trim()).filter(Boolean).join("\n\n");
  const req = buildRequest(m, params, prompt, g.images, !!d.transparent);
  const count = Math.min(Math.max(d.count ?? 1, 1), 8);
  const est = estimate(m, params, { count, promptLength: prompt.length, removeBg: req.removeBg });
  return { m, params, g, prompt, req, count, est };
}

/* ---------- Çalıştırma ---------- */

type Built = { specs: JobSpec[]; label: string; credits: number; exact: boolean; title: string };

/** Kartın iş tanımlarını kurar; hata varsa metin döner. */
export function buildSpecs(cardId: string): Built | string {
  const st = useCanvas.getState();
  const card = st.nodes.find((n) => n.id === cardId) as CardNode | undefined;
  if (!card || !st.projectId) return "Kart bulunamadı.";
  if (!CARD_SPECS[card.type as CardKind]?.generator) return `"${card.data.title ?? card.type}" bir üretim kartı değil.`;
  const p = prepare(card);
  if (!p) return "Bu kart için henüz bir model yok.";
  if (p.req.error) return p.req.error;
  const specs: JobSpec[] = Array.from({ length: p.count }, () => ({
    id: newId(),
    project_id: st.projectId!,
    card_id: cardId,
    provider: p.m.provider ?? "kie",
    model: p.req.model,
    model_label: p.m.label,
    kind: p.m.output,
    input: p.req.input,
    prompt: p.prompt,
    params: { ...p.params, ...(card.data.transparent ? { transparent: true } : {}) },
    aspect: (p.params.aspect_ratio as string) ?? null,
    seed: p.params.seed !== undefined ? String(p.params.seed) : null,
    estimate: p.est.perJob,
    source_cards: p.g.sources,
    remove_bg: p.req.removeBg,
  }));
  noteUsage(p.m.id);
  return {
    specs,
    label: p.m.label,
    credits: p.est.credits,
    exact: p.est.exact,
    title: card.data.title ?? CARD_SPECS[card.type as CardKind].label,
  };
}

/**
 * Ajanın üretim isteği: birden çok kart, her zaman tek onay kartı.
 * Onaylanırsa iş kimliklerini döner, vazgeçilirse null.
 */
export function requestRun(cardIds: string[], by: string): Promise<{ jobIds: string[] } | string | null> {
  if (!isDesktop) return Promise.resolve("Üretim masaüstü uygulamasında çalışır.");
  const built: Built[] = [];
  for (const id of cardIds) {
    const b = buildSpecs(id);
    if (typeof b === "string") return Promise.resolve(b);
    built.push(b);
  }
  if (!built.length) return Promise.resolve("Üretilecek kart yok.");
  const specs = built.flatMap((b) => b.specs);
  const labels = [...new Set(built.map((b) => b.label))].join(", ");
  return new Promise((resolve) => {
    useJobs.getState().confirm?.resolve?.(false);
    useJobs.setState({
      confirm: {
        specs,
        model: labels,
        total: Math.round(built.reduce((s, b) => s + b.credits, 0) * 10) / 10,
        exact: built.every((b) => b.exact),
        cardTitle: built.length === 1 ? built[0].title : `${built.length} kart`,
        by,
        resolve: (ok) => resolve(ok ? { jobIds: specs.map((s) => s.id) } : null),
      },
    });
  });
}

export function runCard(cardId: string) {
  if (!isDesktop) return toast("Üretim masaüstü uygulamasında çalışır.");
  const st = useCanvas.getState();
  const card = st.nodes.find((n) => n.id === cardId) as CardNode | undefined;
  if (!card || !st.projectId) return;
  const p = prepare(card);
  if (!p) return toast("Bu kart için henüz bir model yok.");
  if (p.req.error) return toast(p.req.error);

  const specs: JobSpec[] = Array.from({ length: p.count }, () => ({
    id: newId(),
    project_id: st.projectId!,
    card_id: cardId,
    provider: p.m.provider ?? "kie",
    model: p.req.model,
    model_label: p.m.label,
    kind: p.m.output,
    input: p.req.input,
    prompt: p.prompt,
    params: { ...p.params, ...(card.data.transparent ? { transparent: true } : {}) },
    aspect: (p.params.aspect_ratio as string) ?? null,
    seed: p.params.seed !== undefined ? String(p.params.seed) : null,
    estimate: p.est.perJob,
    source_cards: p.g.sources,
    remove_bg: p.req.removeBg,
  }));
  useJobs.setState((s) => {
    const cardErrors = { ...s.cardErrors };
    delete cardErrors[cardId];
    return { cardErrors };
  });
  noteUsage(p.m.id);

  // Toplu üretimde onay kartı.
  if (specs.length > 1) {
    useJobs.setState({
      confirm: {
        specs,
        model: p.m.label,
        total: p.est.credits,
        exact: p.est.exact,
        cardTitle: card.data.title ?? CARD_SPECS[card.type as CardKind].label,
      },
    });
    return;
  }
  void submit(specs);
}

export async function submit(specs: JobSpec[]) {
  const now = Date.now();
  useJobs.setState((s) => {
    const jobs = { ...s.jobs };
    for (const sp of specs) {
      jobs[sp.id] = { id: sp.id, cardId: sp.card_id, projectId: sp.project_id, label: sp.model_label, step: "queued", startedAt: now };
    }
    return { jobs, confirm: null };
  });
  try {
    await invoke("submit_jobs", { specs });
  } catch (e) {
    toast(`Gönderilemedi: ${e}`);
    useJobs.setState((s) => {
      const jobs = { ...s.jobs };
      for (const sp of specs) delete jobs[sp.id];
      return { jobs };
    });
  }
}

export const cancelJob = (id: string) => void invoke("cancel_job", { id });

export function setConcurrency(n: number) {
  localStorage.setItem("braincanvas:concurrency", String(n));
  useJobs.setState({ concurrency: n });
  if (isDesktop) void invoke("set_concurrency", { n });
}

export async function refreshCredits() {
  if (!isDesktop) return;
  try {
    const credits = await invoke<number>("kie_credits");
    useJobs.setState({ credits, creditsError: null });
  } catch (e) {
    useJobs.setState({ creditsError: String(e) });
  }
}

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
          startedAt: prev?.startedAt ?? Date.now(),
          step: ev.step,
          message: ev.message ?? prev?.message,
          progress: ev.progress ?? prev?.progress,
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
  await invoke("resume_jobs");
  void refreshCredits();
}
