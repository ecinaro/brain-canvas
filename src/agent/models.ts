/**
 * Aboneliklerdeki yapay zekâ modelleri (Claude, Gemini, ChatGPT). Liste CLI'lardan gelir, en ucuzu başta.
 * Uygulama her açıldığında en ucuz model seçilidir; değişiklik sadece o oturum için geçerlidir.
 */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isDesktop } from "../lib/backend";

export type ModelProvider = "claude" | "gemini" | "codex";
export type AiModel = { id: string; label: string };

export const MODEL_PROVIDERS: { id: ModelProvider; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "gemini", label: "Gemini" },
  { id: "codex", label: "ChatGPT" },
];

export const useModels = create<{ lists: Partial<Record<ModelProvider, AiModel[]>>; picked: Partial<Record<ModelProvider, string>> }>(() => ({
  lists: {},
  picked: {},
}));

export const pickModel = (p: ModelProvider, id: string) => useModels.setState((s) => ({ picked: { ...s.picked, [p]: id } }));

/** Seçili model; seçilmediyse en ucuzu. Liste okunamadıysa null: CLI kendi varsayılanını kullanır. */
export const modelOf = (p: string): string | null => {
  const s = useModels.getState();
  return s.picked[p as ModelProvider] ?? s.lists[p as ModelProvider]?.[0]?.id ?? null;
};

let loading: Promise<unknown> | null = null;
/** Modelleri bir kez okur (üç CLI aynı anda). */
export function loadModels() {
  if (!isDesktop) return Promise.resolve();
  return (loading ??= Promise.all(
    MODEL_PROVIDERS.map(async ({ id }) => {
      const list = await invoke<AiModel[]>("agent_models", { provider: id }).catch(() => [] as AiModel[]);
      useModels.setState((s) => ({ lists: { ...s.lists, [id]: list } }));
    }),
  ));
}
