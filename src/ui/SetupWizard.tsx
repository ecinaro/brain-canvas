/**
 * İlk açılış kurulumu (veri klasörü seçildikten sonra): anahtarlar, ajan CLI'ları, botları bağlama.
 * Her adım atlanabilir; Ayarlar → Kurulum ile tekrar açılır.
 */
import { invoke } from "@tauri-apps/api/core";
import { Check, Plus, X } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { type CliStatus, refreshClis, refreshOpenBot, useAgent } from "../agent/agentStore";
import { useProviders } from "../providers/providerStore";
import { manifests } from "../providers/registry";
import { refreshCredits } from "../store/jobs";
import { ChromeStar } from "./ChromeDefs";
import { useSetupWizard } from "./SettingsExtra";
import { toast } from "./Toast";

const BOTS = { claude: "Claude Code", gemini: "Antigravity (Gemini)", codex: "Codex (ChatGPT)" } as const;

/** Anahtarı girilebilen servisler: hazır ve eklenen tüm sağlayıcılar + ElevenLabs. Aynı anahtarı kullananlar bir kez. */
const keyInfo = () => [
  ...manifests()
    .filter((m, i, all) => all.findIndex((x) => x.protocol.key_env === m.protocol.key_env) === i)
    .map((m) => ({
      name: m.protocol.key_env,
      provider: m.provider,
      label: m.label,
      hint: m.keyHint,
      note: `Anahtar ve kredi: ${(m.topup ?? m.docs ?? m.protocol.base).replace("https://", "")}${m.note ? ` · ${m.note}` : ""}`,
    })),
];

