/** LLM Asistan kartı: bağlı metin ve görsellerle seçilen modele sorar; cevap bir sonraki karta metin olarak akar. */
import { type NodeProps } from "@xyflow/react";
import { Copy, Sparkles, Square } from "lucide-react";
import { useEffect } from "react";
import { loadModels, MODEL_PROVIDERS, useModels } from "../agent/models";
import { isDesktop } from "../lib/backend";
import { useCanvas } from "../store/canvasStore";
import { askLlm, llmModelOf, stopLlm, useLlm } from "../store/llm";
import type { CardNode } from "../store/types";
import { ChromeStar } from "../ui/ChromeDefs";
import { toast } from "../ui/Toast";
import { CardShell } from "./CardShell";
import { ChainButton, ChainWaiting } from "./ChainButton";

async function run(id: string) {
  if (!isDesktop) return toast("LLM kartı masaüstü uygulamasında çalışır.");
  await askLlm(id).catch((e) => toast(`LLM: ${e instanceof Error ? e.message : e}`));
}

export function LlmCard(props: NodeProps<CardNode>) {
  const { id, data } = props;
  const update = useCanvas((s) => s.updateData);
  const running = useLlm((s) => !!s.ids[id]);
  const lists = useModels((s) => s.lists);
  const { provider, model } = llmModelOf(data);
  const list = lists[provider];
  useEffect(() => void loadModels(), []);

  return (
    <CardShell props={props} minW={280} minH={260} running={running}>
      <ChainWaiting id={id} />
      <div className="llm-answer nodrag nowheel">
        {data.answer ? (
          <>
            {data.answer}
            <button
              className="chrome-btn prop-btn icon-mini llm-copy"
              title="Kopyala"
              onClick={() => void navigator.clipboard.writeText(data.answer!).then(() => toast("Kopyalandı."))}
            >
              <Copy size={12} />
            </button>
          </>
        ) : (
          <div className="gen-empty">
            <ChromeStar size={22} className={running ? "spin" : undefined} />
            <span className="serif-font">{running ? "Düşünüyor…" : "Cevap burada belirecek"}</span>
          </div>
        )}
      </div>
      <textarea
        className="nodrag nowheel gen-prompt"
        placeholder="Ne yapsın? (ör. bağlı metni İngilizce prompt'a çevir)"
        value={data.text ?? ""}
        onFocus={() => useCanvas.getState().commit()}
        onChange={(e) => update(id, { text: e.target.value }, { commit: false })}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !running) void run(id);
        }}
      />
      <div className="card-foot gen-foot">
        <label className="gen-chip gen-select nodrag" title="Aboneliğinle çalışır, kredi harcamaz">
          <select value={provider} onChange={(e) => update(id, { llm: e.target.value, llmModel: undefined })}>
            {MODEL_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        {!!list?.length && (
          <label className="gen-chip gen-select nodrag">
            <select value={model} onChange={(e) => update(id, { llmModel: e.target.value })}>
              {list.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <span style={{ marginLeft: "auto" }} />
        <ChainButton id={id} />
        <button
          className="chrome-btn is-primary gen-run nodrag"
          onClick={() => (running ? stopLlm(id) : void run(id))}
        >
          {running ? <Square size={12} /> : <Sparkles size={13} />} {running ? "Durdur" : "Sor"}
        </button>
      </div>
    </CardShell>
  );
}
