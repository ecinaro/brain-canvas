/**
 * Kütüphane: kayıtlı prompt'lar, şablonlar ve skill listesi (tüm projelerde ortak, canvas.db'de).
 */
import { invoke } from "@tauri-apps/api/core";
import type { XYPosition } from "@xyflow/react";
import { create } from "zustand";
import { CARD_SPECS, inHandle, outHandle, type CardData } from "../cards/cardTypes";
import { isDesktop } from "../lib/backend";
import { clean, cleanEdges, FRAME_Z, newId, useCanvas } from "../store/canvasStore";
import type { CanvasEdge, CanvasNode } from "../store/types";

export type SavedPrompt = { id: string; name: string; text: string; tags: string; uses: number; updated_at: string };
export type Template = { id: string; name: string; doc: string; created_at: string; builtin?: boolean };
export type Skill = { name: string; description: string };

type LibState = { prompts: SavedPrompt[]; templates: Template[]; skills: Skill[]; loaded: boolean };

export const useLibrary = create<LibState>(() => ({ prompts: [], templates: [], skills: [], loaded: false }));

const BROWSER_KEY = "braincanvas:library";
const browserLib = (): { prompts: SavedPrompt[]; templates: Template[] } => {
  try {
    return JSON.parse(localStorage.getItem(BROWSER_KEY) ?? "") ?? { prompts: [], templates: [] };
  } catch {
    return { prompts: [], templates: [] };
  }
};
const saveBrowser = () => {
  const { prompts, templates } = useLibrary.getState();
  localStorage.setItem(BROWSER_KEY, JSON.stringify({ prompts, templates: templates.filter((t) => !t.builtin) }));
};

export async function loadLibrary() {
  if (!isDesktop) {
    const b = browserLib();
    useLibrary.setState({ prompts: b.prompts, templates: [...BUILTIN, ...b.templates], loaded: true });
    return;
  }
  const [prompts, templates, skills] = await Promise.all([
    invoke<SavedPrompt[]>("list_prompts").catch(() => []),
    invoke<Template[]>("list_templates").catch(() => []),
    invoke<Skill[]>("list_skills").catch(() => []),
  ]);
  const names = new Set(templates.map((t) => t.name));
  useLibrary.setState({ prompts, templates: [...BUILTIN.filter((b) => !names.has(b.name)), ...templates], skills, loaded: true });
}

/* ---------- Prompt'lar ---------- */

/** Metindeki {degisken} adları (tekrarsız, sırasıyla). */
export const variablesOf = (text: string) => [...new Set([...text.matchAll(/\{([^{}\n]{1,40})\}/g)].map((m) => m[1].trim()))];

export const fillVars = (text: string, vals: Record<string, string>) =>
  text.replace(/\{([^{}\n]{1,40})\}/g, (all, k: string) => (vals[k.trim()]?.trim() ? vals[k.trim()].trim() : all));

export async function savePrompt(name: string, text: string, tags: string[] = [], id?: string): Promise<SavedPrompt> {
  const tagStr = tags.map((t) => t.trim()).filter(Boolean).join(", ");
  let saved: SavedPrompt;
  if (isDesktop) {
    saved = await invoke<SavedPrompt>("save_prompt", { id: id ?? null, name, text, tags: tagStr });
  } else {
    saved = { id: id ?? newId(), name, text, tags: tagStr, uses: 0, updated_at: new Date().toISOString() };
  }
  useLibrary.setState((s) => ({ prompts: [saved, ...s.prompts.filter((p) => p.id !== saved.id)] }));
  if (!isDesktop) saveBrowser();
  return saved;
}

export async function deletePrompt(id: string) {
  if (isDesktop) await invoke("delete_item", { table: "prompts", id });
  useLibrary.setState((s) => ({ prompts: s.prompts.filter((p) => p.id !== id) }));
  if (!isDesktop) saveBrowser();
}

export function notePromptUse(id: string) {
  if (isDesktop) void invoke("use_prompt", { id });
}

export function findPrompts(q: string): SavedPrompt[] {
  const all = useLibrary.getState().prompts;
  const t = q.trim().toLocaleLowerCase("tr");
  if (!t) return all;
  return all.filter((p) => `${p.name} ${p.tags} ${p.text}`.toLocaleLowerCase("tr").includes(t));
}

/* ---------- Şablonlar ---------- */

type TemplateDoc = { format: 1; nodes: CanvasNode[]; edges: CanvasEdge[] };

