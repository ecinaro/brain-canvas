/**
 * İlk açılış kurulumu (veri klasörü seçildikten sonra): anahtarlar, ajan CLI'ları, botları bağlama.
 * Her adım atlanabilir; Ayarlar → Kurulum ile tekrar açılır.
 */
import { invoke } from "@tauri-apps/api/core";
import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { refreshCredits } from "../store/jobs";
import { ChromeStar } from "./ChromeDefs";
import { useSetupWizard } from "./SettingsExtra";
import { toast } from "./Toast";

type Cli = { id: "claude" | "gemini" | "codex"; found: boolean };
const CLI_LABEL = { claude: "Claude Code", gemini: "Antigravity (Gemini)", codex: "Codex (ChatGPT)" } as const;
const LOGIN = { claude: "claude", gemini: "agy login", codex: "codex login" } as const;

const KEY_INFO = [
  { name: "KIE_API_KEY", label: "Kie AI", note: "Görsel ve video üretimi. kie.ai → API Key", required: true },
  { name: "ELEVENLABS_API_KEY", label: "ElevenLabs", note: "İsteğe bağlı: kendi ElevenLabs hesabın için", required: false },
];

function Keys() {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [vals, setVals] = useState<Record<string, string>>({});
  const load = () => void invoke<Record<string, boolean>>("key_status").then(setStatus);
  useEffect(load, []);
  const save = async (name: string) => {
    try {
      await invoke("set_key", { name, value: vals[name] ?? "" });
      setVals((v) => ({ ...v, [name]: "" }));
      toast("Anahtar kaydedildi (bu bilgisayarın kullanıcı ayarlarına; dosyalara yazılmaz).");
      load();
      if (name === "KIE_API_KEY") void refreshCredits();
    } catch (e) {
      toast(String(e));
    }
  };
  return (
    <div className="setup-list">
      {KEY_INFO.map((k) => (
        <div key={k.name} className="setup-item">
          <div className="setup-item-head">
            <b>{k.label}</b>
            {status[k.name] ? (
              <span className="setup-ok">
                <Check size={13} /> Kayıtlı
              </span>
            ) : (
              <span className="setup-miss">{k.required ? "Eksik" : "İsteğe bağlı"}</span>
            )}
          </div>
          <div className="menu-note">{k.note}</div>
          <div className="setup-key-row">
            <input
              type="password"
              className="ask-input"
              placeholder={status[k.name] ? "Değiştirmek için yeni anahtarı yapıştır" : "Anahtarı yapıştır"}
              value={vals[k.name] ?? ""}
              onChange={(e) => setVals({ ...vals, [k.name]: e.target.value })}
              onKeyDown={(e) => e.stopPropagation()}
              autoComplete="off"
            />
            <button className="chrome-btn prop-btn" disabled={!vals[k.name]?.trim()} onClick={() => void save(k.name)}>
              Kaydet
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Clis() {
  const [list, setList] = useState<Cli[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => void invoke<Cli[]>("cli_status").then(setList);
  useEffect(load, []);
  const install = async (id: Cli["id"]) => {
    setBusy(id);
    try {
      await invoke("install_cli", { provider: id });
      toast(`${CLI_LABEL[id]} kuruldu. Bir terminalde "${LOGIN[id]}" yazıp aboneliğinle giriş yap.`);
      load();
    } catch (e) {
      toast(`Kurulamadı: ${e}`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="setup-list">
      {!list && <div className="menu-note">Bakılıyor…</div>}
      {list?.map((c) => (
        <div key={c.id} className="setup-item setup-row">
          <b>{CLI_LABEL[c.id]}</b>
          {c.found ? (
            <span className="setup-ok">
              <Check size={13} /> Kurulu
            </span>
          ) : (
            <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void install(c.id)}>
              {busy === c.id ? "Kuruluyor…" : "Kur"}
            </button>
          )}
        </div>
      ))}
      <div className="menu-note">
        Chat paneli bu CLI'ları senin aboneliğinle çalıştırır. Kurduktan sonra her biri için bir kez giriş yap: <code>claude</code>, <code>agy login</code>, <code>codex login</code>.
      </div>
    </div>
  );
}

function Bots() {
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const reg = async (p: Cli["id"]) => {
    setBusy(p);
    try {
      await invoke("register_bot", { provider: p });
      setDone((d) => ({ ...d, [p]: true }));
    } catch (e) {
      toast(`Bağlanamadı: ${e}`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="setup-list">
      <div className="menu-note">
        Bağlanan botlar (terminaldeki Claude Code, Codex, Antigravity) tuvali okuyup kart ekleyebilir. Silme ve kredi harcayan üretim yine senin onayınla olur.
      </div>
      {(["claude", "gemini", "codex"] as const).map((p) => (
        <div key={p} className="setup-item setup-row">
          <b>{CLI_LABEL[p]}</b>
          {done[p] ? (
            <span className="setup-ok">
              <Check size={13} /> Bağlandı
            </span>
          ) : (
            <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void reg(p)}>
              {busy === p ? "…" : "Bağla"}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const STEPS = [
  { title: "Anahtarlar", sub: "Üretim için Kie AI anahtarı", body: <Keys /> },
  { title: "Ajan CLI'ları", sub: "Claude, Gemini, ChatGPT aboneliklerin", body: <Clis /> },
  { title: "Botlar", sub: "Dışarıdaki ajanlar tuvale bağlansın", body: <Bots /> },
];

export function SetupWizard() {
  const open = useSetupWizard((s) => s.open);
  const [step, setStep] = useState(0);
  if (!open) return null;
  const finish = () => {
    localStorage.setItem("braincanvas:setup-done", "1");
    useSetupWizard.setState({ open: false });
    setStep(0);
  };
  const s = STEPS[step];
  return (
    <div className="confirm-wrap" onKeyDown={(e) => e.stopPropagation()}>
      <div className="confirm chrome-panel setup-wizard">
        <div className="setup-top">
          <ChromeStar size={22} />
          <span className="title-font confirm-title">KURULUM</span>
          <span className="setup-steps">
            {STEPS.map((x, i) => (
              <i key={x.title} className={i === step ? "is-on" : i < step ? "is-done" : ""} />
            ))}
          </span>
        </div>
        <div className="setup-title title-font chrome-text">{s.title}</div>
        <div className="serif-font confirm-sub">{s.sub}</div>
        {s.body}
        <div className="confirm-actions">
          <button className="chrome-btn" onClick={finish}>
            Atla
          </button>
          {step > 0 && (
            <button className="chrome-btn" onClick={() => setStep(step - 1)}>
              Geri
            </button>
          )}
          <button className="chrome-btn is-primary" onClick={() => (step < STEPS.length - 1 ? setStep(step + 1) : finish())}>
            {step < STEPS.length - 1 ? "İleri" : "Bitti"}
          </button>
        </div>
      </div>
    </div>
  );
}
