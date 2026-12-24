/** Zincir düğmesi: bağlı kartları sırayla çalıştırır, çalışırken durdurur. Tek başına duran kartta görünmez. */
import { Square, Workflow } from "lucide-react";
import { useCanvas } from "../store/canvasStore";
import { chainPlan, runChain, stopChain, useChains } from "../store/chain";

export function ChainButton({ id }: { id: string }) {
  /** -1: kablolar daire çiziyor (tıklayınca nedeni söylenir) */
  const size = useCanvas((s) => chainPlan(id, s.nodes, s.edges)?.length ?? -1);
  const running = useChains((s) => s.list.some((c) => c.cards.includes(id)));
  if (running)
    return (
      <button className="chrome-btn chain-btn nodrag" title="Zinciri durdur. Gönderilmiş iş tamamlanır, sıradakiler çalışmaz." onClick={() => stopChain(id)}>
        <Square size={12} />
      </button>
    );
  if (size === 0 || size === 1) return null;
  return (
    <button
      className="chrome-btn chain-btn nodrag"
      title={size < 0 ? "Zinciri çalıştır" : `Zinciri çalıştır: ${size} kart sırayla. Bu kart ve sonrakiler yeniden üretilir, öncekiler sadece boşsa.`}
      onClick={() => void runChain(id)}
    >
      <Workflow size={13} />
      {size > 0 && size}
    </button>
  );
}

export function ChainWaiting({ id }: { id: string }) {
  const waiting = useChains((s) => s.list.some((c) => c.waiting.includes(id)));
  return waiting ? <div className="chain-wait">Zincirde sırasını bekliyor</div> : null;
}
