/** Yönlendirme kartı: en ucuz sağlayıcıda para yoksa ödeme sayfasına götürür. Ödemeyi kullanıcı kendisi yapar. */
import { invoke } from "@tauri-apps/api/core";
import { ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { manifests, usdText } from "../providers/registry";
import { answerFunds, openTopup, useFunds, type FundsCard } from "../store/funds";
import { toast } from "./Toast";

export function TopupCard() {
  const c = useFunds((s) => s.card);
  // Her yeni kart kendi durumuyla başlar.
  return c ? <Card key={`${c.provider}-${c.kind}-${c.again}`} c={c} /> : null;
}

function Card({ c }: { c: FundsCard }) {
  const [opened, setOpened] = useState(c.again);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const m = manifests().find((x) => x.provider === c.provider);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && answerFunds(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, []);

  const open = async () => {
    try {
      await openTopup(c.provider);
      setOpened(true);
    } catch (e) {
      toast(`Sayfa açılamadı: ${e}. Adres: ${m?.topup}`);
    }
  };
  const go = async () => {
    setBusy(true);
    try {
      if (c.kind === "nokey") await invoke("set_key", { name: m!.protocol.key_env, value: key });
      answerFunds("retry");
    } catch (e) {
      toast(String(e));
      setBusy(false);
    }
  };

  const low = c.kind === "low";
  return (
    <div className="confirm-wrap" onKeyDown={(e) => e.stopPropagation()}>
      <div className="confirm chrome-panel topup-card">
        <div className="title-font confirm-title">{low ? "BAKİYE YETMİYOR" : c.badKey ? "ANAHTAR GEÇERSİZ" : "ÖNCE KREDİ YÜKLE"}</div>
        <div className="serif-font confirm-sub">
          {c.what} için en ucuzu {c.label}
          {c.by ? ` · ${c.by}` : ""}
        </div>
        <div className="confirm-grid">
          <span>Bu iş</span>
          <b>
            {c.exact ? "" : "≈ "}
            {usdText(c.needUsd)}
          </b>
          {low && (
            <>
              <span>Bakiye</span>
              <b className="is-low">{c.balanceUsd == null ? "kredi bitti" : usdText(c.balanceUsd)}</b>
            </>
          )}
          {low && c.balanceUsd != null && (
            <>
              <span>Eksik</span>
              <b>{usdText(Math.max(0.01, c.needUsd - c.balanceUsd))}</b>
            </>
          )}
        </div>
        {!low && (
          <input
            type="password"
            className="ask-input"
            autoComplete="off"
            placeholder={m?.keyHint ?? `${c.label} anahtarını yapıştır`}
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        )}
        <div className="menu-note">
          {c.again
            ? low
              ? "Bakiye hâlâ yetmiyor. Ödemenin hesaba geçmesi birkaç dakika sürebilir."
              : "Anahtar kabul edilmedi ya da bakiye yok. Kontrol edip tekrar dene."
            : low
              ? "Ödemeyi tarayıcıda sen yaparsın. Bitince buraya dön, üretim kaldığı yerden devam eder."
              : "Sayfada kredi yükle, API anahtarını kopyala ve buraya yapıştır."}
        </div>
        <div className="confirm-actions topup-actions">
          <button className="chrome-btn" onClick={() => answerFunds(null)}>
            Vazgeç
          </button>
          {c.alt && (
            <button className="chrome-btn" onClick={() => answerFunds("alt")}>
              {c.alt.label} ile üret · {usdText(c.alt.usd)}
            </button>
          )}
          <button className={`chrome-btn ${opened ? "" : "is-primary"}`} onClick={() => void open()}>
            <ExternalLink size={13} /> Ödeme sayfasını aç
          </button>
          {(opened || !low) && (
            <button className={`chrome-btn ${opened ? "is-primary" : ""}`} disabled={busy || (!low && !key.trim())} onClick={() => void go()}>
              {busy ? "Bakılıyor…" : low ? "Yükledim, devam et" : "Kaydet, devam et"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
