import { type NodeProps } from "@xyflow/react";
import { ChevronDown, Download, Info, Minus, Pin, Plus, Sparkles, SquareArrowOutUpRight, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { invoke } from "@tauri-apps/api/core";
import { assetUrl, isDesktop } from "../lib/backend";
import { exportMedia } from "../lib/export";
import { useProviders } from "../providers/providerStore";
import { costText, creditsToUsd, cardModel, groupedModels, paramsWithDefaults, groupByModel, pinnedIds, togglePin, providerLabel, rankOffers, sampleInputs, searchCatalog, takesMedia, useCatalog, usdText, type Estimate, type Model, type OfferRow } from "../providers/registry";
import type { ModelDef, ParamValue } from "../providers/types";
import { useCanvas } from "../store/canvasStore";
import { isActive, prepare, runCard, STEP_LABEL, STEP_ORDER, useJobs, type JobView } from "../store/jobs";
import type { CardNode } from "../store/types";
import { ChromeStar } from "../ui/ChromeDefs";
import { toast } from "../ui/Toast";
import { CARD_SPECS, type CardKind, type GenResult, type Kunye } from "./cardTypes";
import { CardShell } from "./CardShell";
import { ChainButton, ChainWaiting } from "./ChainButton";
import "./genCard.css";

const CAP_LABEL: Record<string, string> = {
  transparent: "şeffaf",
  edit: "düzenleme",
  reference: "referans",
  frames: "kareler",
  svg: "SVG",
  gif: "GIF",
  draft: "taslak",
  audio: "sesli",
  videoIn: "video alır",
  audioIn: "ses alır",
  seed: "seed",
  removeBg: "arka plan",
};

/** Kartın üzerindeki zaman sayacı için saniyede bir yeniden çizim. */
function useTick(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => set((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, [active]);
}

export function GenCard(props: NodeProps<CardNode>) {
  const { id, type, data } = props;
  const kind = type as CardKind;
  const spec = CARD_SPECS[kind];
  const model = cardModel(data.model, kind);
  useCatalog();
  const update = useCanvas((s) => s.updateData);
  // Bağlı kartlar değişince tahmin de değişsin.
  useCanvas((s) => s.edges.filter((e) => e.target === id).length);
  useCanvas((s) => s.nodes);
  // Bakiye, anahtar ya da canlı fiyat değişince en ucuz sağlayıcı yeniden hesaplanır.
  useProviders();

  // Seçici her seferinde yeni dizi döndürdüğü için sığ karşılaştırma şart (yoksa sonsuz yeniden çizim).
  const jobs = useJobs(useShallow((s) => Object.values(s.jobs).filter((j) => j.cardId === id)));
  const error = useJobs((s) => s.cardErrors[id]);
  const active = jobs.filter((j) => isActive(j.step));
  useTick(active.length > 0);

  if (!model) {
    return (
      <CardShell props={props} minW={240} minH={160} badge={<ModelPicker card={kind} onPick={(m) => update(id, { model: m.id, params: {} })} />}>
        <div className="gen-empty serif-font">Bu kartın modeli listede yok. Üstteki addan yeniden seç.</div>
      </CardShell>
    );
  }

  const params = paramsWithDefaults(model, data.params);
  const p = prepare(props as unknown as CardNode);
  const results = data.results ?? [];
  const sel = Math.min(data.sel ?? 0, Math.max(results.length - 1, 0));
  const lead = leadJob(active);
  const linked = (["video", "audio"] as const).filter((k) => p?.g[`${k}s`].length);
  // Zorunlu ama henüz bağlanmamış girdiler
  const missing = [model.video?.required && !p?.g.videos.length && "Video", model.audio?.required && !p?.g.audios.length && "Ses", model.images?.required && !p?.g.images.length && "Görsel"].filter(Boolean);

  const setParam = (key: string, v: ParamValue) => update(id, { params: { ...data.params, [key]: v } });

  return (
    <CardShell props={props} minW={280} minH={spec.inputs[0] === "audio" ? 240 : 300} running={active.length > 0} badge={<ModelPicker card={kind} current={model} linked={linked} onPick={(m, provider) => update(id, { model: m.id, params: {}, provider })} />}>
      <ChainWaiting id={id} />
      <div className="gen-preview">
        {results[sel] ? (
          <ResultView r={results[sel]} />
        ) : (
          <div className="gen-empty">
            <ChromeStar size={26} />
            <span className="serif-font">{missing.length ? `Soldan bağla: ${missing.join(" ve ")}` : spec.output === "audio" ? "Ses burada belirecek" : "Sonuç burada belirecek"}</span>
          </div>
        )}
        {results[sel] && <ResultActions r={results[sel]} cardId={id} />}
        {lead && <RunOverlay job={lead} count={active.length} />}
        {!lead && error && (
          <div className="gen-error nodrag">
            <span>{error}</span>
            <button className="chrome-btn prop-btn" onClick={() => void runCard(id)}>
              Tekrar dene
            </button>
          </div>
        )}
      </div>

      {results.length > 1 && (
        <div className="gen-thumbs nowheel nodrag">
          {results.slice(0, 12).map((r, i) => (
            <button
              key={r.path}
              className={`gen-thumb ${i === sel ? "is-on" : ""}`}
              onClick={() => update(id, { sel: i }, { commit: false })}
              title={r.kunye ? `${r.kunye.model_label} · ${r.kunye.created_at.slice(11, 16)}` : r.name}
            >
              {r.mime.startsWith("image/") ? <img src={assetUrl(r.path)} draggable={false} /> : <span>{i + 1}</span>}
            </button>
          ))}
        </div>
      )}

      {model.promptField !== null && (
      <textarea
        className="nodrag nowheel gen-prompt"
        placeholder={
          p?.g.texts.length
              ? "Ek talimat (bağlı prompt'a eklenir)"
              : model.card === "voiceGen"
                ? "Seslendirilecek metin…"
                : "Prompt yaz ya da bir Prompt kartı bağla…"
        }
        value={data.text ?? ""}
        onFocus={() => useCanvas.getState().commit()}
        onChange={(e) => update(id, { text: e.target.value }, { commit: false })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void runCard(id);
        }}
      />
      )}

      <div className="gen-params nodrag">
        {model.params
          .filter((pd) => !pd.hidden && !(pd.onlyWith === "noImage" && p?.g.images.length) && !(pd.onlyWith === "image" && !p?.g.images.length))
          .map((pd) => (
            <Param key={pd.key} def={pd} value={params[pd.key]} onChange={(v) => setParam(pd.key, v)} />
          ))}
        {model.output === "image" && !model.caps.includes("removeBg") && (
          <button
            className={`gen-chip ${data.transparent ? "is-on" : ""}`}
            title={model.caps.includes("transparent") ? "Model şeffaf arka planı destekliyor" : "Sonuç ayrıca arka plan silme modelinden geçer (+1 kredi)"}
            onClick={() => update(id, { transparent: !data.transparent })}
          >
            Şeffaf{!model.caps.includes("transparent") && " +"}
          </button>
        )}
      </div>

      <div className="card-foot gen-foot">
        <div className="gen-count nodrag" title="Adet">
          <button onClick={() => update(id, { count: Math.max(1, (data.count ?? 1) - 1) })}>
            <Minus size={11} />
          </button>
          <span>{data.count ?? 1}</span>
          <button onClick={() => update(id, { count: Math.min(8, (data.count ?? 1) + 1) })}>
            <Plus size={11} />
          </button>
        </div>
        {p && <PriceButton rows={p.rows} pick={p.pick} est={p.est} forced={data.provider} onPick={(v) => update(id, { provider: v })} />}
        <ChainButton id={id} />
        <button className="chrome-btn is-primary gen-run nodrag" onClick={() => void runCard(id)} title="Üret (Ctrl + Enter)">
          <Sparkles size={13} /> Üret
        </button>
      </div>
    </CardShell>
  );
}

/** Birden çok iş varsa en ilerideki adımı göster. */
function leadJob(active: JobView[]): JobView | null {
  if (!active.length) return null;
  const rank = (s: JobView) => Math.max(STEP_ORDER.indexOf(s.step), s.step === "uploading" ? 1 : 0);
  return [...active].sort((a, b) => rank(b) - rank(a))[0];
}

function RunOverlay({ job, count }: { job: JobView; count: number }) {
  const secs = Math.floor((Date.now() - job.startedAt) / 1000);
  const idx = Math.max(STEP_ORDER.indexOf(job.step), job.step === "uploading" ? 1 : 0);
  const steps: { k: string; label: string }[] = [
    { k: "submitted", label: "Gönderiliyor" },
    { k: "waiting", label: "Sırada" },
    { k: "generating", label: "Üretiliyor" },
    { k: "downloading", label: "Hazırlanıyor" },
  ];
  return (
    <div className="gen-run-overlay">
      <ChromeScene />
      <div className="run-label title-font">{job.message ?? STEP_LABEL[job.step]}</div>
      <div className="run-steps">
        {steps.map((s) => {
          const si = STEP_ORDER.indexOf(s.k as never);
          return (
            <span key={s.k} className={`run-dot ${idx > si ? "is-done" : idx === si ? "is-now" : ""}`} title={s.label}>
              {s.label}
            </span>
          );
        })}
      </div>
      <div className="run-meta">
        {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
        {job.progress != null && ` · %${Math.round(job.progress)}`}
        {count > 1 && ` · ${count} iş`}
      </div>
    </div>
  );
}

/**
 * Üretim sürerken arkada oynayan sahne: sıvı krom küre, üzerinde kayan yanardöner yansıma,
 * etrafında eğik yörüngede dönen Y2K krom yıldız, arkada yavaşça akan gümüş/holografik ışık.
 * Sadece CSS ile (GPU dönüşümleri), kartı yormaz.
 */
function ChromeScene() {
  return (
    <div className="chrome-scene" aria-hidden>
      <div className="cs-blob cs-blob-a" />
      <div className="cs-blob cs-blob-b" />
      <div className="cs-blob cs-blob-c" />
      <div className="cs-stage">
        {/* Yörünge iki kez çizilir: arka yarısı kürenin arkasında, ön yarısı önünde kalsın. */}
        {["back", "front"].map((side) => (
          <div key={side} className={`cs-ring cs-ring-${side}`}>
            <div className="cs-ring-spin">
              <span className="cs-star">
                <ChromeStar size={14} />
              </span>
            </div>
          </div>
        ))}
        <div className="cs-orb">
          <div className="cs-env" />
          <div className="cs-spec" />
        </div>
      </div>
      <div className="cs-grain" />
    </div>
  );
}

function ResultView({ r }: { r: GenResult }) {
  const src = assetUrl(r.path);
  if (r.mime.startsWith("video/")) return <video className="media-video nodrag nowheel" src={src} controls loop preload="metadata" />;
  if (r.mime.startsWith("audio/"))
    return (
      <div className="gen-audio">
        <audio className="nodrag" src={src} controls />
      </div>
    );
  return <img className={`media-img ${r.kunye?.params?.transparent ? "checker" : ""}`} src={src} draggable={false} />;
}

/** Sonucun üstünde: karta çıkar, dışa aktar, künye. */
function ResultActions({ r, cardId }: { r: GenResult; cardId: string }) {
  const [info, setInfo] = useState<DOMRect | null>(null);
  const toCard = () => {
    const st = useCanvas.getState();
    const card = st.nodes.find((n) => n.id === cardId);
    if (!card) return;
    const kind = r.mime.startsWith("video/") ? "video" : r.mime.startsWith("audio/") ? "audio" : "image";
    const w = card.measured?.width ?? card.width ?? 340;
    st.addCard(kind, { x: card.position.x + w + 60, y: card.position.y }, {
      media: { path: r.path, name: r.name, mime: r.mime, kunye: r.kunye },
      title: r.kunye?.model_label ?? r.name,
    });
  };
  return (
    <div className="result-actions nodrag">
      <IconMini label="Karta çıkar" onClick={toCard}>
        <SquareArrowOutUpRight size={13} />
      </IconMini>
      <IconMini label="Dışa aktar" onClick={() => void exportMedia(r.path, r.name, r.mime)}>
        <Download size={13} />
      </IconMini>
      {r.kunye && (
        <IconMini label="Künye" onClick={(e) => setInfo(info ? null : (e.currentTarget as HTMLElement).getBoundingClientRect())}>
          <Info size={13} />
        </IconMini>
      )}
      {info && r.kunye && <KunyePanel k={r.kunye} anchor={info} onClose={() => setInfo(null)} />}
    </div>
  );
}

function IconMini({ children, label, onClick }: { children: ReactNode; label: string; onClick: (e: React.MouseEvent) => void }) {
  return (
    <button className="chrome-btn prop-btn icon-mini" title={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** Künye: prompt, model, seed, oran, maliyet (tahmini + gerçek), süre, tarih. */
export function KunyePanel({ k, anchor, onClose }: { k: Kunye; anchor: DOMRect; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [onClose]);
  const params = Object.entries(k.params ?? {}).filter(([key]) => !["aspect_ratio", "seed"].includes(key));
  const left = Math.min(anchor.left, window.innerWidth - 330);
  const top = Math.min(anchor.bottom + 8, window.innerHeight - 360);
  return createPortal(
    <div className="kunye chrome-panel" ref={ref} style={{ left, top }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="kunye-head">
        <span className="title-font">KÜNYE</span>
        <button className="chrome-btn prop-btn" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      <Row label="Model" value={`${k.model_label} · ${k.model}`} />
      {k.prompt && <Row label="Prompt" value={k.prompt} long />}
      <Row label="Oran" value={k.aspect ?? "—"} />
      <Row label="Seed" value={k.seed ?? "rastgele"} />
      <Row
        label="Maliyet"
        value={`${k.credits != null ? usdText(creditsToUsd(k.credits)) : "—"}${k.estimate != null ? ` (tahmin ${usdText(creditsToUsd(k.estimate))})` : ""} · ${providerLabel(k.provider)}`}
      />
      {params.length > 0 && <Row label="Ayarlar" value={params.map(([a, b]) => `${a}: ${b}`).join(" · ")} />}
      {k.seconds != null && <Row label="Süre" value={`${k.seconds} sn`} />}
      <Row label="Tarih" value={k.created_at.replace("T", " ")} />
      {k.task_id && <Row label="Görev" value={k.task_id} />}
    </div>,
    document.body,
  );
}

function Row({ label, value, long }: { label: string; value: string; long?: boolean }) {
  return (
    <div className={`kunye-row ${long ? "is-long" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

/* ---------- Ayar kontrolü ---------- */

function Param({ def, value, onChange }: { def: ModelDef["params"][number]; value: ParamValue; onChange: (v: ParamValue) => void }) {
  if (def.type === "toggle") {
    return (
      <button className={`gen-chip ${value ? "is-on" : ""}`} onClick={() => onChange(!value)}>
        {def.label}
      </button>
    );
  }
  if (def.type === "voice") return <VoiceSelect value={String(value ?? "")} label={def.label} onChange={onChange} />;
  if (def.type === "text") {
    return (
      <label className="gen-chip gen-text" title={def.label}>
        <span>{def.label}</span>
        <input type="text" value={String(value ?? "")} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.value)} />
      </label>
    );
  }
  if (def.type === "number") {
    return (
      <label className="gen-chip gen-num" title={def.label}>
        <span>{def.label}</span>
        <input
          type="number"
          value={Number(value)}
          min={def.min}
          max={def.max}
          step={def.step ?? 1}
          onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) onChange(Math.min(def.max ?? v, Math.max(def.min ?? v, v)));
          }}
        />
      </label>
    );
  }
  return (
    <label className="gen-chip gen-select" title={def.label}>
      <span>{def.label}</span>
      <select value={String(value)} onChange={(e) => onChange(def.options?.find((o) => String(o) === e.target.value) ?? e.target.value)}>
        {def.options?.map((o) => (
          <option key={String(o)} value={String(o)}>
            {def.names?.[String(o)] ?? String(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** ElevenLabs hesabındaki sesler; kullanıcının klonları en üstte. */
type Voice = { id: string; name: string; mine: boolean };
const useVoices = create<{ list: Voice[] | null; error: string | null }>(() => ({ list: null, error: null }));
let voicesAsked = false;
function VoiceSelect({ value, label, onChange }: { value: string; label: string; onChange: (v: string) => void }) {
  const { list, error } = useVoices();
  const load = () => {
    voicesAsked = true;
    invoke<Voice[]>("eleven_voices")
      .then((v) => useVoices.setState({ list: v, error: null }))
      .catch((e) => useVoices.setState({ list: [], error: String(e) }));
  };
  useEffect(() => {
    if (isDesktop && !voicesAsked) load();
  }, []);
  if (error)
    return (
      <button className="gen-chip" title={error} onClick={load}>
        Sesler gelmedi, tekrar dene
      </button>
    );
  const mine = list?.filter((v) => v.mine) ?? [];
  const rest = list?.filter((v) => !v.mine) ?? [];
  const opt = (v: Voice) => (
    <option key={v.id} value={v.id}>
      {v.name}
    </option>
  );
  return (
    <label className="gen-chip gen-select gen-voice" title={label}>
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{list ? "Seç…" : "Geliyor…"}</option>
        {/* Bot sesi adıyla yazmış olabilir */}
        {value && !list?.some((v) => v.id === value) && <option value={value}>{value}</option>}
        {mine.length > 0 && <optgroup label="Senin seslerin">{mine.map(opt)}</optgroup>}
        {rest.length > 0 && <optgroup label="Hazır sesler">{rest.map(opt)}</optgroup>}
      </select>
    </label>
  );
}

/* ---------- Fiyat: tıklayınca tüm sağlayıcılar yan yana ---------- */

function PriceButton({ rows, pick, est, forced, onPick }: { rows: OfferRow[]; pick: OfferRow | null; est: Estimate; forced?: string; onPick: (v: string | undefined) => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!rect) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setRect(null);
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [rect]);
  const choose = (r: OfferRow) => {
    setRect(null);
    if (r.connected) return onPick(r.provider);
    if (!r.topup) return;
    void navigator.clipboard.writeText(r.topup);
    toast(`${r.label} bağlı değil. Yükleme sayfası kopyalandı: ${r.topup}`);
  };
  return (
    <>
      <button className="card-meta gen-cost nodrag" title="Tüm sağlayıcıların fiyatını gör" onClick={(e) => setRect(rect ? null : e.currentTarget.getBoundingClientRect())}>
        {costText(est, pick?.quota ?? rows[0]?.quota)}
        {pick ? ` · ${pick.label}` : ""}
        {rows.filter((r) => r.est).length > 1 && <ChevronDown size={11} className="no-chrome" />}
      </button>
      {rect &&
        createPortal(
          <div
            className="model-menu chrome-panel"
            ref={ref}
            style={{ left: Math.max(12, Math.min(rect.left, window.innerWidth - 300)), bottom: Math.min(window.innerHeight - rect.top + 8, window.innerHeight - 380) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="add-group">Bu ayarla fiyatlar</div>
            <button
              className={`model-item ${forced ? "" : "is-on"}`}
              onClick={() => {
                setRect(null);
                onPick(undefined);
              }}
            >
              <span className="model-name">Otomatik: en ucuzu</span>
            </button>
            {rows.map((r) => (
              <button key={r.provider} className={`model-item ${forced === r.provider ? "is-on" : ""}`} title={r.reason ?? r.note ?? r.topup} disabled={!r.est} onClick={() => choose(r)}>
                <span className="model-name">
                  {r.label}
                  <em>{r.reason ?? (r.badKey ? "anahtar geçersiz" : !r.connected ? "bağlı değil" : r.balanceUsd != null ? `bakiye ${usdText(r.balanceUsd)}` : "bağlı")}</em>
                </span>
                <span className="model-price">{r.est ? costText(r.est, r.quota) : "—"}</span>
              </button>
            ))}
            <div className="menu-note">Bağlı olmayana tıkla: yükleme sayfası kopyalanır. APIPod Saver resmi sürüm değil, kendiliğinden seçilmez.</div>
          </div>,
          document.body,
        )}
    </>
  );
}

/* ---------- Model menüsü: öncüler en üstte, bütün API modelleri "Daha fazla gör" ile ---------- */

const PAGE = 40;

function ModelPicker({ card, current, linked = [], onPick }: { card: string; current?: ModelDef; /** Karta bağlı video / ses */ linked?: ("video" | "audio")[]; onPick: (m: ModelDef, provider?: string) => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [q, setQ] = useState("");
  const [from, setFrom] = useState<string>();
  /** Kaç sayfa katalog modeli açık; 0: sadece öncüler */
  const [pages, setPages] = useState(0);
  /** Sadece karta bağlı videoyu / sesi alabilen modeller */
  const [fits, setFits] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!rect) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setRect(null);
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [rect]);

  const [, rerender] = useState(0);
  const pins = pinnedIds();
  const row = (models: Model[], name?: string) => {
    const pinnedId = models.find((m) => pins.includes(m.id))?.id;
    return (
      <ModelRow
        key={models[0].id}
        name={name}
        models={models}
        on={models.some((m) => m.id === current?.id)}
        pinned={!!pinnedId}
        onPin={() => {
          togglePin(pinnedId ?? models[0].id);
          rerender((n) => n + 1);
        }}
        onPick={(m, provider) => {
          onPick(m, provider);
          setRect(null);
        }}
      />
    );
  };
  const menu = () => {
    // Models that need an input this card cannot send yet are hidden, not shown greyed out.
    const usable = (list: Model[]) => list.filter((m) => !m.needs);
    const takes = fits ? linked : undefined;
    const all = usable(searchCatalog({ card, takes }));
    const providers = [...new Set(all.map((m) => m.provider))];
    const list = q.trim() || from ? usable(searchCatalog({ card, provider: from, q, takes })) : all;
    // "Hepsi": one row per model with all its providers inside. A provider chip: that provider's own list.
    const more = from ? list.map((m) => [m]) : groupByModel(list);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const keep = (m: Model, name?: string) => (!takes || takes.every((k) => takesMedia(m, k))) && words.every((w) => `${name ?? ""} ${m.label} ${m.vendor}`.toLowerCase().includes(w));
    const groups = groupedModels(card)
      .map((g) => ({ ...g, rows: g.rows.map((r) => ({ ...r, models: r.models.filter((m) => keep(m, r.name)) })).filter((r) => r.models.length) }))
      .filter((g) => g.rows.length);
    const shown = Math.max(pages, q.trim() || fits ? 1 : 0) * PAGE;
    return (
      <div
        className="model-menu chrome-panel nowheel"
        ref={ref}
        style={{ left: Math.max(12, Math.min(rect!.left, window.innerWidth - 332)), top: Math.max(12, Math.min(rect!.bottom + 8, window.innerHeight - 480)), width: 320, maxHeight: 460 }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="model-search">
        <input
          className="ask-input"
          placeholder="Model ara…"
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") setRect(null);
          }}
        />
        {linked.length > 0 && (
          <button className={`gen-chip model-fits ${fits ? "is-on" : ""}`} onClick={() => setFits(!fits)}>
            Sadece bağlı {linked.map((k) => (k === "video" ? "videoyu" : "sesi")).join(" ve ")} alanlar
          </button>
        )}
        </div>
        {groups.map((g) => (
          <div key={g.label}>
            <div className="add-group">{g.label}</div>
            {g.rows.map((r) => row(r.models, r.name))}
          </div>
        ))}
        {shown > 0 && more.length + (from ? 1 : 0) > 0 && (
          <div>
            <div className="add-group">Bütün modeller · {more.length}{from ? ` · ${providerLabel(from)}` : ""}</div>
            <div className="model-from">
              {[undefined, ...providers].map((p) => (
                <button key={p ?? "*"} className={`gen-chip ${from === p ? "is-on" : ""}`} onClick={() => setFrom(p)}>
                  {p ? providerLabel(p) : "Hepsi"}
                </button>
              ))}
            </div>
            {more.slice(0, shown).map((ms) => row(ms))}
          </div>
        )}
        {!groups.length && !more.length && <div className="menu-note">Bu adla model yok.</div>}
        {more.length > shown && (
          <button className="chrome-btn prop-btn model-more" onClick={() => setPages(Math.max(pages, q.trim() || fits ? 1 : 0) + 1)}>
            <ChevronDown size={13} /> Daha fazla gör ({more.length - shown})
          </button>
        )}
        <div className="menu-note">Sağda: şu an kullanılacak en ucuz firma. "N firma" ile bütün firmaları aç, birine tıklayıp onunla kullan. Varsayılan ayarla; ≈ yaklaşık, + başlangıç fiyatı.</div>
      </div>
    );
  };

  return (
    <>
      <button
        className="model-pill nodrag"
        onClick={(e) => {
          setPages(0);
          setQ("");
          setFrom(undefined);
          setFits(linked.length > 0);
          setRect(rect ? null : e.currentTarget.getBoundingClientRect());
        }}
        title="Model seç"
      >
        {current?.label ?? "Model seç"}
        <ChevronDown size={12} className="no-chrome" />
      </button>
      {rect && createPortal(menu(), document.body)}
    </>
  );
}

/** One way to buy a model: which model entry, at which provider, at what unit price. */
type Choice = { m: Model; r: OfferRow; unitCredits: number; text: string };

/** Every provider price for a group of entries of the same model, cheapest first. */
function choicesOf(models: Model[]): Choice[] {
  const out: Choice[] = [];
  for (const m of models) {
    const params = paramsWithDefaults(m, undefined);
    for (const r of rankOffers(m, params, { prompt: "x", ...sampleInputs(m), transparent: false, count: 1 })) {
      if (!r.est || r.reason) continue;
      const per = m.price.per === "second" && !r.est.unknown;
      const secs = per ? Number(params[m.price.durationKey ?? "duration"]) || 5 : 1;
      const unit = per ? "/sn" : m.price.per === "1kchar" ? "/1k" : "";
      out.push({ m, r, unitCredits: r.est.credits / secs, text: costText({ ...r.est, credits: r.est.credits / secs }, r.quota) + unit });
    }
  }
  return out.sort((a, b) => a.unitCredits - b.unitCredits);
}

/** The one that would be used: cheapest connected with enough balance, else cheapest connected, else cheapest. */
const bestChoice = (cs: Choice[]) =>
  cs.find((c) => c.r.connected && !c.r.manual && c.r.enough) ?? cs.find((c) => c.r.connected && !c.r.manual) ?? cs[0];

/**
 * One row per model. Price on the right is the cheapest usable provider; the providers
 * themselves stay folded behind the "N firma" button.
 */
function ModelRow({ name, models, on, pinned, onPin, onPick }: { name?: string; models: Model[]; on: boolean; pinned: boolean; onPin: () => void; onPick: (m: Model, provider?: string) => void }) {
  const [open, setOpen] = useState(false);
  const cs = choicesOf(models);
  const best = bestChoice(cs);
  const m = best?.m ?? models[0];
  const firms = new Set(cs.map((c) => c.r.provider)).size;
  // A provider that sells several variants (text/image/reference) shows which one each price is for.
  const twice = (p: string) => cs.filter((c) => c.r.provider === p).length > 1;
  return (
    <button className={`model-item ${on ? "is-on" : ""}`} disabled={!!m.needs} title={m.needs ? `Bu model ${m.needs} istiyor; kart bunu henüz gönderemiyor.` : m.model} onClick={() => onPick(m)}>
      <span className="model-name">
        {name ?? models[0].label}
        <em>{m.vendor}</em>
        {/* A span, not a button: buttons cannot nest inside the row button. */}
        <span
          role="button"
          tabIndex={-1}
          className={`model-pin ${pinned ? "is-on" : ""}`}
          title={pinned ? "Sabitlemeyi kaldır" : "En üste sabitle"}
          onClick={(e) => {
            e.stopPropagation();
            onPin();
          }}
        >
          <Pin size={11} />
        </span>
      </span>
      <span className="model-caps">
        {m.needs ? <i>{m.needs} ister</i> : m.caps.slice(0, 3).map((c) => <i key={c}>{CAP_LABEL[c] ?? c}</i>)}
      </span>
      <span className="model-price">
        {best ? best.text : "—"}
        {best && <small>{best.r.label}</small>}
      </span>
      {firms > 1 && (
        <span
          role="button"
          tabIndex={-1}
          className={`model-firms ${open ? "is-on" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
          }}
        >
          {firms} firma <ChevronDown size={10} />
        </span>
      )}
      {open && (
        <span className="model-offers">
          {cs.map((c) => (
            <span
              key={c.m.id + c.r.provider}
              role="button"
              tabIndex={-1}
              className={`model-offer ${c === best ? "is-best" : !c.r.connected ? "is-off" : ""}`}
              title={!c.r.connected ? "Bağlı değil" : c.r.enough ? "Bu firmayla kullan" : "Bakiye yetmiyor"}
              onClick={(e) => {
                e.stopPropagation();
                // Featured models are one entry sold by many providers: pin the provider.
                // Catalog entries belong to one provider already.
                onPick(c.m, c.m.id.includes(":") ? undefined : c.r.provider);
              }}
            >
              <span>
                {c.r.label}
                {twice(c.r.provider) && <small> · {c.m.label}</small>}
              </span>
              <span>{c.text}</span>
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
