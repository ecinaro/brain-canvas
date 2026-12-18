import { type NodeProps } from "@xyflow/react";
import { ChevronDown, Download, Info, Minus, Plus, Sparkles, SquareArrowOutUpRight, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { assetUrl } from "../lib/backend";
import { exportMedia } from "../lib/export";
import { creditsToUsd, defaultModel, getModel, groupedModels, paramsWithDefaults } from "../providers/registry";
import type { ModelDef, ParamValue } from "../providers/types";
import { useCanvas } from "../store/canvasStore";
import { isActive, prepare, runCard, STEP_LABEL, STEP_ORDER, useJobs, type JobView } from "../store/jobs";
import type { CardNode } from "../store/types";
import { ChromeStar } from "../ui/ChromeDefs";
import { CARD_SPECS, PORT_LABEL, type CardKind, type GenResult, type Kunye } from "./cardTypes";
import { CardShell } from "./CardShell";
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
  const model = getModel(data.model) ?? defaultModel(kind);
  const update = useCanvas((s) => s.updateData);
  // Bağlı kartlar değişince tahmin de değişsin.
  useCanvas((s) => s.edges.filter((e) => e.target === id).length);
  useCanvas((s) => s.nodes);

  // Seçici her seferinde yeni dizi döndürdüğü için sığ karşılaştırma şart (yoksa sonsuz yeniden çizim).
  const jobs = useJobs(useShallow((s) => Object.values(s.jobs).filter((j) => j.cardId === id)));
  const error = useJobs((s) => s.cardErrors[id]);
  const active = jobs.filter((j) => isActive(j.step));
  useTick(active.length > 0);

  if (!model) {
    return (
      <CardShell props={props} minW={240} minH={160}>
        <div className="gen-empty serif-font">Bu kart türü için model Aşama 2'de bağlanacak.</div>
      </CardShell>
    );
  }

  const params = paramsWithDefaults(model, data.params);
  const p = prepare(props as unknown as CardNode);
  const results = data.results ?? [];
  const sel = Math.min(data.sel ?? 0, Math.max(results.length - 1, 0));
  const lead = leadJob(active);

  const setParam = (key: string, v: ParamValue) => update(id, { params: { ...data.params, [key]: v } });

  return (
    <CardShell props={props} minW={280} minH={300} running={active.length > 0} badge={<ModelPicker card={kind} current={model} onPick={(m) => update(id, { model: m.id, params: {} })} />}>
      <div className="gen-preview">
        {results[sel] ? (
          <ResultView r={results[sel]} />
        ) : (
          <div className="gen-empty">
            <ChromeStar size={26} />
            <span className="serif-font">{spec.output === "audio" ? "Ses burada belirecek" : "Sonuç burada belirecek"}</span>
          </div>
        )}
        {results[sel] && <ResultActions r={results[sel]} cardId={id} />}
        {lead && <RunOverlay job={lead} count={active.length} />}
        {!lead && error && (
          <div className="gen-error nodrag">
            <span>{error}</span>
            <button className="chrome-btn prop-btn" onClick={() => runCard(id)}>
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

      <textarea
        className="nodrag nowheel gen-prompt"
        placeholder={
          model.promptField === null
            ? "Bu model prompt almıyor; bir görsel bağla."
            : p?.g.texts.length
              ? "Ek talimat (bağlı prompt'a eklenir)"
              : model.card === "voiceGen"
                ? "Seslendirilecek metin…"
                : "Prompt yaz ya da bir Prompt kartı bağla…"
        }
        disabled={model.promptField === null}
        value={data.text ?? ""}
        onFocus={() => useCanvas.getState().commit()}
        onChange={(e) => update(id, { text: e.target.value }, { commit: false })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) runCard(id);
        }}
      />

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
        <span
          className="card-meta gen-cost"
          title={
            p
              ? `${p.est.exact ? "Kie fiyat sayfasına göre" : "Yaklaşık"} · ≈ $${creditsToUsd(p.est.credits).toFixed(3)}\n` +
                `${spec.inputs.map((t) => PORT_LABEL[t]).join(" + ")} girdisi · ${p.g.sources.length} bağlı kart`
              : ""
          }
        >
          {p ? `${p.est.exact ? "" : "≈ "}${p.est.credits} kredi` : ""}
        </span>
        <button className="chrome-btn is-primary gen-run nodrag" onClick={() => runCard(id)} title="Üret (Ctrl + Enter)">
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
        value={`${k.credits != null ? `${k.credits} kredi` : "—"}${k.estimate != null ? ` (tahmin ${k.estimate})` : ""}`}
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
      <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {def.options?.map((o) => (
          <option key={String(o)} value={String(o)}>
            {String(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ---------- Model menüsü: öncüler en üstte ---------- */

function ModelPicker({ card, current, onPick }: { card: string; current: ModelDef; onPick: (m: ModelDef) => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!rect) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setRect(null);
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [rect]);

  return (
    <>
      <button
        className="model-pill nodrag"
        onClick={(e) => setRect(rect ? null : e.currentTarget.getBoundingClientRect())}
        title="Model seç"
      >
        {current.label}
        <ChevronDown size={12} className="no-chrome" />
      </button>
      {rect &&
        createPortal(
          <div
            className="model-menu chrome-panel"
            ref={ref}
            style={{ left: Math.min(rect.left, window.innerWidth - 300), top: Math.min(rect.bottom + 8, window.innerHeight - 420) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {groupedModels(card).map((g) => (
              <div key={g.label}>
                <div className="add-group">{g.label}</div>
                {g.items.map((m) => {
                  const est = Math.round(m.price.base * 10) / 10;
                  return (
                    <button
                      key={m.id}
                      className={`model-item ${m.id === current.id ? "is-on" : ""}`}
                      onClick={() => {
                        onPick(m);
                        setRect(null);
                      }}
                    >
                      <span className="model-name">
                        {m.label}
                        <em>{m.vendor}</em>
                      </span>
                      <span className="model-caps">
                        {m.caps.slice(0, 3).map((c) => (
                          <i key={c}>{CAP_LABEL[c] ?? c}</i>
                        ))}
                      </span>
                      <span className="model-price">
                        {m.price.exact ? "" : "≈"}
                        {est}
                        {m.price.per === "second" ? "/sn" : m.price.per === "1kchar" ? "/1k" : ""}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
            <div className="menu-note">Fiyatlar Kie kredisi (1 kredi ≈ 0,005 $). ≈ işaretliler yaklaşık.</div>
          </div>,
          document.body,
        )}
    </>
  );
}
