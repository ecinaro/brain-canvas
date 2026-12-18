import { useReactFlow, type XYPosition } from "@xyflow/react";
import { useEffect, useRef } from "react";
import { mediaKindFor } from "../cards/cardTypes";
import { importFile, importUrl, type Asset } from "../lib/backend";
import { newId, useCanvas } from "../store/canvasStore";
import type { CanvasNode } from "../store/types";
import { toast } from "../ui/Toast";

/** Uygulama içi kopyalama, sistem panosuna bu işaretle yazılır (projeler arası da çalışır). */
export const CLIP_MARK = "braincanvas:nodes:";
/** Assets sayfasından tuvale sürüklenen dosyanın veri türü. */
export const ASSET_DRAG = "application/x-braincanvas-asset";

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);

const URL_RE = /^https?:\/\/\S+$/i;

function placeAsset(a: Asset, pos: XYPosition) {
  const kind = mediaKindFor(a.mime);
  if (!kind) {
    toast(`Bu dosya türü henüz kart olamıyor: ${a.name}`);
    return;
  }
  useCanvas.getState().addCard(kind, pos, { media: { path: a.rel_path, name: a.name, mime: a.mime }, title: a.name });
}

/** Dışarıdan sürükle-bırak ve yapıştırma: dosya, tarayıcıdan görsel, bağlantı, düz metin. */
export function useDropPaste(wrapRef: React.RefObject<HTMLDivElement | null>) {
  const rf = useReactFlow<CanvasNode>();
  const pointer = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const flowAt = (x: number, y: number) => rf.screenToFlowPosition({ x, y });
    const center = () => {
      const r = el.getBoundingClientRect();
      return pointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    const importFiles = async (files: File[], at: { x: number; y: number }) => {
      const pid = useCanvas.getState().projectId;
      if (!pid) return;
      for (const [i, f] of files.entries()) {
        try {
          const a = await importFile(pid, f, f.name || `yapistirilan.${(f.type.split("/")[1] ?? "bin").replace("jpeg", "jpg")}`);
          placeAsset(a, flowAt(at.x + i * 36, at.y + i * 36));
        } catch (e) {
          toast(`Dosya alınamadı: ${e}`);
        }
      }
    };

    const importLink = async (url: string, at: { x: number; y: number }) => {
      const pid = useCanvas.getState().projectId;
      if (!pid) return;
      try {
        const a = await importUrl(pid, url);
        if (mediaKindFor(a.mime)) return placeAsset(a, flowAt(at.x, at.y));
      } catch {
        /* medya değilse bağlantı metin olarak kalır */
      }
      useCanvas.getState().addCard("prompt", flowAt(at.x, at.y), { text: url });
    };

    const textCard = (text: string, at: { x: number; y: number }) =>
      useCanvas.getState().addCard("prompt", flowAt(at.x, at.y), { text });

    /* ---------- Sürükle-bırak ---------- */
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      el.classList.add("is-drop-target");
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.target === el || !el.contains(e.relatedTarget as Node)) el.classList.remove("is-drop-target");
    };
    const onDrop = (e: DragEvent) => {
      el.classList.remove("is-drop-target");
      const dt = e.dataTransfer;
      if (!dt) return;
      e.preventDefault();
      const at = { x: e.clientX, y: e.clientY };
      // Assets sayfasından sürüklenen dosya: kopyalanmaz, kütüphanedeki yerinden kullanılır.
      const own = dt.getData(ASSET_DRAG);
      if (own) {
        try {
          const a = JSON.parse(own) as { rel_path: string; name: string; mime: string; kunye?: unknown };
          const kind = mediaKindFor(a.mime);
          if (kind) useCanvas.getState().addCard(kind, flowAt(at.x, at.y), { media: { path: a.rel_path, name: a.name, mime: a.mime, ...(a.kunye ? { kunye: a.kunye as never } : {}) }, title: a.name });
        } catch {
          /* bozuk veri */
        }
        return;
      }
      const files = [...dt.files];
      if (files.length) return void importFiles(files, at);
      // Tarayıcıdan sürüklenen görsel: HTML içindeki <img src> en güveniliri.
      const html = dt.getData("text/html");
      const src = html.match(/<img[^>]+src="([^"]+)"/i)?.[1]?.replace(/&amp;/g, "&");
      const uri = src ?? dt.getData("text/uri-list").split("\n").find((l) => l && !l.startsWith("#"));
      if (uri && URL_RE.test(uri.trim())) return void importLink(uri.trim(), at);
      const text = dt.getData("text/plain");
      if (text.trim()) textCard(text, at);
    };

    /* ---------- Yapıştırma ---------- */
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      const cd = e.clipboardData;
      if (!cd) return;
      e.preventDefault();
      const at = center();
      const text = cd.getData("text/plain");

      if (text.startsWith(CLIP_MARK)) {
        pasteNodes(text.slice(CLIP_MARK.length));
        return;
      }
      const files = [...cd.files];
      if (files.length) return void importFiles(files, at);
      const t = text.trim();
      if (!t) return;
      if (URL_RE.test(t)) return void importLink(t, at);
      textCard(text, at);
    };

    const onMove = (e: PointerEvent) => (pointer.current = { x: e.clientX, y: e.clientY });
    const onLeave = () => (pointer.current = null);

    el.addEventListener("dragover", onDragOver);
    el.addEventListener("dragleave", onDragLeave);
    el.addEventListener("drop", onDrop);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    window.addEventListener("paste", onPaste);
    return () => {
      el.removeEventListener("dragover", onDragOver);
      el.removeEventListener("dragleave", onDragLeave);
      el.removeEventListener("drop", onDrop);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("paste", onPaste);
    };
  }, [rf, wrapRef]);
}

/** Uygulama içi kopyalanan nesneleri yeni kimliklerle, aralarındaki kablolarla birlikte yapıştırır. */
function pasteNodes(json: string) {
  let payload: { nodes: CanvasNode[]; edges: { source: string; target: string; sourceHandle?: string; targetHandle?: string }[] };
  try {
    payload = JSON.parse(json);
  } catch {
    return;
  }
  const st = useCanvas.getState();
  st.commit();
  const map = new Map<string, string>();
  const nodes = payload.nodes.map((n) => {
    const id = newId();
    map.set(n.id, id);
    return { ...n, id, position: { x: n.position.x + 32, y: n.position.y + 32 }, selected: true } as CanvasNode;
  });
  const edges = payload.edges
    .filter((e) => map.has(e.source) && map.has(e.target))
    .map((e) => ({ ...e, id: newId(), source: map.get(e.source)!, target: map.get(e.target)!, type: "chrome" }));
  useCanvas.setState({
    nodes: [...st.nodes.map((n) => ({ ...n, selected: false }) as CanvasNode), ...nodes],
    edges: [...st.edges, ...edges],
  });
  // Bir sonraki yapıştırma biraz daha kaysın.
  void navigator.clipboard.writeText(CLIP_MARK + JSON.stringify({ nodes, edges }));
}
