/**
 * Tuval araçları: MCP sunucusundan (çekirdek) gelen her çağrı burada, elle yapılan işlemlerle aynı
 * komut katmanından (useCanvas) geçer. Böylece ajanın yaptığı her şey Ctrl+Z ile geri alınır.
 * Silme ve kredi harcayan üretim kullanıcı onayı ister.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ReactFlowInstance, XYPosition } from "@xyflow/react";
import { CARD_SPECS, isCardKind, mediaKindFor, portOf, type CardData, type CardKind, type PortType } from "../cards/cardTypes";
import { absPath, importUrl, isDesktop, type Asset } from "../lib/backend";
import { findPrompts, placeTemplate, saveTemplate, savePrompt, useLibrary, loadLibrary } from "../library/library";
import { useProviders } from "../providers/providerStore";
import { allModels, creditsToUsd, getModel, loadCatalog, searchCatalog, manifests, paramsWithDefaults, providerLabel, takesMedia } from "../providers/registry";
import { connectCards, useCanvas } from "../store/canvasStore";
import { startChain } from "../store/chain";
import { openTopup } from "../store/funds";
import { prepare, requestRun, useJobs, isActive } from "../store/jobs";
import type { CanvasNode, CardNode } from "../store/types";
import { ask } from "../ui/Ask";
import { toast } from "../ui/Toast";
import { agentActivity } from "./agentStore";
import { cheapest, declined, goToProject, listProjects, listProviders, quickRun, setPrepare, updatePrices } from "./produce";

type Args = Record<string, unknown>;

let flow: ReactFlowInstance<CanvasNode> | null = null;
/** Tuval bileşeni kendini kaydeder (görünen alanın ortasını bulmak için). */
export const registerFlow = (rf: ReactFlowInstance<CanvasNode>) => {
  flow = rf;
};

const r = (n: number) => Math.round(n);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function node(id: unknown): CanvasNode {
  const n = useCanvas.getState().nodes.find((x) => x.id === id);
  if (!n) throw new Error(`Kart bulunamadı: ${String(id)}`);
  return n;
}

/** Ajana gösterilen kart özeti: dosya yolları tam yol (ajan dosyayı okuyabilsin). */
function info(n: CanvasNode) {
  const d = n.data as CardData & { label?: string };
  const out: Record<string, unknown> = {
    id: n.id,
    tur: n.type,
    baslik: d.title ?? d.label,
    x: r(n.position.x),
    y: r(n.position.y),
    w: r(n.width ?? n.measured?.width ?? 0),
    h: r(n.height ?? n.measured?.height ?? 0),
  };
  if (n.selected) out.secili = true;
  if (d.text) out.metin = d.text;
  if (d.rows) out.tablo = d.rows;
  if (d.answer) out.cevap = d.answer;
  if (isCardKind(n.type) && CARD_SPECS[n.type].generator) {
    const m = getModel(d.model);
    out.model = d.model ?? null;
    out.model_adi = m?.label;
    out.ayarlar = m ? paramsWithDefaults(m, d.params) : d.params;
    out.adet = d.count ?? 1;
    out.saglayici = d.provider ?? "en_ucuz";
    if (d.transparent) out.seffaf = true;
  }
  if (d.media) out.medya = { yol: absPath(d.media.path), tur: d.media.mime, ad: d.media.name };
  if (d.results?.length) {
    out.sonuclar = d.results.slice(0, 8).map((x, i) => ({
      sira: i,
      yol: absPath(x.path),
      tur: x.mime,
      model: x.kunye?.model_label,
    }));
    out.secili_sonuc = d.sel ?? 0;
  }
  return out;
}

/** Chat bağlamı için kart özetleri. */
export const describeCards = (list: string[]) =>
  useCanvas
    .getState()
    .nodes.filter((n) => list.includes(n.id))
    .map(info);

export const TOOL_NAMES = new Set([
  "tuval_oku", "modeller", "kart_ekle", "duzenle", "bagla", "tasi", "kopyala", "sil", "uret",
  "maliyet_tahmini", "is_durumu", "disa_aktar", "prompt_kaydet", "prompt_bul", "sablon_kaydet", "sablon_ac",
  "en_ucuz", "hizli_uret", "saglayicilar", "fiyat_yenile", "projeler", "proje_ac", "odeme_ac",
]);

