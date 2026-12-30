import { Bookmark, LayoutTemplate, PenTool, Search, StickyNote, Type, Zap, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CARD_ICONS } from "../cards/Cards";
import { CARD_KINDS, CARD_SPECS, type CardKind } from "../cards/cardTypes";
import { useLibrary, type SavedPrompt, type Skill, type Template } from "../library/library";
import "./addMenu.css";

export type MenuPick = CardKind | "text" | "note" | "tldraw" | `skill:${string}` | `template:${string}` | `prompt:${string}`;

type Lib = { skills: Skill[]; templates: Template[]; prompts: SavedPrompt[] };

type Item = {
  key: string;
  pick?: MenuPick;
  label: string;
  group: string;
  icon: LucideIcon;
  keywords?: string;
  hint?: string;
};

const GROUP_ORDER = ["Üretim", "Referanslar", "Ses", "Araçlar", "Şablonlar", "Kayıtlı prompt'lar", "Skill'ler"];
/** Aramasız görünümde uzun gruplardan gösterilen satır sayısı (tamamı aramayla bulunur). */
const GROUP_CAP: Record<string, number> = { "Skill'ler": 4, "Kayıtlı prompt'lar": 5 };

function buildItems(only: CardKind[] | undefined, lib: Lib): Item[] {
  const kinds = only ?? CARD_KINDS;
  const items: Item[] = kinds.map((k) => ({
    key: k,
    pick: k,
    label: CARD_SPECS[k].label,
    group: CARD_SPECS[k].group,
    icon: CARD_ICONS[k],
    keywords: CARD_SPECS[k].keywords,
  }));
  if (!only) {
    items.push(
      { key: "text", pick: "text", label: "Metin", group: "Araçlar", icon: Type, keywords: "text yazı" },
      { key: "note", pick: "note", label: "Not", group: "Araçlar", icon: StickyNote, keywords: "sticky note" },
      { key: "tldraw", pick: "tldraw", label: "tldraw tahtası", group: "Araçlar", icon: PenTool, keywords: "tldraw tahta whiteboard çizim board" },
    );
    for (const t of lib.templates)
      items.push({ key: `t-${t.id}`, pick: `template:${t.id}`, label: t.name, group: "Şablonlar", icon: LayoutTemplate, keywords: "şablon template" });
    for (const p of lib.prompts)
      items.push({
        key: `p-${p.id}`,
        pick: `prompt:${p.id}`,
        label: p.name,
        group: "Kayıtlı prompt'lar",
        icon: Bookmark,
        keywords: `prompt kayıtlı ${p.tags} ${p.text.slice(0, 200)}`,
        hint: p.tags.split(",")[0]?.trim() || undefined,
      });
    for (const s of lib.skills)
      items.push({ key: `s-${s.name}`, pick: `skill:${s.name}`, label: s.name, group: "Skill'ler", icon: Zap, keywords: `skill ${s.description}` });
  }
  return items.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

/**
 * Aramalı kart menüsü. İki yerde kullanılır:
 *  - Palet: boş tuvale çift tıklama / sağ tık.
 *  - Bağlantı menüsü: kablo boşluğa bırakılınca, sadece uyumlu kartlarla.
 */
export function AddMenu({
  x,
  y,
  only,
  title,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  only?: CardKind[];
  title?: string;
  onPick: (p: MenuPick) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const skills = useLibrary((s) => s.skills);
  const templates = useLibrary((s) => s.templates);
  const prompts = useLibrary((s) => s.prompts);
  const all = useMemo(() => buildItems(only, { skills, templates, prompts }), [only, skills, templates, prompts]);
  const list = useMemo(() => {
    const s = q.trim().toLocaleLowerCase("tr");
    if (s) return all.filter((i) => `${i.label} ${i.keywords ?? ""}`.toLocaleLowerCase("tr").includes(s));
    const seen: Record<string, number> = {};
    return all.filter((i) => (seen[i.group] = (seen[i.group] ?? 0) + 1) <= (GROUP_CAP[i.group] ?? 99));
  }, [q, all]);
  const pickable = list.filter((i) => i.pick);

  useEffect(() => {
    const close = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    window.addEventListener("pointerdown", close, true);
    return () => window.removeEventListener("pointerdown", close, true);
  }, [onClose]);

  useEffect(() => setActive(0), [q]);

  // Ekrandan taşmasın.
  const style: React.CSSProperties = {
    left: Math.min(x, window.innerWidth - 270),
    top: Math.min(y, window.innerHeight - 420),
  };

  let lastGroup = "";
  return (
    <div className="add-menu chrome-panel" ref={ref} style={style} onPointerDown={(e) => e.stopPropagation()}>
      {title && <div className="add-title">{title}</div>}
      <label className="add-search">
        <Search size={14} className="no-chrome" />
        <input
          autoFocus
          placeholder="Ara"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, pickable.length - 1));
            else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
            else if (e.key === "Enter" && pickable[active]) onPick(pickable[active].pick!);
          }}
        />
      </label>
      <div className="add-list">
        {list.length === 0 && <div className="add-empty serif-font">Bulunamadı</div>}
        {list.map((it) => {
          const head = it.group !== lastGroup && !only ? <div className="add-group">{it.group}</div> : null;
          lastGroup = it.group;
          const Icon = it.icon;
          const isActive = it.pick && pickable[active]?.key === it.key;
          return (
            <div key={it.key}>
              {head}
              <button
                className={`add-item ${isActive ? "is-active" : ""}`}
                disabled={!it.pick}
                onMouseEnter={() => it.pick && setActive(pickable.indexOf(it))}
                onClick={() => it.pick && onPick(it.pick)}
              >
                <span className="add-icon">
                  <Icon size={14} />
                </span>
                <span>{it.label}</span>
                {it.hint && <span className="add-hint">{it.hint}</span>}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
