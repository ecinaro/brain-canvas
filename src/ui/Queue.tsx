import { ExternalLink, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useProviders } from "../providers/providerStore";
import { creditsToUsd, manifests, providerLabel, usdText } from "../providers/registry";
import { cancelJob, isActive, refreshCredits, setConcurrency, STEP_LABEL, submit, useJobs } from "../store/jobs";
import { openTopup } from "../store/funds";
import { spending, type Spending } from "../store/spending";
import { ChromeStar } from "./ChromeDefs";
import { toast } from "./Toast";
import "./queue.css";

/**
 * Sağ üst: bağlı sağlayıcılardaki toplam para. Üzerine gelince ya da tıklayınca aşağı doğru kart açılır;
 * bir sağlayıcıya tıklayınca para yükleme sayfası açılır.
 */
export function Credits() {
  const states = useProviders((s) => s.states);
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = pinned || hover;

  useEffect(() => {
    if (!pinned) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setPinned(false);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close);
    };
  }, [pinned]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // Fare düğmeden karta geçerken aradaki boşlukta kapanmasın.
  const over = (on: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHover(on), on ? 80 : 220);
  };
  const refresh = async () => {
    setBusy(true);
    await refreshCredits();
    setBusy(false);
  };

  // Aynı anahtarı (aynı hesabı) kullanan sağlayıcılar tek satır; para iki kez sayılmaz.
  const rows = manifests()
    .filter((m, i, all) => all.findIndex((x) => x.protocol.key_env === m.protocol.key_env) === i)
    .map((m) => ({ id: m.provider, label: m.label, st: states?.[m.provider] }));
  const on = rows.filter((r) => r.st?.connected);
  const off = rows.filter((r) => !r.st?.connected);
  const known = on.filter((r) => r.st!.balance_usd != null);
  const total = known.reduce((s, r) => s + r.st!.balance_usd!, 0);
  const go = (id: string) => void openTopup(id).catch((e) => toast(`Sayfa açılamadı: ${e}`));

  return (
    <div className="credit-wrap" ref={ref} onMouseEnter={() => over(true)} onMouseLeave={() => over(false)}>
      <button className="credit credit-btn" aria-expanded={open} onClick={() => setPinned(!pinned)}>
        <ChromeStar size={15} />
        <span>{known.length ? usdText(total) : "—"}</span>
      </button>
      {open && (
        <div className="credit-card chrome-panel">
          <div className="credit-head">
            <span className="title-font">BAKİYELER</span>
            <b>{known.length ? usdText(total) : "—"}</b>
          </div>
          {on.map((r) => (
            <button key={r.id} className="credit-row" onClick={() => go(r.id)} title={`${r.label} para yükleme sayfasını aç`}>
              <span>{r.label}</span>
              {r.st!.balance_usd != null ? (
                <b className={r.st!.balance_usd < 0.5 ? "is-low" : ""}>{usdText(r.st!.balance_usd)}</b>
              ) : (
                <em title={r.st!.error ?? undefined}>{r.st!.note ?? (r.st!.error ? "okunamadı" : "sitesinde gör")}</em>
              )}
              <ExternalLink size={12} />
            </button>
          ))}
          {off.length > 0 && <div className="credit-sub">Bağlı değil</div>}
          {off.map((r) => (
            <button key={r.id} className="credit-row is-off" onClick={() => go(r.id)} title={`${r.label} para yükleme sayfasını aç`}>
              <span>{r.label}</span>
              <em>{r.st?.error ? "anahtar geçersiz" : "anahtar yok"}</em>
              <ExternalLink size={12} />
            </button>
          ))}
          <SpendingRows />
          <div className="credit-foot">
            <span>Tıkla: para yükleme sayfası</span>
            <button className="chrome-btn prop-btn" disabled={busy} onClick={() => void refresh()}>
              {busy ? "…" : "Yenile"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Bakiye kartının altı: bugün ve bu ay ne kadar, nereye gitti. Kart her açıldığında okunur. */
function SpendingRows() {
  const [s, setS] = useState<Spending | null>(null);
  // Kart açıkken biten iş toplamı değiştirir.
  const finished = useJobs((x) => Object.values(x.jobs).filter((j) => j.step === "done").length);
  useEffect(() => {
    let alive = true;
    spending()
      .then((v) => alive && setS(v))
      .catch((e) => console.error("Harcama okunamadı", e));
    return () => {
      alive = false;
    };
  }, [finished]);
  if (!s) return null;
  const notes = [s.estimated && `${s.estimated} işin tutarı tahmini`, s.unknown && `${s.unknown} işin tutarı bilinmiyor, toplama girmedi`].filter(Boolean);
  return (
    <div className="spend" title="Bu uygulamada üretilenlerin tutarı. Başarısız işler ve uygulama dışındaki harcamalar dahil değil.">
      <div className="credit-head">
        <span className="title-font">HARCAMA</span>
      </div>
      <div className="spend-row spend-top">
        <span />
        <em>Bugün</em>
        <em>Bu ay</em>
      </div>
      {s.rows.map((r) => (
        <div key={r.provider} className="spend-row">
          <span>{providerLabel(r.provider)}</span>
          {r.provider === "elevenlabs" ? (
            <em className="spend-quota">{r.jobs} iş, kotandan</em>
          ) : (
            <>
              <b>{usdText(r.today)}</b>
              <b>{usdText(r.month)}</b>
            </>
          )}
        </div>
      ))}
      <div className="spend-row spend-total">
        <span>Toplam</span>
        <b>{usdText(s.today)}</b>
        <b>{usdText(s.month)}</b>
      </div>
      {notes.length > 0 && <div className="spend-note">{notes.join(" · ")}</div>}
    </div>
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
          <div className="menu-note">Gönderilmiş iş iptal edilemez; sağlayıcıda tamamlanır.</div>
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
  useJobs.setState({ confirm: null });
  c.resolve?.(ok);
  if (ok && c.specs.length) void submit(c.specs);
}

export function ConfirmCard() {
  const c = useJobs((s) => s.confirm);
  const states = useProviders((s) => s.states);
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
  const usd = creditsToUsd(c.total);
  const balance = c.providers.length === 1 ? (states?.[c.providers[0]]?.balance_usd ?? null) : null;
  const after = balance != null ? balance - usd : null;
  return (
    <div className="confirm-wrap">
      <div className="confirm chrome-panel">
        <div className="title-font confirm-title">{c.by ? "AJAN ÜRETİM İSTİYOR" : c.steps ? "ZİNCİR" : c.specs.length > 1 ? "TOPLU ÜRETİM" : "FİYAT BELİRSİZ"}</div>
        <div className="serif-font confirm-sub">
          {c.cardTitle}
          {c.by ? ` · ${c.by}` : ""}
        </div>
        {c.steps && (
          <ol className="confirm-steps">
            {c.steps.map((s, i) => (
              <li key={i}>
                <span>
                  {s.title} <em>{s.model}</em>
                </span>
                <b>{s.price}</b>
              </li>
            ))}
          </ol>
        )}
        <div className="confirm-grid">
          {!c.steps && (
            <>
              <span>İş</span>
              <b>{c.specs.length}</b>
              <span>Model</span>
              <b>{c.model}</b>
            </>
          )}
          <span>Sağlayıcı</span>
          <b>{c.providers.map(providerLabel).join(", ")}</b>
          <span>Toplam</span>
          <b>
            {c.exact || c.unknown ? "" : "≈ "}
            {c.source ? `kaynak videonun ya da sesin süresine göre değişir (${c.source})` : c.unknown ? `belirsiz${c.total ? ` (${usdText(usd)} ve üstü)` : ""}: sağlayıcı tek fiyat yazmıyor` : c.total === 0 ? "kotandan (dolar harcamaz)" : usdText(usd)}
          </b>
          <span>Bakiye</span>
          <b className={after != null && after < 0 ? "is-low" : ""}>
            {balance == null ? "bilinmiyor" : `${usdText(balance)} → ${after! < 0 ? "yetmiyor" : usdText(after!)}`}
          </b>
        </div>
        {c.cheaper && (
          <button className="cheaper-row" title="Ödeme sayfasını aç" onClick={() => void openTopup(c.cheaper!.provider)}>
            {c.cheaper.label} {usdText(c.cheaper.usd)}: %{Math.round((1 - c.cheaper.usd / usd) * 100)} daha ucuz, bağlı değil. <u>Sayfasını aç</u>
          </button>
        )}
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