/** Boş bir yer bulur: tercih edilen noktadan sağa doğru çakışmayana kadar kayar. */
function freeSpot(pref: XYPosition, w: number, h: number): XYPosition {
  const nodes = useCanvas.getState().nodes;
  const hit = (p: XYPosition) =>
    nodes.some((n) => {
      if (n.type === "frame") return false;
      const nw = n.width ?? n.measured?.width ?? 200;
      const nh = n.height ?? n.measured?.height ?? 200;
      return p.x < n.position.x + nw + 20 && p.x + w + 20 > n.position.x && p.y < n.position.y + nh + 20 && p.y + h + 20 > n.position.y;
    });
  const p = { ...pref };
  for (let i = 0; i < 40 && hit(p); i++) p.x += 60;
  return p;
}

function center(): XYPosition {
  if (!flow) return { x: 0, y: 0 };
  return flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
}

/** Kaynak kartın çıkış türü ile hedefin girişlerinden uyanı. */
function portBetween(src: CanvasNode, dst: CanvasNode): PortType | null {
  if (!isCardKind(src.type) || !isCardKind(dst.type)) return null;
  const out = CARD_SPECS[src.type].output;
  return out && CARD_SPECS[dst.type].inputs.includes(out) ? out : null;
}

async function importMedia(path: string): Promise<Asset> {
  const projectId = useCanvas.getState().projectId;
  if (!projectId) throw new Error("Açık proje yok");
  if (/^https?:\/\//i.test(path)) return importUrl(projectId, path);
  return invoke<Asset>("import_path", { projectId, path });
}

function applyEdits(id: string, a: Args) {
  const n = node(id);
  const patch: Record<string, unknown> = {};
  if (str(a.metin) !== undefined) patch.text = a.metin;
  if (str(a.baslik) !== undefined) patch.title = a.baslik;
  if (str(a.model) !== undefined) {
    const m = getModel(a.model as string);
    if (!m) throw new Error(`Bilinmeyen model: ${a.model}. modeller aracına bak.`);
    if (m.card !== n.type) throw new Error(`${m.label} bu kart türü için değil (${m.card} kartı gerekir).`);
    patch.model = m.id;
  }
  if (a.ayarlar && typeof a.ayarlar === "object") patch.params = { ...((n.data as CardData).params ?? {}), ...(a.ayarlar as object) };
  if (num(a.adet) !== undefined) patch.count = Math.min(Math.max(Math.round(a.adet as number), 1), 8);
  if (typeof a.seffaf === "boolean") patch.transparent = a.seffaf;
  if (str(a.saglayici) !== undefined) patch.provider = a.saglayici === "en_ucuz" ? undefined : a.saglayici;
  if (Object.keys(patch).length) useCanvas.getState().updateData(id, patch);
}

/** Üretimin bitmesini bekler (en çok 20 dk). */
function waitJobs(jobIds: string[]): Promise<unknown> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = () => {
      const jobs = useJobs.getState().jobs;
      const live = jobIds.map((id) => jobs[id]).filter(Boolean);
      const pending = live.filter((j) => isActive(j.step));
      if ((live.length && !pending.length) || Date.now() - started > 20 * 60_000) {
        unsub();
        const cards = [...new Set(live.map((j) => j.cardId))];
        resolve({
          durum: live.map((j) => ({
            is: j.id,
            adim: j.step,
            dosyalar: j.files?.map(absPath),
            dolar: j.credits != null ? Math.round(creditsToUsd(j.credits) * 10000) / 10000 : undefined,
            hata: j.step === "error" ? j.message : undefined,
          })),
          kartlar: cards.map((c) => {
            const n = useCanvas.getState().nodes.find((x) => x.id === c);
            return n ? info(n) : { id: c, silindi: true };
          }),
        });
      }
    };
    const unsub = useJobs.subscribe(check);
    window.setTimeout(check, 500);
  });
}

/** Bağlı sağlayıcıların bakiyesi, dolar. */
const balances = () =>
  Object.fromEntries(
    Object.entries(useProviders.getState().states ?? {})
      .filter(([, s]) => s.connected)
      .map(([id, s]) => [providerLabel(id), s.balance_usd]),
  );

setPrepare((id) => prepare(node(id) as CardNode));

