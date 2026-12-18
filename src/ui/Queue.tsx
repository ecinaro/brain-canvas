import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { creditsToUsd } from "../providers/registry";
import { cancelJob, isActive, refreshCredits, setConcurrency, STEP_LABEL, submit, useJobs } from "../store/jobs";
import { ChromeStar } from "./ChromeDefs";
import "./queue.css";

/** Sağ üst: kredi bakiyesi. Üzerine gelince sağlayıcı bazında döküm. */
export function Credits() {
  const credits = useJobs((s) => s.credits);
  const err = useJobs((s) => s.creditsError);
  return (
    <button className="credit has-tip credit-btn" onClick={() => void refreshCredits()}>
      <ChromeStar size={15} />
      <span>{credits == null ? "—" : credits.toLocaleString("tr-TR", { maximumFractionDigits: 1 })}</span>
      <span className="tip">
        {err ? err : credits == null ? "Kie AI bakiyesi" : `Kie AI · ${credits} kredi ≈ $${creditsToUsd(credits).toFixed(2)}`}
        <kbd>tıkla: yenile</kbd>
      </span>
    </button>
  );
}

/** İş sayacı: "2 çalışıyor · 3 bekliyor"; tıklayınca liste ve iptal. */
export function QueueCounter() {
  const jobs = useJobs(useShallow((s) => Object.values(s.jobs)));
  const concurrency = useJobs((s) => s.concurrency);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [, tick] = useState(0);
  const running = jobs.filter((j) => isActive(j.step) && j.step !== "queued");
  const waiting = jobs.filter((j) => j.step === "queued");

  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => tick((x) => x + 1), 1000);
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("pointerdown", close);
    };
  }, [open]);

  if (!jobs.length && !open) return null;

  return (
    <div className="queue" ref={ref}>
      <button className={`queue-btn ${running.length ? "is-busy" : ""}`} onClick={() => setOpen(!open)}>
        {running.length > 0 && <span className="queue-pulse" />}
        {running.length} çalışıyor
        {waiting.length > 0 && ` · ${waiting.length} bekliyor`}
      </button>
      {open && (
        <div className="queue-list chrome-panel">
          <div className="menu-title title-font">İŞLER</div>
          {jobs.length === 0 && <div className="queue-empty serif-font">Şu an iş yok</div>}
          {jobs.map((j) => {
            const secs = Math.floor((Date.now() - j.startedAt) / 1000);
            return (
              <div key={j.id} className={`queue-row step-${j.step}`}>
                <span className="queue-model">{j.label || "Üretim"}</span>
                <span className="queue-step">{j.message && j.step === "error" ? "Hata" : STEP_LABEL[j.step]}</span>
                <span className="queue-time">
                  {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
                </span>
                {j.step === "queued" ? (
                  <button className="chrome-btn prop-btn" title="İptal" onClick={() => cancelJob(j.id)}>
                    <X size={12} />
                  </button>
                ) : (
                  <span className="queue-gap" />
                )}
              </div>
            );
          })}
          <div className="menu-row queue-limit">
            <span>Aynı anda</span>
            <div className="segmented">
              {[1, 2, 3, 5].map((n) => (
                <button key={n} className={`chrome-btn prop-btn ${concurrency === n ? "is-active" : ""}`} onClick={() => setConcurrency(n)}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="menu-note">Gönderilmiş iş iptal edilemez; Kie AI'de tamamlanır.</div>
        </div>
      )}
    </div>
  );
}

/** Toplu üretimden önce tek onay kartı: iş sayısı, model, toplam tahmin, kalan bakiye. */
/** Onay kartının kararı: onaylanırsa işler gönderilir; isteyen ajan sonucu öğrenir. */
function decide(ok: boolean) {
  const c = useJobs.getState().confirm;
  if (!c) return;
  c.resolve?.(ok);
  if (ok) void submit(c.specs);
  else useJobs.setState({ confirm: null });
}

export function ConfirmCard() {
  const c = useJobs((s) => s.confirm);
  const credits = useJobs((s) => s.credits);
  useEffect(() => {
    if (!c) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") decide(false);
      if (e.key === "Enter") decide(true);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [c]);
  if (!c) return null;
  const after = credits != null ? credits - c.total : null;
  return (
    <div className="confirm-wrap">
      <div className="confirm chrome-panel">
        <div className="title-font confirm-title">{c.by ? "AJAN ÜRETİM İSTİYOR" : "TOPLU ÜRETİM"}</div>
        <div className="serif-font confirm-sub">
          {c.cardTitle}
          {c.by ? ` · ${c.by}` : ""}
        </div>
        <div className="confirm-grid">
          <span>İş</span>
          <b>{c.specs.length}</b>
          <span>Model</span>
          <b>{c.model}</b>
          <span>Toplam</span>
          <b>
            {c.exact ? "" : "≈ "}
            {c.total} kredi <em>(≈ ${creditsToUsd(c.total).toFixed(2)})</em>
          </b>
          <span>Bakiye</span>
          <b className={after != null && after < 0 ? "is-low" : ""}>
            {credits == null ? "bilinmiyor" : `${credits} → ${Math.round((after ?? 0) * 10) / 10}`}
          </b>
        </div>
        <div className="confirm-actions">
          <button className="chrome-btn" onClick={() => decide(false)}>
            Vazgeç
          </button>
          <button className="chrome-btn is-primary" onClick={() => decide(true)}>
            Onayla
          </button>
        </div>
      </div>
    </div>
  );
}
