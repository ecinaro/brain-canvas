/**
 * Oturum: veri klasörü, projeler ve tuvalin canvas.db'ye otomatik kaydı.
 * Tuval belgesi biçimi: { format: 1, nodes, edges }. Yeni alanlar bu biçimi bozmaz.
 */
import { create } from "zustand";
import { isCardKind, mediaKindFor } from "../cards/cardTypes";
import * as api from "../lib/backend";
import { clean, cleanEdges, FRAME_Z, useCanvas } from "./canvasStore";
import { applyPending, startJobs } from "./jobs";
import type { CanvasEdge, CanvasNode } from "./types";

export const DOC_FORMAT = 1;
const LEGACY_KEY = "braincanvas:v1:canvas"; // Aşama 1A'da tarayıcı deposundaki tuval

type SessionState = {
  status: "loading" | "setup" | "ready" | "error";
  error: string | null;
  setup: api.Setup | null;
  projects: api.Project[];
};

export const useSession = create<SessionState>(() => ({
  status: "loading",
  error: null,
  setup: null,
  projects: [],
}));

const fail = (e: unknown) => useSession.setState({ status: "error", error: String(e) });

export async function boot() {
  try {
    const setup = await api.getSetup();
    useSession.setState({ setup });
    if (!setup.data_dir) {
      useSession.setState({ status: "setup" });
      return;
    }
    await openLatestProject();
  } catch (e) {
    fail(e);
  }
}

export async function chooseDataDir(path: string) {
  try {
    const setup = await api.chooseDataDir(path);
    useSession.setState({ setup: { ...(useSession.getState().setup ?? setup), ...setup } });
    await openLatestProject();
  } catch (e) {
    fail(e);
  }
}

async function openLatestProject() {
  if (api.isDesktop) {
    // Her gün kendi projesinde: uygulama o günün projesiyle açılır, eskiler Projeler listesinde durur.
    const today = await api.dailyProject();
    await migrateLegacy(today.id);
    useSession.setState({ projects: await api.listProjects() });
    await openProject(today);
  } else {
    let projects = await api.listProjects();
    if (projects.length === 0) {
      const p = await api.createProject("DENEME");
      await migrateLegacy(p.id);
      projects = await api.listProjects();
    }
    useSession.setState({ projects });
    await openProject(projects[0]);
  }
  useSession.setState({ status: "ready" });
  void startJobs();
}

/** Klasör adı tarih olan proje günlük projedir. */
export const isDaily = (p: api.Project | undefined) => !!p && /^\d{4}-\d{2}-\d{2}$/.test(p.dir_name);

/** Bugünün projesi açık değilse açar (gece yarısını geçince ya da başka proje açıkken). */
export async function openToday() {
  await flushSave();
  const today = await api.dailyProject();
  if (useCanvas.getState().projectId !== today.id) {
    useSession.setState({ projects: await api.listProjects() });
    await openProject(today);
  }
  return today;
}

/** Aşama 1A'da çizilenler kaybolmasın: ilk projeye taşınır. */
async function migrateLegacy(projectId: string) {
  const raw = localStorage.getItem(LEGACY_KEY);
  if (!raw) return;
  try {
    const old = JSON.parse(raw) as { nodes?: CanvasNode[]; edges?: CanvasEdge[] };
    await api.saveCanvas(projectId, JSON.stringify({ format: DOC_FORMAT, nodes: old.nodes ?? [], edges: old.edges ?? [] }));
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* bozuk eski kayıt: yok say */
  }
}

const DRAWING_TYPES = new Set(["shape", "stroke", "text", "note", "frame", "tldraw"]);

/**
 * Sürüm toleransı: yeni bir sürümden gelen, bu sürümün tanımadığı kart türü "yüklenemedi" olmaz;
 * medyası varsa medya kartı, yoksa metin (prompt) kartı olarak açılır. Orijinal tür saklanır.
 */
function tolerate(n: CanvasNode): CanvasNode {
  // A card an older version could not read gets its real type back once this version knows it.
  const was = (n.data as { unknownType?: string }).unknownType;
  if (was && (DRAWING_TYPES.has(was) || isCardKind(was))) {
    const { unknownType: _u, ...rest } = n.data as Record<string, unknown>;
    if (was === "tldraw") delete rest.text; // only the placeholder JSON lived here
    return { ...n, type: was, data: rest } as CanvasNode;
  }
  if (!n.type || DRAWING_TYPES.has(n.type) || isCardKind(n.type)) return n;
  const d = n.data as Record<string, unknown> & { media?: { mime?: string }; text?: string; title?: string };
  const mk = d.media?.mime ? mediaKindFor(d.media.mime) : null;
  const text = typeof d.text === "string" ? d.text : JSON.stringify(d, null, 1).slice(0, 600);
  return {
    ...n,
    type: mk ?? "prompt",
    data: { ...d, text: mk ? d.text : text, title: d.title ?? `${n.type} (yeni sürüm kartı)`, unknownType: n.type },
  } as CanvasNode;
}

/** Belgeyi okur; tanımadığı alanları korur, eksikleri tamamlar. */
export function parseDoc(raw: string | null): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  if (!raw) return { nodes: [], edges: [] };
  try {
    const doc = JSON.parse(raw) as { nodes?: CanvasNode[]; edges?: CanvasEdge[] };
    const nodes = (doc.nodes ?? [])
      .filter((n) => n && n.id && n.position)
      .map((n) => ({ ...n, data: n.data ?? {} }) as CanvasNode)
      .filter((n) => !(n.type === "text" && !(n.data as { text?: string }).text?.trim()))
      .map(tolerate)
      .map((n) => (n.type === "frame" ? { ...n, zIndex: FRAME_Z } : n));
    const ids = new Set(nodes.map((n) => n.id));
    const edges = (doc.edges ?? []).filter((e) => ids.has(e.source) && ids.has(e.target));
    return { nodes, edges };
  } catch {
    return { nodes: [], edges: [] };
  }
}

export async function openProject(p: api.Project) {
  await flushSave();
  const { nodes, edges } = parseDoc(await api.loadCanvas(p.id));
  useCanvas.getState().setProject(p.id, p.name, nodes, edges);
  // Bu projede, uygulama kapalıyken biten üretimleri kartlara işle.
  await applyPending(p.id).catch(() => undefined);
}

export async function newProject(name = "YENİ PROJE") {
  await flushSave();
  const p = await api.createProject(name);
  useSession.setState({ projects: await api.listProjects() });
  await openProject(p);
}

export async function renameCurrent(name: string) {
  const { projectId } = useCanvas.getState();
  useCanvas.getState().setProjectName(name);
  if (!projectId) return;
  await api.renameProject(projectId, name);
  useSession.setState({ projects: await api.listProjects() });
}

/* ---------- Otomatik kayıt ---------- */

let timer: number | undefined;
let pending: (() => Promise<void>) | null = null;

export async function flushSave() {
  window.clearTimeout(timer);
  const job = pending;
  pending = null;
  if (job) await job();
}

useCanvas.subscribe((s, prev) => {
  if (!s.projectId || s.projectId !== prev.projectId) return;
  if (s.nodes === prev.nodes && s.edges === prev.edges) return;
  const projectId = s.projectId;
  pending = async () => {
    const st = useCanvas.getState();
    const doc = JSON.stringify({ format: DOC_FORMAT, nodes: clean(st.nodes), edges: cleanEdges(st.edges) });
    try {
      await api.saveCanvas(projectId, doc);
    } catch (e) {
      console.error("Kayıt başarısız", e);
    }
  };
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void flushSave(), 600);
});

window.addEventListener("beforeunload", () => void flushSave());
