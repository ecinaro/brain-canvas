/**
 * Zincir: birbirine kabloyla bağlı üretim ve LLM kartlarını sırayla çalıştırır.
 * Başlatılan kart ve ondan sonrakiler yeniden üretilir; öncekiler sadece sonucu yoksa. Toplam fiyat için tek onay istenir.
 */
import { create } from "zustand";
import { CARD_SPECS, isCardKind, portOf, type CardData } from "../cards/cardTypes";
import { isDesktop } from "../lib/backend";
import { ensureProviders } from "../providers/providerStore";
import { costText, creditsToUsd, loadCatalog, usdText } from "../providers/registry";
import { toast } from "../ui/Toast";
import { useCanvas } from "./canvasStore";
import { settleFunds, useFunds } from "./funds";
import { askConfirm, buildSpecs, inQueue, isActive, offersOf, prepare, submit, useJobs, type RunResult, type Step } from "./jobs";
import { askLlm, llmPrompt, stopLlm, useLlm } from "./llm";
import type { CanvasEdge, CanvasNode, CardNode } from "./types";

const isGen = (n: CanvasNode) => isCardKind(n.type) && !!CARD_SPECS[n.type].generator;
const runnable = (n: CanvasNode) => isGen(n) || n.type === "llm";
const hasOutput = (n: CanvasNode) => {
  const d = n.data as CardData;
  return n.type === "llm" ? !!d.answer?.trim() : !!d.results?.[d.sel ?? 0];
};
const titleOf = (n: CanvasNode) => (n.data as CardData).title ?? (isCardKind(n.type) ? CARD_SPECS[n.type].label : "Kart");

/** Çalışacak kartlar, sırasıyla. Kablolar daire çiziyorsa null. */
export function chainPlan(from: string, nodes: CanvasNode[], edges: CanvasEdge[]): string[] | null {
  const byId = new Map(nodes.filter(runnable).map((n) => [n.id, n]));
  if (!byId.has(from)) return [];
  const links = edges.filter((e) => byId.has(e.source) && byId.has(e.target) && portOf(e.targetHandle));
  const plan = new Set([from]);
  // Set üzerinde gezerken eklenenler de gezilir: önce sonraki kartların hepsi.
  for (const id of plan) for (const e of links) if (e.source === id) plan.add(e.target);
  for (const id of plan) for (const e of links) if (e.target === id && !plan.has(e.source) && !hasOutput(byId.get(e.source)!)) plan.add(e.source);
  const order: string[] = [];
  const left = new Set(plan);
  while (left.size) {
    const ready = [...left].filter((id) => !links.some((e) => e.target === id && left.has(e.source)));
    if (!ready.length) return null;
    for (const id of ready) {
      order.push(id);
      left.delete(id);
    }
  }
  return order;
}

type Chain = { cards: string[]; waiting: string[]; stopped: boolean };
export const useChains = create<{ list: Chain[] }>(() => ({ list: [] }));

/** Kalan adımları iptal eder. Sağlayıcıya gönderilmiş iş durdurulamaz, sonucu yine karta düşer. */
export function stopChain(cardId: string) {
  const c = useChains.getState().list.find((x) => x.cards.includes(cardId));
  if (!c) return;
  c.stopped = true;
  useChains.setState((s) => ({ list: s.list.map((x) => (x === c ? Object.assign(c, { waiting: [] }) : x)) }));
  for (const id of c.cards) if (useLlm.getState().ids[id]) stopLlm(id);
}

/** İşler bitene kadar bekler; en az biri sonuç verdiyse true. */
function watch(ids: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    const last = new Map<string, Step>();
    const check = () => {
      const { jobs } = useJobs.getState();
      // Biten iş birkaç saniye sonra listeden düşer: son görülen adımı hatırla.
      for (const id of ids) if (jobs[id]) last.set(id, jobs[id].step);
      if (ids.some((id) => jobs[id] && isActive(jobs[id].step))) return;
      off();
      resolve(ids.some((id) => last.get(id) === "done"));
    };
    const off = useJobs.subscribe(check);
    check();
  });
}

export type ChainEnd = { ok: boolean; done: string[]; error?: string };
export type ChainStart = Exclude<RunResult, { jobIds: string[] }> | { cards: string[]; usd: number; finished: Promise<ChainEnd> };