const TOOLS: Record<string, (a: Args, by: string) => Promise<unknown> | unknown> = {
  tuval_oku: (a) => {
    const { nodes, edges, projectName } = useCanvas.getState();
    const list = a.sadece_secili ? nodes.filter((n) => n.selected) : nodes;
    return {
      proje: projectName,
      kartlar: list.filter((n) => n.type !== "stroke").map(info),
      kablolar: edges.map((e) => ({ kaynak: e.source, hedef: e.target, tur: portOf(e.targetHandle) })),
      secili: nodes.filter((n) => n.selected).map((n) => n.id),
    };
  },

  modeller: async (a) => {
    await loadCatalog();
    const q = str(a.ara) as string | undefined;
    const list = q ? [...allModels(), ...searchCatalog({ q })].filter((m) => !m.needs && q.toLowerCase().split(/\s+/).every((w) => `${m.label} ${m.vendor} ${m.id}`.toLowerCase().includes(w))).slice(0, 25) : allModels();
    return list.filter((m) => !a.tur || m.output === a.tur).map((m) => ({
      id: m.id,
      ad: m.label,
      tur: m.output,
      kart: m.card,
      one_cikan: !!m.featured,
      yetenekler: m.caps,
      gorsel_girdi: m.images ? { en_fazla: m.images.max, zorunlu: !!m.images.required } : null,
      video_girdi: takesMedia(m, "video") ? { zorunlu: !!m.video?.required } : null,
      ses_girdi: takesMedia(m, "audio") ? { zorunlu: !!m.audio?.required } : null,
      ayarlar: m.params.filter((p) => !p.hidden).map((p) => ({ ad: p.key, secenekler: p.options, varsayilan: p.default, min: p.min, max: p.max })),
      not: m.note,
    }));
  },

  kart_ekle: async (a) => {
    const kind = str(a.tur);
    if (!kind || !isCardKind(kind)) throw new Error(`Bilinmeyen kart türü: ${kind}`);
    const sources = ids(a.kaynaklar).map(node);
    const spec = CARD_SPECS[kind as CardKind];
    const data: Partial<CardData> = {};
    let cardKind = kind as CardKind;
    if (str(a.medya)) {
      const asset = await importMedia(a.medya as string);
      const mk = mediaKindFor(asset.mime);
      if (!mk) throw new Error(`Bu dosya türü kart olamıyor: ${asset.name}`);
      cardKind = mk;
      Object.assign(data, { media: { path: asset.rel_path, name: asset.name, mime: asset.mime }, title: asset.name });
    }
    let pos: XYPosition;
    if (num(a.x) !== undefined && num(a.y) !== undefined) pos = { x: a.x as number, y: a.y as number };
    else if (sources.length) {
      const right = Math.max(...sources.map((s) => s.position.x + (s.width ?? s.measured?.width ?? 300)));
      pos = freeSpot({ x: right + 90, y: sources[0].position.y }, spec.width, spec.height);
    } else {
      const c = center();
      pos = freeSpot({ x: c.x - spec.width / 2, y: c.y - spec.height / 2 }, spec.width, spec.height);
    }
    const card = useCanvas.getState().addCard(cardKind, pos, data);
    applyEdits(card.id, a);
    const links: string[] = [];
    for (const s of sources) {
      const p = portBetween(s, card);
      if (p && connectCards(s.id, card.id, p)) links.push(s.id);
    }
    return { id: card.id, tur: cardKind, baglananlar: links, ...(sources.length > links.length ? { uyari: "Bazı kaynaklar bu karta bağlanamadı (veri türü uymuyor)." } : {}) };
  },

  duzenle: (a) => {
    applyEdits(str(a.id) ?? "", a);
    return info(node(a.id));
  },

  bagla: (a) => {
    const s = node(a.kaynak);
    const t = node(a.hedef);
    const p = portBetween(s, t);
    if (!p) throw new Error("Bu iki kart bağlanamaz: kaynağın çıkış türünü hedef kabul etmiyor.");
    const ok = connectCards(s.id, t.id, p);
    return ok ? { baglandi: true, tur: p } : { baglandi: false, neden: "Zaten bağlı" };
  },

  tasi: (a) => {
    const st = useCanvas.getState();
    st.commit();
    if (str(a.id)) {
      node(a.id);
      st.setNodes((ns) => ns.map((n) => (n.id === a.id ? { ...n, position: { x: num(a.x) ?? n.position.x, y: num(a.y) ?? n.position.y } } : n)));
      return { tasindi: 1 };
    }
    const list = new Set(ids(a.idler));
    const dx = num(a.dx) ?? 0;
    const dy = num(a.dy) ?? 0;
    st.setNodes((ns) => ns.map((n) => (list.has(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)));
    return { tasindi: list.size };
  },

  kopyala: (a) => {
    const list = ids(a.idler);
    list.forEach(node);
    const fresh = useCanvas.getState().duplicate(list, 0);
    const dx = num(a.dx) ?? 40;
    const dy = num(a.dy) ?? 40;
    useCanvas.getState().setNodes((ns) =>
      ns.map((n) => (fresh.includes(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)),
    );
    return { yeni: fresh };
  },

  sil: async (a, by) => {
    const list = ids(a.idler).filter((id) => useCanvas.getState().nodes.some((n) => n.id === id));
    if (!list.length) return { silinen: 0 };
    const names = list.map((id) => (node(id).data as CardData).title ?? node(id).type).slice(0, 4).join(", ");
    const ok = await ask("SİLİNSİN Mİ?", `${by} ${list.length} kartı silmek istiyor: ${names}${list.length > 4 ? "…" : ""}`, "Sil");
    if (!ok) return { silinen: 0, neden: "Kullanıcı onaylamadı" };
    useCanvas.getState().removeNodes(list);
    return { silinen: list.length };
  },

  uret: async (a, by) => {
    const list = ids(a.idler);
    list.forEach(node);
    if (a.zincir) {
      if (list.length !== 1) throw new Error("Zincir tek kartla başlar: ilk kartın id'sini ver.");
      const c = await startChain(list[0], by);
      if (typeof c === "string") throw new Error(c);
      if ("cancelled" in c) return declined(c);
      if (!a.bekle) return { basladi: true, kartlar: c.cards, tahmini_dolar: c.usd, not: "Kartlar sırayla çalışır; tuval_oku ile bak." };
      const end = await c.finished;
      const left = useCanvas.getState().nodes.filter((n) => c.cards.includes(n.id));
      return { basladi: true, bitti: end.ok, hata: end.error, kartlar: left.map(info) };
    }
    const res = await requestRun(list, by);
    if (typeof res === "string") throw new Error(res);
    if ("cancelled" in res) return declined(res);
    if (a.bekle) return waitJobs(res.jobIds);
    return { basladi: true, isler: res.jobIds, not: "Bitince sonuçlar kartlara düşer; is_durumu ya da tuval_oku ile bak." };
  },

  maliyet_tahmini: (a) => {
    const rows = ids(a.idler).map((id) => {
      const p = prepare(node(id) as CardNode);
      if (!p) return { id, hata: "Model yok" };
      return { id, model: p.m.label, saglayici: p.pick?.label, adet: p.count, dolar: Math.round(creditsToUsd(p.est.credits) * 10000) / 10000, kesin: p.est.exact, hata: p.req.error };
    });
    const total = rows.reduce((s, x) => s + ((x as { dolar?: number }).dolar ?? 0), 0);
    return { kartlar: rows, toplam_dolar: Math.round(total * 10000) / 10000, bakiyeler: balances() };
  },

  is_durumu: () => {
    const jobs = Object.values(useJobs.getState().jobs);
    return {
      calisan: jobs.filter((j) => isActive(j.step) && j.step !== "queued").map((j) => ({ is: j.id, kart: j.cardId, model: j.label, adim: j.step })),
      bekleyen: jobs.filter((j) => j.step === "queued").map((j) => ({ is: j.id, kart: j.cardId, model: j.label })),
      biten: jobs.filter((j) => !isActive(j.step)).map((j) => ({ is: j.id, kart: j.cardId, adim: j.step, hata: j.message })),
      bakiyeler: balances(),
    };
  },

  disa_aktar: async (a) => {
    const n = node(a.id);
    const d = n.data as CardData;
    const rel = d.media?.path ?? d.results?.[d.sel ?? 0]?.path;
    if (!rel) throw new Error("Bu kartta dışa aktarılacak dosya yok.");
    const dest = str(a.hedef);
    if (!dest) throw new Error("hedef gerekli");
    await invoke("export_asset", { relPath: rel, dest });
    return { kaydedildi: dest };
  },

  prompt_kaydet: async (a) => {
    const p = await savePrompt(str(a.ad) ?? "Prompt", str(a.metin) ?? "", ids(a.etiketler));
    return { id: p.id, ad: p.name };
  },

  prompt_bul: async (a) => {
    if (!useLibrary.getState().loaded) await loadLibrary();
    return findPrompts(str(a.sorgu) ?? "").slice(0, 30).map((p) => ({ id: p.id, ad: p.name, metin: p.text, etiketler: p.tags }));
  },

  sablon_kaydet: async (a) => {
    let list = ids(a.idler);
    if (!list.length) list = useCanvas.getState().nodes.filter((n) => n.selected).map((n) => n.id);
    const t = await saveTemplate(str(a.ad) ?? "Şablon", list);
    return { kaydedildi: t.name, kart: list.length };
  },

  sablon_ac: async (a) => {
    if (!useLibrary.getState().loaded) await loadLibrary();
    const all = useLibrary.getState().templates;
    const name = str(a.ad);
    if (!name) return all.map((t) => ({ ad: t.name, hazir: !!t.builtin }));
    const t = all.find((x) => x.name.toLocaleLowerCase("tr") === name.toLocaleLowerCase("tr"));
    if (!t) throw new Error(`Şablon yok: ${name}. Var olanlar: ${all.map((x) => x.name).join(", ")}`);
    const c = center();
    const at = num(a.x) !== undefined && num(a.y) !== undefined ? { x: a.x as number, y: a.y as number } : { x: c.x - 400, y: c.y - 250 };
    const vals = Object.fromEntries(Object.entries((a.degiskenler as Record<string, unknown>) ?? {}).map(([k, v]) => [k, String(v)]));
    const fresh = placeTemplate(t, at, vals);
    return { yeni: fresh };
  },

  en_ucuz: (a) => cheapest(a),
  saglayicilar: () => listProviders(),
  fiyat_yenile: () => updatePrices(),
  projeler: () => listProjects(),
  odeme_ac: async (a) => {
    const p = manifests().find((m) => [m.provider, m.label.toLowerCase()].includes((str(a.saglayici) ?? "").toLowerCase()));
    if (!p) throw new Error(`Bilinmeyen sağlayıcı. Var olanlar: ${manifests().map((m) => m.provider).join(", ")}`);
    await openTopup(p.provider);
    return { acildi: p.topup, not: "Ödemeyi kullanıcı yapar." };
  },
  proje_ac: (a) => {
    const name = str(a.ad)?.trim();
    if (!name) throw new Error("ad gerekli");
    return goToProject(name);
  },
  hizli_uret: (a, by) =>
    quickRun(a, {
      addCard: (x) => TOOLS.kart_ekle(x, "") as Promise<{ id: string }>,
      run: (list) => requestRun(list, by),
      wait: waitJobs,
    }),
};

/** Ajanın adı (onay kartlarında görünür). */
function sourceLabel(source: string) {
  if (source.startsWith("dış")) {
    const ua = source.split(":")[1] ?? "";
    // bcanvas komutu botun adını yollar.
    if (ua.startsWith("bcanvas-")) {
      try {
        return decodeURIComponent(ua.slice(8)) || "Bot";
      } catch {
        return "Bot";
      }
    }
    if (/claude/i.test(ua)) return "Claude Code";
    if (/codex|openai/i.test(ua)) return "Codex";
    if (/gemini|google/i.test(ua)) return "Gemini";
    return "Dış ajan";
  }
  return agentActivity.labelFor(source);
}

let started = false;

/** Çekirdekten gelen araç çağrılarını dinler. */
export async function startTools() {
  if (!isDesktop || started) return;
  started = true;
  await listen<{ id: string; tool: string; args: Args; source: string }>("mcp-call", async (e) => {
    const { id, tool, args, source } = e.payload;
    const by = sourceLabel(source);
    agentActivity.note(source, tool, by);
    try {
      const fn = TOOLS[tool];
      if (!fn) throw new Error(`Bilinmeyen araç: ${tool}`);
      const result = await fn(args ?? {}, by);
      await invoke("mcp_reply", { id, ok: true, result: result ?? null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (source.startsWith("dış")) toast(`${by}: ${msg}`);
      await invoke("mcp_reply", { id, ok: false, result: msg });
    }
  });
  await invoke("tools_ready");
}
