/** Sağlayıcıların durumu: hangisi bağlı, bakiyesi ne, canlı fiyatlar ve kullanıcının eklediği bağlayıcılar. */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isDesktop } from "../lib/backend";
import type { Manifest } from "./types";

export type ProviderState = { connected: boolean; balance_usd: number | null; error: string | null; note?: string | null };

type State = {
  /** null: henüz sorulmadı */
  states: Record<string, ProviderState> | null;
  live: Record<string, number>;
  liveAt: string | null;
  custom: Manifest[];
  connectorsDir: string | null;
  /** Okunamayan bağlayıcı dosyaları */
  errors: string[];
  /** "Kredi yetersiz" dönen ve bakiyesi okunamayan sağlayıcılar */
  empty: string[];
};

export const useProviders = create<State>(() => ({ states: null, live: {}, liveAt: null, custom: [], connectorsDir: null, errors: [], empty: [] }));

/** Anahtar ve bakiye durumunu yeniler (kredi harcamaz). */
export async function refreshProviders() {
  if (!isDesktop) return;
  const c = await invoke<{ dir: string; manifests: Manifest[]; errors: string[] }>("custom_connectors");
  useProviders.setState({ custom: c.manifests, connectorsDir: c.dir, errors: c.errors });
  const states = await invoke<Record<string, ProviderState>>("provider_states");
  // Bakiyesi okunabilen sağlayıcıda gerçek rakam esas alınır.
  useProviders.setState((s) => ({ states, empty: s.empty.filter((p) => states[p]?.balance_usd == null) }));
}

/** Canlı fiyatları okur. force değilse 6 saatten yeni kayıt kullanılır. */
export async function refreshPrices(force = false) {
  if (!isDesktop) return [];
  const r = await invoke<{ at: string; prices: Record<string, number>; errors: string[] }>("live_prices", { force });
  useProviders.setState({ live: r.prices, liveAt: r.at || null });
  return r.errors;
}

/** Üretimden önce: durumlar ve fiyatlar en az bir kez gelmiş olsun. */
let first: Promise<unknown> | null = null;
export const ensureProviders = () =>
  (first ??= Promise.all([refreshProviders(), refreshPrices()]).catch((e) => {
    first = null;
    throw e;
  }));
