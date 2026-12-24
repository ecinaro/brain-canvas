/**
 * Üretimden önce para kontrolü. En ucuz sağlayıcıda bakiye yetmiyorsa sessizce pahalısına geçilmez:
 * ekrana yönlendirme kartı çıkar (ödeme sayfasını aç / sıradaki en ucuzla devam et / vazgeç).
 */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { isDesktop } from "../lib/backend";
import { refreshProviders, useProviders } from "../providers/providerStore";
import { creditsToUsd, manifests, type OfferRow } from "../providers/registry";

export type FundsAnswer = "retry" | "alt" | null;

export type FundsCard = {
  /** low: bağlı ama para yetmiyor · nokey: hiçbir sağlayıcı bağlı değil */
  kind: "low" | "nokey";
  provider: string;
  label: string;
  /** Ne üretilecek (ör. "Seedance 2.5") */
  what: string;
  needUsd: number;
  exact: boolean;
  /** null: sağlayıcı bakiyeyi söylemiyor */
  balanceUsd: number | null;
  badKey: boolean;
  alt: { label: string; usd: number } | null;
  /** Yükledim dendi ama bakiye hâlâ yetmiyor */
  again: boolean;
  by?: string;
  resolve: (a: FundsAnswer) => void;
};

export const useFunds = create<{ card: FundsCard | null }>(() => ({ card: null }));

export function answerFunds(a: FundsAnswer) {
  const c = useFunds.getState().card;
  useFunds.setState({ card: null });
  c?.resolve(a);
}

/** Sağlayıcının ödeme sayfasını kullanıcının kendi tarayıcısında açar. Ödemeyi kullanıcı yapar. */
export async function openTopup(provider: string) {
  if (isDesktop) await invoke("open_topup", { provider });
  else window.open(manifests().find((m) => m.provider === provider)?.topup, "_blank", "noopener");
}

/** "Kredi yetersiz" dönen sağlayıcı: bakiyesi okunamıyorsa kullanıcı yükledim diyene kadar boş sayılır. */
export const markEmpty = (provider: string) =>
  useProviders.setState((s) => ({ empty: s.empty.includes(provider) ? s.empty : [...s.empty, provider] }));
const clearEmpty = (provider: string) => useProviders.setState((s) => ({ empty: s.empty.filter((p) => p !== provider) }));

type CardOffers = { what: string; rows: OfferRow[]; forced?: string };

/**
 * Kartların en ucuz sağlayıcısında para var mı bakar, yoksa kullanıcıya sorar.
 * Atlanacak sağlayıcıları döner; vazgeçilirse null ve hangi sağlayıcıda kalındığı.
 */
export async function settleFunds(
  offers: (avoid: string[]) => CardOffers[],
  by?: string,
): Promise<{ avoid: string[] } | { cancelled: FundsCard }> {
  const avoid: string[] = [];
  let fresh = false;
  let again = false;
  for (;;) {
    const need = new Map<string, { row: OfferRow; usd: number; exact: boolean; card: CardOffers }>();
    let missing: { row: OfferRow; card: CardOffers } | null = null;
    for (const c of offers(avoid)) {
      const possible = c.rows.filter((r) => r.est && !avoid.includes(r.provider) && (!r.manual || r.provider === c.forced));
      const forced = possible.find((r) => r.provider === c.forced);
      const first = forced ? (forced.connected ? forced : undefined) : possible.find((r) => r.connected);
      if (!first) {
        const row = forced ?? possible[0];
        // Hiç teklif yoksa sorun para değil (boş prompt gibi); hatayı buildSpecs söyler.
        if (row) missing = { row, card: c };
        continue;
      }
      const n = need.get(first.provider) ?? { row: first, usd: 0, exact: true, card: c };
      n.usd += creditsToUsd(first.est!.credits);
      n.exact &&= first.est!.exact;
      need.set(first.provider, n);
    }
    const short = [...need.values()].find(
      (n) => useProviders.getState().empty.includes(n.row.provider) || (n.row.balanceUsd !== null && n.row.balanceUsd < n.usd),
    );
    if (!missing && !short) return { avoid };
    if (!fresh) {
      // Kart çıkmadan önce bakiyeye bir kez daha bak: az önce yüklenmiş olabilir.
      fresh = true;
      await refreshProviders().catch(() => undefined);
      continue;
    }
    const row = missing?.row ?? short!.row;
    const card = missing?.card ?? short!.card;
    const alt = missing
      ? undefined
      : card.rows.find((r) => r.est && r.connected && r.enough && !r.manual && r.provider !== row.provider && !avoid.includes(r.provider));
    const base = {
      kind: missing ? ("nokey" as const) : ("low" as const),
      provider: row.provider,
      label: row.label,
      what: card.what,
      needUsd: short && !missing ? short.usd : creditsToUsd(row.est!.credits),
      exact: short && !missing ? short.exact : row.est!.exact,
      balanceUsd: row.balanceUsd,
      badKey: row.badKey,
      alt: alt ? { label: alt.label, usd: creditsToUsd(alt.est!.credits) } : null,
      again,
      by,
    };
    let shown: FundsCard | null = null;
    const answer = await new Promise<FundsAnswer>((resolve) => {
      shown = { ...base, resolve };
      useFunds.setState({ card: shown });
      if (isDesktop) void invoke("bring_front").catch(() => undefined);
    });
    if (answer === null) return { cancelled: shown! };
    if (answer === "alt") {
      avoid.push(row.provider);
      again = false;
    } else {
      clearEmpty(row.provider);
      await refreshProviders().catch(() => undefined);
      again = true;
    }
  }
}
