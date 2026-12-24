/** Harcama özeti: üretilen dosyaların künyesinden, bugün ve bu ay. Dolar olarak. */
import { invoke } from "@tauri-apps/api/core";
import { isDesktop } from "../lib/backend";
import { creditsToUsd } from "../providers/registry";

export type Spend = { provider: string; today: number; month: number; jobs: number; estimated: number; unknown: number };
export type Spending = { rows: Spend[]; today: number; month: number; estimated: number; unknown: number };

export async function spending(): Promise<Spending> {
  const raw = isDesktop ? await invoke<Spend[]>("spending") : [];
  const rows = raw.map((r) => ({ ...r, today: creditsToUsd(r.today), month: creditsToUsd(r.month) }));
  const sum = (k: "today" | "month" | "estimated" | "unknown") => rows.reduce((s, r) => s + r[k], 0);
  return { rows, today: sum("today"), month: sum("month"), estimated: sum("estimated"), unknown: sum("unknown") };
}