function Keys() {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [vals, setVals] = useState<Record<string, string>>({});
  const dir = useProviders((s) => s.connectorsDir);
  const states = useProviders((s) => s.states);
  const load = () => void invoke<Record<string, boolean>>("key_status").then(setStatus);
  useEffect(load, []);
  const save = async (name: string) => {
    try {
      await invoke("set_key", { name, value: vals[name] ?? "" });
      setVals((v) => ({ ...v, [name]: "" }));
      toast("Anahtar kaydedildi (bu bilgisayarın kullanıcı ayarlarına; dosyalara yazılmaz).");
      load();
      void refreshCredits();
    } catch (e) {
      toast(String(e));
    }
  };
  return (
    <div className="setup-list">
      <div className="menu-note">Fiyat karşılaştırması için anahtar gerekmez. Anahtarı sadece kredi yükleyip üretim yapacağın yer için gir.</div>
      {keyInfo().map((k) => (
        <div key={k.name} className="setup-item">
          <div className="setup-item-head">
            <b>{k.label}</b>
            {status[k.name] && states?.[k.provider]?.error ? (
              <span className="setup-miss">{states[k.provider].error}</span>
            ) : status[k.name] ? (
              <span className="setup-ok">
                <Check size={13} /> Kayıtlı
              </span>
            ) : (
              <span className="setup-miss">İsteğe bağlı</span>
            )}
          </div>
          <div className="menu-note">{k.note}</div>
          <div className="setup-key-row">
            <input
              type="password"
              className="ask-input"
              placeholder={status[k.name] ? "Değiştirmek için yeni anahtarı yapıştır" : (k.hint ?? "Anahtarı yapıştır")}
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
      {dir && (
        <div className="menu-note">
          Başka bir API eklemek için bağlayıcı dosyasını (.json) buraya koy: <code>{dir}</code>
        </div>
      )}
    </div>
  );
}

const GROUPS = [
  { id: "ajan", label: "Yapay zekâ aboneliklerin" },
  { id: "uretim", label: "Üretim markaları" },
  { id: "ozel", label: "Senin eklediklerin" },
] as const;

/** CLI'ı olan her marka: kur, hesabını bağla. */
function Clis() {
  const list = useAgent((s) => s.cli);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    void refreshClis();
    // Giriş penceresinden dönünce durum kendiliğinden tazelensin.
    const back = () => void refreshClis();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);
  const act = async (id: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(id);
    try {
      await fn();
      if (done) toast(done);
      await refreshClis();
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(null);
    }
  };
  const login = (c: CliStatus) => act(c.id, () => invoke("cli_login", { id: c.id }), `${c.label} giriş penceresi açıldı. Girişi bitirip buraya dön.`);
  return (
    <div className="setup-list">
      <div className="menu-note">Bağla: markanın kendi giriş penceresi açılır, hesabına sen girersin. Ajan panelindeki botlar bağlı markaları adıyla kullanabilir.</div>
      {!list && <div className="menu-note">Bakılıyor…</div>}
      {GROUPS.map((g) => {
        const rows = list?.filter((c) => c.group === g.id) ?? [];
        if (!rows.length) return null;
        return (
          <Fragment key={g.id}>
            <div className="add-group">{g.label}</div>
            {rows.map((c) => (
              <div key={c.id} className="setup-item setup-row">
                <b>{c.label}</b>
                <span className="cli-actions">
                  {c.found && c.connected === true && (
                    <span className="setup-ok">
                      <Check size={13} /> Bağlı
                    </span>
                  )}
                  {c.found && c.connected === false && <span className="setup-miss">Kurulu, bağlı değil</span>}
                  {c.found && c.connected === null && <span className="setup-miss">Kurulu</span>}
                  {!c.found && c.group === "ozel" && <span className="setup-miss">Kurulu değil</span>}
                  {!c.found && c.group !== "ozel" && (
                    <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void act(c.id, () => invoke("install_cli", { id: c.id }), `${c.label} kuruldu. Şimdi Bağla'ya bas.`)}>
                      {busy === c.id ? "Kuruluyor…" : "Kur"}
                    </button>
                  )}
                  {c.found && c.connected !== true && (
                    <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void login(c)}>
                      Bağla
                    </button>
                  )}
                  {c.group === "ozel" && (
                    <button className="chrome-btn prop-btn" title="Listeden çıkar" disabled={busy !== null} onClick={() => void act(c.id, () => invoke("remove_cli", { id: c.id }))}>
                      <X size={12} />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </Fragment>
        );
      })}
      {list && !adding && (
        <button className="chrome-btn prop-btn" onClick={() => setAdding(true)}>
          <Plus size={13} /> Başka bir markanın CLI'ını ekle
        </button>
      )}
      {adding && <AddCli onDone={() => setAdding(false)} />}
      <div className="menu-note">Kie ve Segmind'in resmi CLI'ını bulamadık; onlar Anahtarlar ekranından bağlanır.</div>
    </div>
  );
}

function AddCli({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState({ label: "", exe: "", login: "" });
  const save = async () => {
    try {
      await invoke("add_cli", v);
      await refreshClis();
      onDone();
    } catch (e) {
      toast(String(e));
    }
  };
  const field = (k: keyof typeof v, placeholder: string) => (
    <input className="ask-input" placeholder={placeholder} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
  );
  return (
    <div className="setup-item cli-add">
      {field("label", "Marka adı (ör. Krea)")}
      {field("exe", "Terminaldeki komutu (ör. krea)")}
      {field("login", "Giriş komutu (boşsa: krea login)")}
      <div className="setup-key-row">
        <button className="chrome-btn prop-btn" onClick={onDone}>
          Vazgeç
        </button>
        <button className="chrome-btn prop-btn is-primary" disabled={!v.label.trim() || !v.exe.trim()} onClick={() => void save()}>
          Ekle
        </button>
      </div>
    </div>
  );
}

function Bots() {
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const reg = async (p: "claude" | "gemini" | "codex") => {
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
          <b>{BOTS[p]}</b>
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
      <OpenBots />
    </div>
  );
}

/** OpenBot botları: her birine tuvali kullanmayı öğretir. */
function OpenBots() {
  const st = useAgent((s) => s.openbot);
  const [busy, setBusy] = useState<string | null>(null);
  const load = async () => {
    setBusy("liste");
    await refreshOpenBot();
    setBusy(null);
  };
  useEffect(() => void load(), []);
  const connect = async (id: string) => {
    setBusy(id);
    try {
      const name = await invoke<string>("openbot_connect", { id });
      toast(`${name} artık tuvali kullanabilir. Yeni bir sohbette dene.`);
      await refreshOpenBot();
    } catch (e) {
      toast(`Bağlanamadı: ${e}`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="add-group">OpenBot botları</div>
      {!st && <div className="menu-note">Bakılıyor…</div>}
      {st && !st.found && <div className="menu-note">OpenBot bu bilgisayarda kurulu değil.</div>}
      {st?.error && <div className="menu-note">{st.error}</div>}
      {st?.bots.map((b) => (
        <div key={b.id} className="setup-item setup-row">
          <b>{b.name}</b>
          {b.connected ? (
            <span className="setup-ok">
              <Check size={13} /> Bağlandı
            </span>
          ) : (
            <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void connect(b.id)}>
              {busy === b.id ? "…" : "Bağla"}
            </button>
          )}
        </div>
      ))}
      {st?.found && (
        <>
          <div className="menu-note">
            Bağla: botun kalıcı talimatına tuvali nasıl kullanacağı eklenir (eskisi yedeklenir). Bot listede yoksa OpenBot'ta o botun ayarından "Local scripts" özelliğini aç, sonra yenile. Buradaki botlarla Ajan panelinden de konuşabilirsin.
          </div>
          <button className="chrome-btn prop-btn" disabled={busy !== null} onClick={() => void load()}>
            {busy === "liste" ? "Bakılıyor…" : "Listeyi yenile"}
          </button>
        </>
      )}
    </>
  );
}

const STEPS = [
  { title: "Anahtarlar", sub: "Ne kadar çok sağlayıcı bağlarsan en ucuzu o kadar iyi bulunur", body: <Keys /> },
  { title: "CLI'lar", sub: "CLI'ı olan her markayı buradan bağla", body: <Clis /> },
  { title: "Botlar", sub: "Claude Code, Codex, Antigravity ve OpenBot tuvale bağlansın", body: <Bots /> },
];

export function SetupWizard() {
  const open = useSetupWizard((s) => s.open);
  const step = useSetupWizard((s) => s.step);
  const setStep = (n: number) => useSetupWizard.setState({ step: n });
  if (!open) return null;
  const finish = () => {
    void invoke("mark_setup_done").catch(() => {});
    useSetupWizard.setState({ open: false, step: 0 });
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
