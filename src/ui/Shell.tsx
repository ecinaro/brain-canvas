import { invoke } from "@tauri-apps/api/core";
import { useReactFlow } from "@xyflow/react";
import {
  AudioLines,
  Bookmark,
  Clock3,
  FolderOpen,
  Image,
  Link2,
  Package as PackageIcon,
  PackageOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Video,
} from "lucide-react";
import { copyLink, exportPackage, importPackage } from "../store/share";
import { BackupRow, LanguageRow, SetupRow, UpdateRow } from "./SettingsExtra";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toggleAgent, useAgent } from "../agent/agentStore";
import type { CardKind } from "../cards/cardTypes";
import { isDesktop } from "../lib/backend";
import { openAssets, useAssetsPage } from "../library/AssetsPage";
import {
  deletePrompt,
  deleteTemplate,
  fillVars,
  notePromptUse,
  placeTemplate,
  templateVars,
  useLibrary,
  variablesOf,
  type SavedPrompt,
  type Template,
} from "../library/library";
import { ask, askFields } from "./Ask";
import { toast } from "./Toast";
import { useCanvas } from "../store/canvasStore";
import { newProject, openProject, renameCurrent, useSession } from "../store/session";
import { BrandLogo } from "./ChromeDefs";
import { Credits, QueueCounter } from "./Queue";
import "./ui.css";
import "./shell.css";

/** Dışarı tıklanınca kapanan küçük açılır panel. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [open]);
  return { open, setOpen, ref };
}

/** Sol dikey bar. */
export function LeftBar() {
  const rf = useReactFlow();
  const addAtCenter = (kind: CardKind) => {
    const p = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    useCanvas.getState().addCard(kind, { x: p.x - 150, y: p.y - 150 });
  };

  const agentOpen = useAgent((s) => s.open);
  const assetsOpen = useAssetsPage((s) => s.open);

  return (
    <nav className="left-bar chrome-panel">
      <div className="logo has-img" title="BRAIN CANVAS">
        <BrandLogo size={38} />
      </div>
      <div className="left-sep" />
      <LeftAction icon={<Search size={19} />} label="Ara" kbd="Ctrl F" onClick={() => openAssets(true)} />
      <LeftAction icon={<Sparkles size={19} />} label="Ajan" active={agentOpen} onClick={() => toggleAgent()} />
      <ProjectsButton />
      <SavedButton />
      <LeftAction icon={<FolderOpen size={19} />} label="Assets" active={assetsOpen} onClick={() => (assetsOpen ? useAssetsPage.setState({ open: false }) : openAssets())} />
      <div className="left-sep" />
      <LeftAction icon={<Image size={19} />} label="Görsel üretim kartı" onClick={() => addAtCenter("imageGen")} />
      <LeftAction icon={<Video size={19} />} label="Video üretim kartı" onClick={() => addAtCenter("videoGen")} />
      <LeftAction icon={<AudioLines size={19} />} label="Seslendirme kartı" onClick={() => addAtCenter("voiceGen")} />
      <div className="left-spacer" />
      <SettingsButton />
    </nav>
  );
}

function LeftAction({ icon, label, onClick, active, kbd }: { icon: ReactNode; label: string; onClick: () => void; active?: boolean; kbd?: string }) {
  return (
    <button className={`chrome-btn left-btn has-tip ${active ? "is-active" : ""}`} onClick={onClick}>
      {icon}
      <span className="tip right">
        {label}
        {kbd && <kbd>{kbd}</kbd>}
      </span>
    </button>
  );
}

