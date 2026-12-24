/**
 * Assets sayfası: tüm projelerin dosyaları tek ızgarada. Arama (prompt, etiket, model, proje, ad),
 * filtreler, künye paneli, etiketler, "hangi projelerde kullanıldı", tuvale sürükle-bırak.
 */
import { invoke } from "@tauri-apps/api/core";
import { AudioLines, Bookmark, Download, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { mediaKindFor, type Kunye } from "../cards/cardTypes";
import { ASSET_DRAG } from "../canvas/useDropPaste";
import { assetUrl, isDesktop } from "../lib/backend";
import { exportMedia } from "../lib/export";
import { creditsToUsd, providerLabel, usdText } from "../providers/registry";
import { useCanvas } from "../store/canvasStore";
import { toast } from "../ui/Toast";
import { savePrompt } from "./library";
import "./assets.css";

export type AssetRow = {
  id: string;
  project_id: string;
  project: string;
  rel_path: string;
  name: string;
  kind: "image" | "video" | "audio" | "file";
  mime: string;
  source: string;
  created_at: string;
  model: string | null;
  prompt: string | null;
  kunye: (Partial<Kunye> & { model_label: string }) | null;
  tags: string[];
};

type PageState = { open: boolean; focusSearch: number };
export const useAssetsPage = create<PageState>(() => ({ open: false, focusSearch: 0 }));
export const openAssets = (search = false) =>
  useAssetsPage.setState((s) => ({ open: true, focusSearch: search ? s.focusSearch + 1 : s.focusSearch }));

const KINDS = [
  ["all", "Hepsi"],
  ["image", "Görsel"],
  ["video", "Video"],
  ["audio", "Ses"],
] as const;
const DATES = [
  ["all", "Her zaman"],
  ["today", "Bugün"],
  ["week", "Bu hafta"],
  ["month", "Bu ay"],
] as const;

const SOURCE_LABEL: Record<string, string> = {
  generated: "Üretim",
  upload: "Yüklendi",
  drop: "Sürüklendi",
  paste: "Yapıştırıldı",
  url: "Bağlantı",
  frame: "Kare",
};

function since(d: string) {
  const now = new Date();
  if (d === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (d === "week") return new Date(now.getTime() - 7 * 86400_000);
  if (d === "month") return new Date(now.getTime() - 31 * 86400_000);
  return null;
}

function Thumb({ a }: { a: AssetRow }) {
  if (a.kind === "image") return <img src={assetUrl(a.rel_path)} alt="" loading="lazy" draggable={false} />;
  if (a.kind === "video") return <video src={`${assetUrl(a.rel_path)}#t=0.1`} preload="metadata" muted />;
  return (
    <div className="asset-audio">
      <AudioLines size={28} />
    </div>
  );
}

function Detail({ a, onTags, onClose }: { a: AssetRow; onTags: (t: string[]) => void; onClose: () => void }) {
  const [usage, setUsage] = useState<string[] | null>(null);
  const [tagText, setTagText] = useState("");
  useEffect(() => {
    setUsage(null);
    if (isDesktop) void invoke<string[]>("asset_usage", { relPath: a.rel_path }).then(setUsage).catch(() => setUsage([]));
  }, [a.rel_path]);
  const k = a.kunye;
  const addTag = () => {
    const t = tagText.trim();
    if (!t || a.tags.includes(t)) return setTagText("");
    onTags([...a.tags, t]);
    setTagText("");
  };
  const toCanvas = () => {
    const kind = mediaKindFor(a.mime);
    if (!kind) return;
    const st = useCanvas.getState();
    const view = document.querySelector(".react-flow__viewport") as HTMLElement | null;
    // Görünen alanın ortası (tuval dönüşümünden).
    const m = view ? new DOMMatrix(getComputedStyle(view).transform) : new DOMMatrix();
    const x = (window.innerWidth / 2 - m.e) / (m.a || 1) - 150;
    const y = (window.innerHeight / 2 - m.f) / (m.d || 1) - 150;
    st.addCard(kind, { x, y }, { media: { path: a.rel_path, name: a.name, mime: a.mime, ...(k ? { kunye: k as Kunye } : {}) }, title: a.name });
    useAssetsPage.setState({ open: false });
  };
  return (
    <aside className="asset-detail">
      <button className="chrome-btn prop-btn asset-detail-close" onClick={onClose} title="Kapat">
        <X size={13} />
      </button>
      <div className="asset-detail-media">
        {a.kind === "image" && <img src={assetUrl(a.rel_path)} alt="" />}
        {a.kind === "video" && <video src={assetUrl(a.rel_path)} controls muted loop />}
        {a.kind === "audio" && <audio src={assetUrl(a.rel_path)} controls />}
      </div>
      <div className="asset-detail-name">{a.name}</div>
      <div className="asset-meta">
        <span>Proje</span>
        <b>{a.project}</b>
        <span>Tarih</span>
        <b>{a.created_at.replace("T", " ").slice(0, 16)}</b>
        <span>Kaynak</span>
        <b>{SOURCE_LABEL[a.source] ?? a.source}</b>
        {k && (
          <>
            <span>Model</span>
            <b>{k.model_label}</b>
            {k.aspect && (
              <>
                <span>Oran</span>
                <b>{k.aspect}</b>
              </>
            )}
            {k.seed && (
              <>
                <span>Seed</span>
                <b>{k.seed}</b>
              </>
            )}
            {(k.credits ?? k.estimate) != null && (
              <>
                <span>Maliyet</span>
                <b>
                  {k.credits == null && "≈ "}
                  {usdText(creditsToUsd(Number(k.credits ?? k.estimate)))} · {providerLabel(k.provider)}
                </b>
              </>
            )}
            {k.seconds != null && (
              <>
                <span>Süre</span>
                <b>{Math.round(Number(k.seconds))} sn</b>
              </>
            )}
          </>
        )}
        <span>Kullanıldı</span>
        <b>{usage == null ? "…" : usage.length ? usage.join(", ") : "Hiçbir tuvalde yok"}</b>
      </div>
      {k?.prompt && (
        <div className="asset-prompt">
          <div className="asset-label">Prompt</div>
          <p>{k.prompt}</p>
        </div>
      )}
      <div className="asset-label">Etiketler</div>
      <div className="asset-tags">
        {a.tags.map((t) => (
          <span key={t} className="chat-chip">
            <span className="chat-chip-label">{t}</span>
            <button onClick={() => onTags(a.tags.filter((x) => x !== t))}>
              <X size={10} />
            </button>
          </span>
        ))}
        <input
          className="asset-tag-input"
          placeholder="+ etiket"
          value={tagText}
          onChange={(e) => setTagText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              addTag();
            }
          }}
          onBlur={addTag}
        />
      </div>
      <div className="asset-actions">
        <button className="chrome-btn is-primary" onClick={toCanvas}>
          <Plus size={14} /> Tuvale ekle
        </button>
        <button className="chrome-btn" onClick={() => void exportMedia(a.rel_path, a.name, a.mime)}>
          <Download size={14} /> Dışa aktar
        </button>
        {k?.prompt && (
          <button
            className="chrome-btn"
            title="Prompt'u kütüphaneye kaydet"
            onClick={() => void savePrompt(k.model_label ? `${k.model_label} · ${a.name}` : a.name, k.prompt!, a.tags).then(() => toast("Prompt kaydedildi."))}
          >
            <Bookmark size={14} />
          </button>
        )}
      </div>
    </aside>
  );
}

