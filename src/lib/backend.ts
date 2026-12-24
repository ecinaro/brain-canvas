/**
 * Uygulama çekirdeğiyle (Rust) konuşan ince katman.
 * Tarayıcıda (sadece arayüz geliştirirken) çekirdek yoktur; o zaman geçici yedeklere düşer.
 */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type Suggestion = { label: string; path: string };
export type Setup = { data_dir: string | null; suggestions: Suggestion[]; lock_warning: string | null; setup_done: boolean };
export type Project = { id: string; name: string; dir_name: string; created_at: string; updated_at: string };
export type Asset = {
  id: string;
  project_id: string;
  rel_path: string;
  abs_path: string;
  name: string;
  kind: "image" | "video" | "audio" | "file";
  mime: string;
};

let dataDir: string | null = null;
/** Veri klasörünün tam yolu (ajanlara mutlak dosya yolu vermek için). */
export const getDataDir = () => dataDir;
export const absPath = (rel: string) =>
  dataDir ? `${dataDir.replace(/[\\/]+$/, "")}\\${rel.replace(/\//g, "\\")}` : rel;

export async function getSetup(): Promise<Setup> {
  if (!isDesktop) return { data_dir: "tarayici", suggestions: [], lock_warning: null, setup_done: true };
  const s = await invoke<Setup>("get_setup");
  dataDir = s.data_dir;
  return s;
}

export async function chooseDataDir(path: string): Promise<Setup> {
  const s = await invoke<Setup>("choose_data_dir", { path });
  dataDir = s.data_dir;
  return s;
}

export async function pickFolder(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title: "Veri klasörünü seç" });
  return typeof r === "string" ? r : null;
}

/* ---------- Projeler ve tuval ---------- */

const LS_PROJECTS = "braincanvas:web:projects";
const lsGet = <T>(k: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? "") as T;
  } catch {
    return d;
  }
};

export async function listProjects(): Promise<Project[]> {
  if (!isDesktop) return lsGet<Project[]>(LS_PROJECTS, []);
  return invoke<Project[]>("list_projects");
}

export async function createProject(name: string): Promise<Project> {
  if (!isDesktop) {
    const t = new Date().toISOString();
    const p: Project = { id: crypto.randomUUID(), name, dir_name: name, created_at: t, updated_at: t };
    localStorage.setItem(LS_PROJECTS, JSON.stringify([p, ...lsGet<Project[]>(LS_PROJECTS, [])]));
    return p;
  }
  return invoke<Project>("create_project", { name });
}

/** Bugünün projesi (YYYY-MM-DD); yoksa açılır. */
export const dailyProject = () => invoke<Project>("daily_project");

export async function renameProject(id: string, name: string): Promise<void> {
  if (!isDesktop) {
    const ps = lsGet<Project[]>(LS_PROJECTS, []).map((p) => (p.id === id ? { ...p, name } : p));
    localStorage.setItem(LS_PROJECTS, JSON.stringify(ps));
    return;
  }
  await invoke("rename_project", { id, name });
}

export async function loadCanvas(projectId: string): Promise<string | null> {
  if (!isDesktop) return localStorage.getItem(`braincanvas:web:canvas:${projectId}`);
  return invoke<string | null>("load_canvas", { projectId });
}

export async function saveCanvas(projectId: string, doc: string): Promise<void> {
  if (!isDesktop) {
    localStorage.setItem(`braincanvas:web:canvas:${projectId}`, doc);
    return;
  }
  await invoke("save_canvas", { projectId, doc });
}

/* ---------- Dosyalar ---------- */

/** Görelı yolu ekranda gösterilebilir adrese çevirir. */
export function assetUrl(relPath: string): string {
  if (relPath.startsWith("blob:") || relPath.startsWith("data:") || relPath.startsWith("http")) return relPath;
  if (!isDesktop || !dataDir) return relPath;
  const sep = dataDir.includes("\\") ? "\\" : "/";
  return convertFileSrc(`${dataDir}${sep}${relPath.replace(/\//g, sep)}`);
}

const kindOf = (mime: string): Asset["kind"] =>
  mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";

export async function importFile(projectId: string, file: Blob, name: string, source = "drop"): Promise<Asset> {
  if (!isDesktop) {
    // Tarayıcı önizlemesi: dosya kalıcı kaydedilmez.
    const url = URL.createObjectURL(file);
    return { id: crypto.randomUUID(), project_id: projectId, rel_path: url, abs_path: url, name, kind: kindOf(file.type), mime: file.type };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invoke<Asset>("import_bytes", bytes, {
    headers: {
      "x-project": projectId,
      "x-name": encodeURIComponent(name),
      "x-mime": file.type || "",
      "x-source": source,
    },
  });
}

/** Masaüstünün kendi dosya penceresiyle seçip kütüphaneye alır. Vazgeçilirse null. */
export async function pickAndImport(projectId: string, kind: "image" | "video" | "audio"): Promise<Asset | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const ext = {
    image: ["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp"],
    video: ["mp4", "webm", "mov", "m4v", "mkv"],
    audio: ["mp3", "wav", "ogg", "m4a", "flac"],
  }[kind];
  const path = await open({ multiple: false, directory: false, filters: [{ name: kind, extensions: ext }] });
  if (typeof path !== "string") return null;
  return invoke<Asset>("import_path", { projectId, path });
}

export async function importUrl(projectId: string, url: string): Promise<Asset> {
  if (!isDesktop) {
    return { id: crypto.randomUUID(), project_id: projectId, rel_path: url, abs_path: url, name: url, kind: "image", mime: "image/*" };
  }
  return invoke<Asset>("import_url", { projectId, url });
}

export async function extractFrame(projectId: string, relPath: string, which: "first" | "last"): Promise<Asset> {
  return invoke<Asset>("extract_frame", { projectId, relPath, which });
}
