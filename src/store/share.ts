/**
 * Paylaşım: proje linki (braincanvas://proje/<id>) ve proje paketi (.bcproj).
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as api from "../lib/backend";
import { isDesktop } from "../lib/backend";
import { toast } from "../ui/Toast";
import { useCanvas } from "./canvasStore";
import { flushSave, openProject, useSession } from "./session";

export const projectLink = (id: string) => `braincanvas://proje/${id}`;

export async function copyLink() {
  const id = useCanvas.getState().projectId;
  if (!id) return;
  await navigator.clipboard.writeText(projectLink(id));
  toast("Proje linki kopyalandı. Aynı veri klasörüne (ör. paylaşılan Drive) erişen biri açabilir.");
}

/** Bağlantıdaki projeyi açar. */
export async function openLink(url: string) {
  const m = url.match(/^braincanvas:\/\/proje\/([\w-]+)/i);
  if (!m) return toast("Bu bağlantı tanınmadı.");
  const projects = await api.listProjects();
  useSession.setState({ projects });
  const p = projects.find((x) => x.id === m[1]);
  if (!p) return toast("Bu proje bu veri klasöründe yok. Proje paketi (.bcproj) ile paylaşılabilir.");
  if (p.id !== useCanvas.getState().projectId) await openProject(p);
}

export async function exportPackage() {
  const { projectId, projectName } = useCanvas.getState();
  if (!projectId || !isDesktop) return;
  await flushSave();
  const { save } = await import("@tauri-apps/plugin-dialog");
  const safe = projectName.replace(/[<>:"/\\|?*]/g, "_").trim() || "proje";
  const dest = await save({ title: "Proje paketini kaydet", defaultPath: `${safe}.bcproj`, filters: [{ name: "BRAIN CANVAS paketi", extensions: ["bcproj"] }] });
  if (!dest) return;
  try {
    const n = await invoke<number>("export_package", { projectId, name: projectName, dest });
    toast(`Paket kaydedildi (${n} dosya).`);
  } catch (e) {
    toast(`Paket kaydedilemedi: ${e}`);
  }
}

export async function importPackage(path?: string) {
  if (!isDesktop) return;
  let p = path;
  if (!p) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ title: "Proje paketini aç", multiple: false, filters: [{ name: "BRAIN CANVAS paketi", extensions: ["bcproj"] }] });
    if (typeof r !== "string") return;
    p = r;
  }
  try {
    const proj = await invoke<api.Project>("import_package", { path: p });
    useSession.setState({ projects: await api.listProjects() });
    await openProject(proj);
    toast(`"${proj.name}" açıldı.`);
  } catch (e) {
    toast(`Paket açılamadı: ${e}`);
  }
}

let started = false;
export async function startLinks() {
  if (!isDesktop || started) return;
  started = true;
  await listen<string>("deep-link", (e) => void openLink(e.payload));
  const first = await invoke<string | null>("pending_link").catch(() => null);
  if (first) void openLink(first);
}
