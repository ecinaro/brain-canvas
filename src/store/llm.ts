/** LLM Asistan kartının çalıştırılması: elle ya da zincirin bir adımı olarak. */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { loadModels, useModels, type ModelProvider } from "../agent/models";
import type { CardData } from "../cards/cardTypes";
import { useCanvas } from "./canvasStore";
import { gatherInputs } from "./jobs";

/** Çalışan kartlar (sayfa değişse de sürsün diye bileşenin dışında). */
export const useLlm = create<{ ids: Record<string, boolean> }>(() => ({ ids: {} }));
const setRunning = (id: string, on: boolean) => useLlm.setState((s) => ({ ids: { ...s.ids, [id]: on } }));

/** Kartın sağlayıcısı ve modeli; seçilmediyse o sağlayıcının en ucuzu. */
export function llmModelOf(d: CardData) {
  const provider = (d.llm as ModelProvider | undefined) ?? "claude";
  const list = useModels.getState().lists[provider];
  return { provider, model: d.llmModel && list?.some((m) => m.id === d.llmModel) ? d.llmModel : list?.[0]?.id };
}

export function llmPrompt(id: string, pending?: Set<string>) {
  const d = useCanvas.getState().nodes.find((n) => n.id === id)?.data as CardData | undefined;
  const g = gatherInputs(id, pending);
  return { images: g.images, prompt: [...g.texts, (d?.text ?? "").trim()].filter(Boolean).join("\n\n") };
}

/** Sorar ve cevabı karta yazar; olmazsa hata fırlatır. */
export async function askLlm(id: string) {
  const { projectId, nodes } = useCanvas.getState();
  const node = nodes.find((n) => n.id === id);
  if (!node) throw new Error("Kart silinmiş.");
  if (useLlm.getState().ids[id]) throw new Error("Bu kart zaten çalışıyor.");
  const { prompt, images } = llmPrompt(id);
  if (!prompt) throw new Error("Bir talimat yaz ya da bir metin kartı bağla.");
  setRunning(id, true);
  try {
    await loadModels();
    const { provider, model } = llmModelOf(node.data as CardData);
    const answer = await invoke<string>("llm_ask", { card: id, provider, model: model ?? null, prompt, images });
    if (useCanvas.getState().projectId !== projectId) throw new Error("Proje değişti, cevap karta yazılamadı.");
    useCanvas.getState().updateData(id, { answer });
  } finally {
    setRunning(id, false);
  }
}

export const stopLlm = (id: string) => void invoke("agent_stop", { chatId: id });