/** Zinciri hazırlar, onay alır, başlatır. Hata varsa metin döner. */
export function startChain(from: string, by?: string): Promise<ChainStart | string> {
  return inQueue(async () => {
    if (!isDesktop) return "Üretim masaüstü uygulamasında çalışır.";
    await ensureProviders().catch(() => undefined);
    await loadCatalog();
    const { nodes, edges, projectId } = useCanvas.getState();
    const order = chainPlan(from, nodes, edges);
    if (!order) return "Bu kartlar daire çiziyor: bir kablo başa dönüyor. O kabloyu kes.";
    if (!order.length) return "Bu kart üretim ya da LLM kartı değil.";
    const jobs = Object.values(useJobs.getState().jobs);
    if (order.some((id) => useChains.getState().list.some((c) => c.cards.includes(id)) || useLlm.getState().ids[id] || jobs.some((j) => j.cardId === id && isActive(j.step))))
      return "Bu kartlardan biri zaten çalışıyor.";

    const card = (id: string) => useCanvas.getState().nodes.find((n) => n.id === id);
    const pending = new Set(order);
    const gens = order.filter((id) => isGen(card(id)!));
    for (const id of order) if (card(id)!.type === "llm" && !llmPrompt(id, pending).prompt) return `${titleOf(card(id)!)}: bir talimat yaz ya da bir metin kartı bağla.`;

    const funds = await settleFunds(offersOf(gens, undefined, pending), by);
    if ("cancelled" in funds) {
      const { provider, label, needUsd, balanceUsd } = funds.cancelled;
      return { cancelled: true, topup: { provider, label, needUsd, balanceUsd } };
    }
    if (useCanvas.getState().projectId !== projectId || order.some((id) => !card(id))) return "Tuval değişti, zinciri yeniden başlat.";

    const offers = new Map<string, NonNullable<ReturnType<typeof prepare>>>();
    for (const id of gens) {
      const p = prepare(card(id) as CardNode, funds.avoid, undefined, pending);
      if (!p || p.req.error || !p.pick) return `${titleOf(card(id)!)}: ${p?.req.error ?? "modeli listede yok, yeniden seç."}`;
      offers.set(id, p);
    }
    const list = [...offers.values()];
    const total = Math.round(list.reduce((s, p) => s + p.est.credits, 0) * 100) / 100;
    if (list.length) {
      const ok = await askConfirm({
        specs: [],
        steps: order.map((id) => {
          const p = offers.get(id);
          return { title: titleOf(card(id)!), model: p ? `${p.m.label}${p.count > 1 ? ` × ${p.count}` : ""}` : "LLM", price: p ? costText(p.est, p.pick!.quota) : "abonelikten" };
        }),
        model: "",
        providers: [...new Set(list.map((p) => p.pick!.provider))],
        total,
        // Yazılacak metnin uzunluğu ve kaynak dosyalar önceden bilinmiyor.
        exact: list.every((p) => p.est.exact) && order.length === gens.length,
        unknown: list.some((p) => p.est.unknown),
        source: list.some((p) => p.est.source) ? `bilinen adımlar ${usdText(creditsToUsd(list.reduce((s, p) => s + (p.est.unknown ? 0 : p.est.credits), 0)))}` : undefined,
        cardTitle: `${order.length} kart sırayla çalışacak`,
        by,
      });
      if (!ok) return { cancelled: true };
    }

    const chain: Chain = { cards: order, waiting: [...order], stopped: false };
    useChains.setState((s) => ({ list: [...s.list, chain] }));
    const done: string[] = [];
    let error: string | undefined;
    const step = async (id: string) => {
      if (card(id)?.type === "llm") return askLlm(id);
      const b = buildSpecs(id, funds.avoid);
      if (typeof b === "string") throw new Error(b);
      const agreed = offers.get(id)!.est;
      // Onaylanan tutar aşılıyorsa (ör. LLM uzun metin yazdı) bir kez daha sorulur.
      if (b.credits > agreed.credits + 0.01 || (b.unknown && !agreed.unknown)) {
        const ok = await askConfirm({
          specs: [], steps: [{ title: b.title, model: b.label, price: costText(prepare(card(id) as CardNode, funds.avoid)!.est, b.provider.quota) }],
          model: b.label, providers: [b.provider.provider], total: b.credits, exact: b.exact, unknown: b.unknown, source: b.source, cardTitle: `${b.title}: fiyat onayladığından yüksek çıktı`, by,
        });
        if (!ok) throw new Error("onaylanmadı");
        if (chain.stopped || useCanvas.getState().projectId !== projectId) throw new Error("durduruldu");
      }
      const ids = b.specs.map((s) => s.id);
      useJobs.setState((s) => ({ cardErrors: Object.fromEntries(Object.entries(s.cardErrors).filter(([k]) => k !== id)) }));
      const sent = submit(b.specs);
      const end = watch(ids);
      if (!(await sent) || !(await end)) throw new Error(useJobs.getState().cardErrors[id] ?? "üretim tamamlanmadı");
    };
    const runs = new Map<string, Promise<boolean>>();
    for (const id of order) {
      const before = edges.filter((e) => e.target === id && runs.has(e.source)).map((e) => runs.get(e.source)!);
      runs.set(
        id,
        (async () => {
          if (!(await Promise.all(before)).every(Boolean) || chain.stopped) return false;
          useChains.setState((s) => ({ list: s.list.map((c) => (c === chain ? Object.assign(chain, { waiting: chain.waiting.filter((x) => x !== id) }) : c)) }));
          try {
            if (useCanvas.getState().projectId !== projectId) throw new Error("proje değişti");
            await step(id);
            done.push(id);
            return true;
          } catch (e) {
            const n = card(id);
            if (!chain.stopped) error ??= `${n ? titleOf(n) : "Kart"}: ${e instanceof Error ? e.message : e}`;
            return false;
          }
        })(),
      );
    }
    const finished = Promise.all(runs.values()).then((all): ChainEnd => {
      useChains.setState((s) => ({ list: s.list.filter((c) => c !== chain) }));
      const ok = all.every(Boolean);
      toast(ok ? `Zincir bitti: ${done.length} kart hazır.` : chain.stopped ? "Zincir durduruldu." : `Zincir durdu. ${error ?? ""}`);
      return { ok, done, ...(ok ? {} : { error: chain.stopped ? "Kullanıcı durdurdu" : error }) };
    });
    return { cards: order, usd: creditsToUsd(total), finished };
  });
}

/** Karttaki düğme. */
export async function runChain(cardId: string) {
  if (useJobs.getState().confirm || useFunds.getState().card) return toast("Önce ekrandaki kartı cevapla.");
  const r = await startChain(cardId);
  if (typeof r === "string") toast(r);
}
