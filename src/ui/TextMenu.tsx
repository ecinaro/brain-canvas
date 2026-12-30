import { useEffect, useState } from "react";
import { toast } from "./Toast";

type Menu = { x: number; y: number; selection: string; message: string };

/** Right-click menu for text outside inputs: copy the selection or the whole chat message. */
export function TextMenu() {
  const [menu, setMenu] = useState<Menu | null>(null);

  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return; // native menu stays there
      const sel = window.getSelection();
      let selection = sel?.toString() ?? "";
      // Tuvalde: yalnızca tıklanan kartın içindeki seçili yazı sayılır, yoksa tuval menüsü açılsın.
      const flowItem = t.closest(".react-flow__node, .react-flow__pane");
      if (flowItem && !(sel?.anchorNode && flowItem.contains(sel.anchorNode))) selection = "";
      const msg = t.closest<HTMLElement>(".chat-user, .chat-assistant, .chat-bot");
      const message = msg?.innerText.trim() ?? "";
      if (!selection && !message) return;
      e.preventDefault();
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY, selection, message });
    };
    const close = () => setMenu(null);
    window.addEventListener("contextmenu", onMenu, true);
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("contextmenu", onMenu, true);
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, []);

  if (!menu) return null;
  const copy = (text: string) => {
    setMenu(null);
    navigator.clipboard.writeText(text).then(
      () => toast("Kopyalandı."),
      () => toast("Kopyalanamadı."),
    );
  };
  return (
    <div
      className="menu chrome-panel text-menu"
      style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 90) }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {menu.selection && (
        <button className="menu-item" onClick={() => copy(menu.selection)}>
          <span>Kopyala</span>
          <kbd>Ctrl C</kbd>
        </button>
      )}
      {menu.message && (
        <button className="menu-item" onClick={() => copy(menu.message)}>
          <span>Mesajın tamamını kopyala</span>
        </button>
      )}
    </div>
  );
}