/** Kartları (ve aralarındaki kabloları) şablon olarak kaydeder. Konumlar sol üste göre göreli. */
export async function saveTemplate(name: string, ids: string[]): Promise<Template> {
  const { nodes, edges } = useCanvas.getState();
  const pick = clean(nodes.filter((n) => ids.includes(n.id)));
  if (!pick.length) throw new Error("Şablon için kart seçilmedi.");
  const minX = Math.min(...pick.map((n) => n.position.x));
  const minY = Math.min(...pick.map((n) => n.position.y));
  const set = new Set(ids);
  const doc: TemplateDoc = {
    format: 1,
    nodes: pick.map((n) => {
      // Üretim sonuçları şablona girmez (dosyalar projede kalır); girdiler ve ayarlar girer.
      const { results: _r, sel: _s, ...data } = n.data as CardData;
      return { ...n, position: { x: n.position.x - minX, y: n.position.y - minY }, data } as CanvasNode;
    }),
    edges: cleanEdges(edges.filter((e) => set.has(e.source) && set.has(e.target))),
  };
  const raw = JSON.stringify(doc);
  let t: Template;
  if (isDesktop) t = await invoke<Template>("save_template", { name, doc: raw });
  else t = { id: newId(), name, doc: raw, created_at: new Date().toISOString() };
  useLibrary.setState((s) => ({ templates: [...s.templates.filter((x) => x.name !== name), t] }));
  if (!isDesktop) saveBrowser();
  return t;
}

export async function deleteTemplate(id: string) {
  if (isDesktop) await invoke("delete_item", { table: "templates", id });
  useLibrary.setState((s) => ({ templates: s.templates.filter((t) => t.id !== id) }));
  if (!isDesktop) saveBrowser();
}

export function templateVars(t: Template): string[] {
  try {
    const doc = JSON.parse(t.doc) as TemplateDoc;
    return [
      ...new Set(
        doc.nodes.flatMap((n) => {
          const d = n.data as { text?: string; title?: string; label?: string };
          return [d.text, d.title, d.label].filter(Boolean).flatMap((s) => variablesOf(s!));
        }),
      ),
    ];
  } catch {
    return [];
  }
}

/** Şablonu tuvale yerleştirir; {degisken} alanlarını doldurur. Yeni kart kimliklerini döner. */
export function placeTemplate(t: Template, at: XYPosition, vals: Record<string, string> = {}): string[] {
  const doc = JSON.parse(t.doc) as TemplateDoc;
  const map = new Map<string, string>();
  for (const n of doc.nodes) map.set(n.id, newId());
  const st = useCanvas.getState();
  st.commit();
  let z = st.nodes.reduce((m, n) => (n.type === "frame" ? m : Math.max(m, n.zIndex ?? 0)), 0);
  const fresh = doc.nodes.map((n) => {
    const d = { ...(n.data as Record<string, unknown>) };
    for (const k of ["text", "title", "label"]) if (typeof d[k] === "string") d[k] = fillVars(d[k] as string, vals);
    return {
      ...structuredClone(n),
      id: map.get(n.id)!,
      position: { x: at.x + n.position.x, y: at.y + n.position.y },
      zIndex: n.type === "frame" ? FRAME_Z : ++z,
      selected: true,
      data: d,
    } as CanvasNode;
  });
  const freshEdges = doc.edges
    .filter((e) => map.has(e.source) && map.has(e.target))
    .map((e) => ({ ...e, id: newId(), source: map.get(e.source)!, target: map.get(e.target)! }));
  useCanvas.setState({
    nodes: [...st.nodes.map((n) => (n.selected ? ({ ...n, selected: false } as CanvasNode) : n)), ...fresh],
    edges: [...st.edges, ...freshEdges],
  });
  return fresh.map((n) => n.id);
}

/* ---------- Hazır şablon: Karakter kağıdı ---------- */

function characterSheet(): Template {
  const ref = "ref";
  const prompt = "prompt";
  const views = [
    ["Ön", "front view, full body, neutral pose"],
    ["Yan", "side profile view, full body"],
    ["Arka", "back view, full body"],
    ["Yakın plan", "close-up portrait, head and shoulders, detailed face"],
  ];
  const gen = CARD_SPECS.imageGen;
  const nodes = [
    { id: ref, type: "image", position: { x: 0, y: 180 }, width: 300, height: 300, data: { title: "Referans görsel" } },
    {
      id: prompt,
      type: "prompt",
      position: { x: 0, y: 0 },
      width: 300,
      height: 150,
      data: { title: "Karakter", text: "{karakter}, character sheet, consistent design, plain light grey studio background" },
    },
    ...views.map(([label, view], i) => ({
      id: `v${i}`,
      type: "imageGen",
      position: { x: 420 + i * (gen.width + 40), y: 0 },
      width: gen.width,
      height: gen.height,
      data: { title: `${label} görünüm`, text: view, params: { aspect_ratio: i === 3 ? "1:1" : "3:4" } },
    })),
  ] as CanvasNode[];
  const edges: CanvasEdge[] = views.flatMap((_, i) => [
    { id: `e-p${i}`, source: prompt, target: `v${i}`, sourceHandle: outHandle("text"), targetHandle: inHandle("text"), type: "chrome", data: { port: "text" } },
    { id: `e-r${i}`, source: ref, target: `v${i}`, sourceHandle: outHandle("image"), targetHandle: inHandle("image"), type: "chrome", data: { port: "image" } },
  ]);
  return {
    id: "builtin-karakter-kagidi",
    name: "Karakter kağıdı",
    doc: JSON.stringify({ format: 1, nodes, edges }),
    created_at: "",
    builtin: true,
  };
}

const BUILTIN: Template[] = [characterSheet()];