/** Kayıtlı: prompt kütüphanesi ve şablonlar. Tıklayınca tuvale koyar. */
function SavedButton() {
  const { open, setOpen, ref } = usePopover();
  const [tab, setTab] = useState<"prompts" | "templates">("prompts");
  const [q, setQ] = useState("");
  const prompts = useLibrary((s) => s.prompts);
  const templates = useLibrary((s) => s.templates);
  const rf = useReactFlow();
  const at = () => {
    const p = rf.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    return { x: p.x - 150, y: p.y - 100 };
  };
  const t = q.trim().toLocaleLowerCase("tr");
  const match = (s: string) => !t || s.toLocaleLowerCase("tr").includes(t);

  const usePrompt = async (p: SavedPrompt) => {
    setOpen(false);
    const vars = variablesOf(p.text);
    let text = p.text;
    if (vars.length) {
      const got = await askFields(p.name.toLocaleUpperCase("tr"), vars);
      if (!got) return;
      text = fillVars(p.text, got);
    }
    notePromptUse(p.id);
    useCanvas.getState().addCard("prompt", at(), { text, title: p.name });
  };
  const useTemplate = async (tp: Template) => {
    setOpen(false);
    const vars = templateVars(tp);
    let vals: Record<string, string> = {};
    if (vars.length) {
      const got = await askFields(tp.name.toLocaleUpperCase("tr"), vars, "Boş bırakılan alan kartta {değişken} olarak kalır.");
      if (!got) return;
      vals = got;
    }
    placeTemplate(tp, at(), vals);
  };

  return (
    <div className="settings" ref={ref}>
      <button className={`chrome-btn left-btn has-tip ${open ? "is-active" : ""}`} onClick={() => setOpen(!open)}>
        <Bookmark size={19} />
        {!open && <span className="tip right">Kayıtlı</span>}
      </button>
      {open && (
        <div className="menu chrome-panel side-menu saved-menu" onKeyDown={(e) => e.stopPropagation()}>
          <div className="menu-title title-font">KAYITLI</div>
          <div className="segmented saved-tabs">
            <button className={`chrome-btn prop-btn ${tab === "prompts" ? "is-active" : ""}`} onClick={() => setTab("prompts")}>
              Prompt'lar · {prompts.length}
            </button>
            <button className={`chrome-btn prop-btn ${tab === "templates" ? "is-active" : ""}`} onClick={() => setTab("templates")}>
              Şablonlar · {templates.length}
            </button>
          </div>
          <input autoFocus className="saved-filter" placeholder="Ara" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="saved-list">
            {tab === "prompts" &&
              prompts
                .filter((p) => match(`${p.name} ${p.tags} ${p.text}`))
                .map((p) => (
                  <div key={p.id} className="saved-row">
                    <button className="saved-open" onClick={() => void usePrompt(p)} title={p.text}>
                      <span className="saved-name">{p.name}</span>
                      <span className="saved-text">{p.tags ? `#${p.tags.split(",").map((x) => x.trim()).join(" #")} · ` : ""}{p.text}</span>
                    </button>
                    <button className="saved-del" title="Sil" onClick={() => void ask("PROMPT SİLİNSİN Mİ?", p.name, "Sil").then((ok) => void (ok && deletePrompt(p.id)))}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
            {tab === "templates" &&
              templates
                .filter((tp) => match(tp.name))
                .map((tp) => (
                  <div key={tp.id} className="saved-row">
                    <button className="saved-open" onClick={() => void useTemplate(tp)}>
                      <span className="saved-name">{tp.name}</span>
                      <span className="saved-text">{tp.builtin ? "Hazır şablon" : tp.created_at.slice(0, 10)}</span>
                    </button>
                    {!tp.builtin && (
                      <button className="saved-del" title="Sil" onClick={() => void ask("ŞABLON SİLİNSİN Mİ?", tp.name, "Sil").then((ok) => void (ok && deleteTemplate(tp.id)))}>
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                ))}
          </div>
          <div className="saved-hint">
            {tab === "prompts"
              ? "Kaydetmek için: kartın sağ tık menüsü ya da chat'te \"bunu kaydet\". Metindeki {değişken} açarken sorulur."
              : "Kaydetmek için: kartları seç, sağ tık → Şablon olarak kaydet ya da chat'te \"bunu şablon olarak kaydet\"."}
          </div>
        </div>
      )}
    </div>
  );
}

/** Ayarlar içinde: dış botları tek tıkla tuvale bağlar. */
function BotsRow() {
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const reg = async (p: "claude" | "gemini" | "codex") => {
    setBusy(p);
    try {
      await invoke("register_bot", { provider: p });
      setDone((d) => ({ ...d, [p]: true }));
      toast(`${p === "claude" ? "Claude Code" : p === "gemini" ? "Antigravity" : "Codex"} artık tuvale bağlanabiliyor (yeni oturumlarda).`);
    } catch (e) {
      toast(`Kaydedilemedi: ${e}`);
    } finally {
      setBusy(null);
    }
  };
  const copyHttp = async () => {
    const info = await invoke<{ url: string; token: string }>("mcp_info");
    await navigator.clipboard.writeText(`URL: ${info.url}\nAuthorization: Bearer ${info.token}\nHTTP: POST ${info.url.replace(/\/mcp$/, "")}/api/<araç>`);
    toast("Bağlantı bilgisi panoya kopyalandı.");
  };
  return (
    <div className="menu-row column">
      <span>Botları tuvale bağla</span>
      <div className="segmented bots-row">
        {(["claude", "gemini", "codex"] as const).map((p) => (
          <button key={p} className={`chrome-btn prop-btn ${done[p] ? "is-active" : ""}`} disabled={busy !== null} onClick={() => void reg(p)}>
            {busy === p ? "…" : p === "claude" ? "Claude Code" : p === "gemini" ? "Antigravity" : "Codex"}
          </button>
        ))}
        <button className="chrome-btn prop-btn" title="Diğer botlar için adres ve anahtar" onClick={() => void copyHttp()}>
          Diğer
        </button>
      </div>
    </div>
  );
}

/** Son kullanılanlar: projeler arası geçiş ve yeni proje. */
function ProjectsButton() {
  const { open, setOpen, ref } = usePopover();
  const projects = useSession((s) => s.projects);
  const current = useCanvas((s) => s.projectId);
  return (
    <div className="settings" ref={ref}>
      <button className={`chrome-btn left-btn has-tip ${open ? "is-active" : ""}`} onClick={() => setOpen(!open)}>
        <Clock3 size={19} />
        {!open && <span className="tip right">Projeler</span>}
      </button>
      {open && (
        <div className="menu chrome-panel side-menu">
          <div className="menu-title title-font">PROJELER</div>
          <div className="project-list">
            {projects.map((p) => (
              <button
                key={p.id}
                className={`menu-item ${p.id === current ? "is-current" : ""}`}
                onClick={() => {
                  setOpen(false);
                  if (p.id !== current) void openProject(p);
                }}
              >
                <span className="title-font">{p.name}</span>
                <kbd>{p.updated_at.slice(0, 10)}</kbd>
              </button>
            ))}
          </div>
          <button
            className="chrome-btn prop-btn new-project"
            onClick={() => {
              setOpen(false);
              void newProject();
            }}
          >
            <Plus size={14} /> Yeni proje
          </button>
        </div>
      )}
    </div>
  );
}

function SettingsButton() {
  const { open, setOpen, ref } = usePopover();
  const theme = useCanvas((s) => s.theme);
  const setTheme = useCanvas((s) => s.setTheme);
  const dataDir = useSession((s) => s.setup?.data_dir);

  return (
    <div className="settings" ref={ref}>
      <button className={`chrome-btn left-btn has-tip ${open ? "is-active" : ""}`} onClick={() => setOpen(!open)}>
        <Settings size={19} />
        {!open && <span className="tip right">Ayarlar</span>}
      </button>
      {open && (
        <div className="menu chrome-panel side-menu settings-menu">
          <div className="menu-title title-font">AYARLAR</div>
          <div className="menu-row">
            <span>Tema</span>
            <div className="segmented">
              <button className={`chrome-btn prop-btn ${theme === "dark" ? "is-active" : ""}`} onClick={() => setTheme("dark")}>
                Koyu
              </button>
              <button className={`chrome-btn prop-btn ${theme === "light" ? "is-active" : ""}`} onClick={() => setTheme("light")}>
                Açık
              </button>
            </div>
          </div>
          <div className="menu-row column">
            <span>Veri klasörü</span>
            <code className="path">{dataDir}</code>
          </div>
          <LanguageRow />
          {isDesktop && <BotsRow />}
          {isDesktop && <BackupRow />}
          {isDesktop && <UpdateRow />}
          {isDesktop && <SetupRow onOpen={() => setOpen(false)} />}
        </div>
      )}
    </div>
  );
}

/** Sol üst: proje adı (çift tıkla değiştir). */
export function ProjectTitle() {
  const name = useCanvas((s) => s.projectName);
  const [editing, setEditing] = useState(false);
  return (
    <div className="project-title chrome-panel">
      {editing ? (
        <input
          autoFocus
          className="title-font project-input"
          defaultValue={name}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const v = e.target.value.trim() || "İSİMSİZ";
            if (v !== name) void renameCurrent(v);
            setEditing(false);
          }}
        />
      ) : (
        <span className="title-font chrome-text" onDoubleClick={() => setEditing(true)} title="Çift tıkla: adı değiştir">
          {name}
        </span>
      )}
    </div>
  );
}

/** Sağ üst: kredi, iş sayacı ve Share. Aşama 1C ve 3'te dolacak. */
export function TopRight() {
  return (
    <div className="top-right chrome-panel">
      <QueueCounter />
      <Credits />
      <ShareButton />
    </div>
  );
}

/** Share: proje linki, proje paketi kaydet / aç. */
function ShareButton() {
  const { open, setOpen, ref } = usePopover();
  const run = (fn: () => Promise<void>) => () => {
    setOpen(false);
    void fn();
  };
  return (
    <div className="settings" ref={ref}>
      <button className={`chrome-btn is-primary ${open ? "is-active" : ""}`} onClick={() => setOpen(!open)}>
        Share
      </button>
      {open && (
        <div className="menu chrome-panel share-menu">
          <div className="menu-title title-font">PAYLAŞ</div>
          <button className="menu-item share-item" onClick={run(copyLink)}>
            <Link2 size={15} />
            <span>
              <b>Linki kopyala</b>
              <small>Aynı veri klasörünü (ör. paylaşılan Drive) kullanan biri için</small>
            </span>
          </button>
          <button className="menu-item share-item" onClick={run(exportPackage)} disabled={!isDesktop}>
            <PackageIcon size={15} />
            <span>
              <b>Proje paketi kaydet (.bcproj)</b>
              <small>Kartlar, kablolar ve dosyalar tek dosyada; e-postayla, Drive'la gönderilir</small>
            </span>
          </button>
          <button className="menu-item share-item" onClick={run(() => importPackage())} disabled={!isDesktop}>
            <PackageOpen size={15} />
            <span>
              <b>Paket aç</b>
              <small>Gelen .bcproj yeni bir proje olarak açılır</small>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
