import { invoke } from "@tauri-apps/api/core";
import { toast } from "../ui/Toast";
import { isDesktop } from "./backend";

/** Dosya türüne göre dışa aktarma biçimleri; ilk sıradaki varsayılan. */
export function exportFormats(mime: string): string[] {
  if (mime.startsWith("video/")) return ["mp4", "webm", "gif"];
  if (mime.startsWith("audio/")) return ["mp3", "wav"];
  if (mime === "image/svg+xml") return ["svg", "png"];
  if (mime === "image/gif") return ["gif", "mp4"];
  return ["png", "jpg", "webp"];
}

const LABEL: Record<string, string> = {
  png: "PNG (şeffaflık korunur)",
  jpg: "JPG",
  webp: "WebP",
  svg: "SVG",
  gif: "GIF",
  mp4: "MP4",
  webm: "WebM",
  mp3: "MP3",
  wav: "WAV",
};

/** Kaydet penceresi açar; seçilen uzantı farklıysa çekirdek FFmpeg ile dönüştürür. */
export async function exportMedia(relPath: string, name: string, mime: string) {
  if (!isDesktop) return toast("Dışa aktarma masaüstü uygulamasında çalışır.");
  const { save } = await import("@tauri-apps/plugin-dialog");
  const formats = exportFormats(mime);
  const base = name.replace(/\.[^.]+$/, "");
  const dest = await save({
    title: "Dışa aktar",
    defaultPath: `${base}.${formats[0]}`,
    filters: formats.map((f) => ({ name: LABEL[f] ?? f.toUpperCase(), extensions: [f] })),
  });
  if (!dest) return;
  try {
    await invoke("export_asset", { relPath, dest });
    toast(`Dışa aktarıldı: ${dest.split(/[\\/]/).pop()}`);
  } catch (e) {
    toast(String(e));
  }
}
