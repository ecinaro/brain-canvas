import { useReactFlow } from "@xyflow/react";
import { useEffect, useRef } from "react";
import { clean, cleanEdges, newId, useCanvas } from "../store/canvasStore";
import type { CanvasNode, FrameNode, Tool } from "../store/types";
import { FIT_OPTIONS } from "./fit";
import { CLIP_MARK } from "./useDropPaste";

const TOOL_KEYS: Record<string, Tool> = {
  v: "select",
  h: "hand",
  p: "pen",
  e: "eraser",
  s: "shape",
  t: "text",
  n: "note",
  f: "frame",
};

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable || !!t.closest(".tldraw-card-body"));

/** Klavye kısayolları. Space basılı mı bilgisini döndürür (tutup kaydırma için). */
export function useShortcuts() {
  const rf = useReactFlow<CanvasNode>();
  const spaceDown = useRef(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const st = useCanvas.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Tarayıcının kendi sayfa yakınlaştırmasını her durumda engelle.
      if (ctrl && (key === "+" || key === "=" || key === "-" || key === "0")) {
        e.preventDefault();
        if (key === "-") rf.zoomOut({ duration: 160 });
        else if (key === "0") rf.zoomTo(1, { duration: 160 });
        else rf.zoomIn({ duration: 160 });
        return;
      }

      if (isTyping(e.target)) return;

      if (e.code === "Space") {
        spaceDown.current = true;
        document.body.classList.add("space-pan");
        if (!e.repeat) e.preventDefault();
        return;
      }

      const selected = st.nodes.filter((n) => n.selected);

      if (ctrl) {
        // Seçili yazı varsa (sohbet, kart metni) tarayıcının kendi kopyalaması çalışsın.
        if (key === "c" && window.getSelection()?.toString()) return;
        if (key === "z" && !e.shiftKey) st.undo();
        else if (key === "y" || (key === "z" && e.shiftKey)) st.redo();
        else if (key === "d") st.duplicate(selected.map((n) => n.id));
        else if (key === "a") st.selectAll();
        else if (key === "c" && selected.length) {
          // Sistem panosuna yazılır; yapıştırma "paste" olayıyla gelir (useDropPaste).
          const ids = new Set(selected.map((n) => n.id));
          const edges = st.edges.filter((ed) => ids.has(ed.source) && ids.has(ed.target));
          void navigator.clipboard.writeText(CLIP_MARK + JSON.stringify({ nodes: clean(selected), edges: cleanEdges(edges) }));
        } else if (key === "v") return; // tarayıcının yapıştırma olayı çalışsın
        else if (key === "g" && selected.length) groupIntoFrame(selected);
        else return;
        e.preventDefault();
        return;
      }

      if (e.shiftKey && e.code === "Digit1") {
        rf.fitView(FIT_OPTIONS);
        e.preventDefault();
        return;
      }

      if (e.key === "Escape") {
        st.setTool("select");
        st.setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
        return;
      }

      if (!e.altKey && !e.shiftKey && TOOL_KEYS[key]) {
        st.setTool(TOOL_KEYS[key]);
        e.preventDefault();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        spaceDown.current = false;
        document.body.classList.remove("space-pan");
      }
    };

    const onBlur = () => {
      spaceDown.current = false;
      document.body.classList.remove("space-pan");
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [rf]);

  return spaceDown;
}

/** Ctrl+G: seçili nesneleri çevreleyen bir frame oluşturur. */
function groupIntoFrame(selected: CanvasNode[]) {
  const pad = 32;
  const boxes = selected.map((n) => ({
    x: n.position.x,
    y: n.position.y,
    w: n.measured?.width ?? n.width ?? 0,
    h: n.measured?.height ?? n.height ?? 0,
  }));
  const x = Math.min(...boxes.map((b) => b.x)) - pad;
  const y = Math.min(...boxes.map((b) => b.y)) - pad;
  const w = Math.max(...boxes.map((b) => b.x + b.w)) - x + pad;
  const h = Math.max(...boxes.map((b) => b.y + b.h)) - y + pad;
  const frame: FrameNode = { id: newId(), type: "frame", position: { x, y }, width: w, height: h, data: { label: "Grup" } };
  useCanvas.getState().addNode(frame);
}