export function AssetsPage() {
  const open = useAssetsPage((s) => s.open);
  const focus = useAssetsPage((s) => s.focusSearch);
  const [rows, setRows] = useState<AssetRow[]>([]);
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<string>("all");
  const [date, setDate] = useState<string>("all");
  const [project, setProject] = useState("all");
  const [model, setModel] = useState("all");
  const [tag, setTag] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [peek, setPeek] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    if (isDesktop) void invoke<AssetRow[]>("list_assets", { limit: 3000 }).then(setRows).catch((e) => toast(String(e)));
    const key = (e: KeyboardEvent) => e.key === "Escape" && useAssetsPage.setState({ open: false });
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);

  useEffect(() => {
    if (open) window.setTimeout(() => searchRef.current?.focus(), 30);
  }, [open, focus]);

  const projects = useMemo(() => [...new Map(rows.map((r) => [r.project_id, r.project])).entries()], [rows]);
  const models = useMemo(() => [...new Set(rows.map((r) => r.model).filter(Boolean) as string[])].sort(), [rows]);
  const tags = useMemo(() => [...new Set(rows.flatMap((r) => r.tags))].sort(), [rows]);

  const list = useMemo(() => {
    const from = since(date);
    const words = q.trim().toLocaleLowerCase("tr").split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (r.kind === "file") return false;
      if (kind !== "all" && r.kind !== kind) return false;
      if (project !== "all" && r.project_id !== project) return false;
      if (model !== "all" && r.model !== model) return false;
      if (tag && !r.tags.includes(tag)) return false;
      if (from && new Date(r.created_at) < from) return false;
      if (words.length) {
        const hay = `${r.name} ${r.prompt ?? ""} ${r.model ?? ""} ${r.project} ${r.tags.join(" ")} ${r.created_at.slice(0, 10)}`.toLocaleLowerCase("tr");
        return words.every((w) => hay.includes(w));
      }
      return true;
    });
  }, [rows, q, kind, date, project, model, tag]);

  if (!open) return null;
  const current = rows.find((r) => r.id === sel) ?? null;

  const setTags = (a: AssetRow, next: string[]) => {
    setRows((rs) => rs.map((r) => (r.id === a.id ? { ...r, tags: next } : r)));
    if (isDesktop) void invoke("set_asset_tags", { assetId: a.id, tags: next }).catch((e) => toast(String(e)));
  };

  return (
    <div className={`assets-page chrome-panel ${peek ? "is-peek" : ""}`} onKeyDown={(e) => e.stopPropagation()}>
      <header className="assets-head">
        <span className="title-font chrome-text assets-title">ASSETS</span>
        <label className="assets-search">
          <Search size={14} className="no-chrome" />
          <input ref={searchRef} placeholder="Prompt, etiket, model, proje ya da tarih ara" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="segmented">
          {KINDS.map(([k, l]) => (
            <button key={k} className={`chrome-btn prop-btn ${kind === k ? "is-active" : ""}`} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
        <select className="assets-select" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="all">Tüm projeler</option>
          {projects.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <select className="assets-select" value={model} onChange={(e) => setModel(e.target.value)}>
          <option value="all">Tüm modeller</option>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <select className="assets-select" value={date} onChange={(e) => setDate(e.target.value)}>
          {DATES.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <button className="chrome-btn prop-btn assets-close" title="Kapat (Esc)" onClick={() => useAssetsPage.setState({ open: false })}>
          <X size={14} />
        </button>
      </header>
      {tags.length > 0 && (
        <div className="assets-tagbar">
          {tags.map((t) => (
            <button key={t} className={`chrome-btn prop-btn ${tag === t ? "is-active" : ""}`} onClick={() => setTag(tag === t ? null : t)}>
              #{t}
            </button>
          ))}
        </div>
      )}
      <div className="assets-body">
        <div className="assets-grid-wrap">
          {!list.length ? (
            <div className="assets-empty serif-font">{rows.length ? "Bu aramada dosya yok" : "Henüz dosya yok"}</div>
          ) : (
            <div className="assets-grid">
              {list.map((a) => (
                <button
                  key={a.id}
                  className={`asset-tile ${sel === a.id ? "is-selected" : ""}`}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(ASSET_DRAG, JSON.stringify({ rel_path: a.rel_path, name: a.name, mime: a.mime, kunye: a.kunye }));
                    e.dataTransfer.effectAllowed = "copy";
                    // Sayfa geçici olarak saydamlaşır; dosya alttaki tuvale bırakılır.
                    window.setTimeout(() => setPeek(true), 0);
                  }}
                  onDragEnd={(e) => {
                    setPeek(false);
                    if (e.dataTransfer.dropEffect !== "none") useAssetsPage.setState({ open: false });
                  }}
                  onClick={() => setSel(a.id)}
                  title={a.prompt ?? a.name}
                >
                  <Thumb a={a} />
                  <span className="asset-cap">
                    <span>{a.model ?? SOURCE_LABEL[a.source] ?? a.source}</span>
                    <span>{a.created_at.slice(5, 10).replace("-", ".")}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className="assets-count">{list.length} dosya</div>
        </div>
        {current && <Detail a={current} onTags={(t) => setTags(current, t)} onClose={() => setSel(null)} />}
      </div>
    </div>
  );
}
