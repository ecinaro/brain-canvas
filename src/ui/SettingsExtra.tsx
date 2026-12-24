/** Ayarlar menüsünün Aşama 3 satırları: dil, yedek, güncelleme, kurulum. */
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { setLang, useLang } from "../i18n/i18n";
import { isDesktop } from "../lib/backend";
import { ask } from "./Ask";
import { toast } from "./Toast";

export function LanguageRow() {
  const lang = useLang((s) => s.lang);
  return (
    <div className="menu-row">
      <span>Dil</span>
      <div className="segmented">
        <button className={`chrome-btn prop-btn ${lang === "tr" ? "is-active" : ""}`} onClick={() => setLang("tr")}>
          TR
        </button>
        <button className={`chrome-btn prop-btn ${lang === "en" ? "is-active" : ""}`} onClick={() => setLang("en")}>
          EN
        </button>
      </div>
    </div>
  );
}

/* ---------- Yedek ---------- */

type BackupInfo = { name: string; path: string; files: number; bytes: number };
type BackupStatus = { backup_dir: string | null; last_backup: string | null; due: boolean; backups: BackupInfo[] };

const fmtDate = (s: string | null) => (s ? s.replace("T", " ").slice(0, 16) : "hiç");

export function BackupRow() {
  const [st, setSt] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState(false);
  const load = () => void invoke<BackupStatus>("backup_status").then(setSt).catch(() => {});
  useEffect(load, []);

  const pick = async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false, title: "Yedek klasörü seç (harici disk ya da bulut klasörü)" });
    if (typeof r !== "string") return;
    await invoke("set_backup_dir", { path: r });
    load();
  };
  const now = async () => {
    setBusy(true);
    try {
      const info = await invoke<BackupInfo>("backup_now", { full: !st?.backups.length });
      toast(`Yedek alındı: ${info.files} dosya + veritabanı.`);
      load();
    } catch (e) {
      toast(`Yedek alınamadı: ${e}`);
    } finally {
      setBusy(false);
    }
  };
  const restore = async (b: BackupInfo) => {
    const ok = await ask(
      "GERİ YÜKLENSİN Mİ?",
      `${b.name} yedeğine dönülür. Şu anki veritabanı silinmez, yanına "canvas.geri-yukleme-oncesi" adıyla saklanır. Eksik dosyalar geri kopyalanır.`,
      "Geri yükle",
    );
    if (!ok) return;
    try {
      const n = await invoke<number>("restore_backup", { path: b.path });
      toast(`Geri yüklendi (${n} dosya). Uygulama yenileniyor…`);
      window.setTimeout(() => location.reload(), 1200);
    } catch (e) {
      toast(`Geri yüklenemedi: ${e}`);
    }
  };

  return (
    <div className="menu-row column">
      <span>Haftalık yedek</span>
      {st?.backup_dir ? (
        <>
          <code className="path">{st.backup_dir}</code>
          <div className="menu-note">Son yedek: {fmtDate(st.last_backup)} · son 8 yedek tutulur</div>
          <div className="segmented">
            <button className="chrome-btn prop-btn" disabled={busy} onClick={() => void now()}>
              {busy ? "…" : "Şimdi yedekle"}
            </button>
            <button className={`chrome-btn prop-btn ${list ? "is-active" : ""}`} onClick={() => setList(!list)} disabled={!st.backups.length}>
              Geri yükle
            </button>
            <button className="chrome-btn prop-btn" onClick={() => void pick()}>
              Klasör
            </button>
          </div>
          {list && (
            <div className="backup-list">
              {st.backups.map((b) => (
                <button key={b.path} className="menu-item" onClick={() => void restore(b)}>
                  <span>{b.name.replace("_", " ")}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <button className="chrome-btn prop-btn" onClick={() => void pick()}>
          Yedek klasörü seç
        </button>
      )}
    </div>
  );
}

/* ---------- Güncelleme ---------- */

type UpdState = { available: string | null; checking: boolean; done: boolean };
export const useUpdate = create<UpdState>(() => ({ available: null, checking: false, done: false }));

/** Açılışta ve istendiğinde GitHub Releases'ta yeni sürüm var mı bakar. */
export async function checkUpdate(manual = false) {
  if (!isDesktop) return;
  useUpdate.setState({ checking: true });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const u = await check();
    useUpdate.setState({ available: u?.version ?? null, done: true });
    if (u) toast(`Yeni sürüm var: ${u.version}. Ayarlar → Güncelleme.`);
    else if (manual) toast("Güncel sürümü kullanıyorsun.");
  } catch (e) {
    if (manual) toast(`Güncelleme denetlenemedi: ${e}`);
  } finally {
    useUpdate.setState({ checking: false });
  }
}

async function installUpdate() {
  const { check } = await import("@tauri-apps/plugin-updater");
  const { relaunch } = await import("@tauri-apps/plugin-process");
  const u = await check();
  if (!u) return;
  toast(`${u.version} indiriliyor…`);
  await u.downloadAndInstall();
  await relaunch();
}

export function UpdateRow() {
  const { available, checking } = useUpdate();
  return (
    <div className="menu-row">
      <span>Güncelleme</span>
      {available ? (
        <button className="chrome-btn prop-btn is-primary" onClick={() => void installUpdate().catch((e) => toast(String(e)))}>
          {available} kur
        </button>
      ) : (
        <button className="chrome-btn prop-btn" disabled={checking} onClick={() => void checkUpdate(true)}>
          {checking ? "…" : "Güncellemeleri denetle"}
        </button>
      )}
    </div>
  );
}

/* ---------- Kurulum ---------- */

export const useSetupWizard = create<{ open: boolean; step: number }>(() => ({
  step: 0,
  open: false,
}));

/**
 * Uygulamayı ilk kez kuran kişiye kurulumu bir kez gösterir. Gösterildiği an kaydedilir:
 * pencere yarıda kapatılsa da bir daha kendiliğinden çıkmaz, Ayarlar'dan açılır.
 */
export function firstSetup(done: boolean) {
  if (!isDesktop || done || localStorage.getItem("braincanvas:setup-done")) return;
  useSetupWizard.setState({ open: true, step: 0 });
  void invoke("mark_setup_done").catch(() => {});
}

/** İlk kurulumdaki ekranların her biri buradan tek tek açılır. */
export function SetupRow({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="menu-row column">
      <span>Kurulum</span>
      <div className="segmented">
        {["Anahtarlar", "CLI'lar", "Botlar"].map((label, step) => (
          <button
            key={label}
            className="chrome-btn prop-btn"
            onClick={() => {
              onOpen();
              useSetupWizard.setState({ open: true, step });
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
