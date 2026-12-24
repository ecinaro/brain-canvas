import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps, type NodeProps } from "@xyflow/react";
import { AudioLines, Braces, Film, Image as ImageIcon, Pause, Play, Plus, Upload, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { assetUrl, extractFrame, importFile, isDesktop, pickAndImport } from "../lib/backend";
import { useCanvas } from "../store/canvasStore";
import type { CardNode } from "../store/types";
import { toast } from "../ui/Toast";
import { CardShell } from "./CardShell";
import { type CardKind, type MediaRef } from "./cardTypes";
import { GenCard } from "./GenCard";
import { LlmCard } from "./LlmCard";
import "./cards.css";

export { CARD_ICONS } from "./CardShell";

/* ---------- Prompt ---------- */

function PromptCard(props: NodeProps<CardNode>) {
  const { id, data } = props;
  const ref = useRef<HTMLTextAreaElement>(null);
  const update = useCanvas((s) => s.updateData);
  const addVar = () => {
    const el = ref.current;
    const text = data.text ?? "";
    const at = el ? el.selectionStart : text.length;
    update(id, { text: `${text.slice(0, at)}{değişken}${text.slice(at)}` });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + 1, at + 9);
    });
  };
  return (
    <CardShell props={props}>
      <textarea
        ref={ref}
        className="nodrag nowheel card-textarea"
        placeholder="Prompt'unu yaz…"
        value={data.text ?? ""}
        onFocus={() => useCanvas.getState().commit()}
        onChange={(e) => update(id, { text: e.target.value }, { commit: false })}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="card-foot">
        <button className="card-link nodrag" onClick={addVar}>
          <Braces size={12} /> Değişken ekle
        </button>
        <span className="card-meta">{(data.text ?? "").length} karakter</span>
      </div>
    </CardShell>
  );
}

/* ---------- Medya: ortak yükleme ---------- */

function useMediaPicker(id: string, accept: string) {
  const input = useRef<HTMLInputElement>(null);
  const setMedia = (a: { rel_path: string; name: string; mime: string }) =>
    useCanvas.getState().updateData(id, { media: { path: a.rel_path, name: a.name, mime: a.mime } satisfies MediaRef, title: a.name });

  const pick = async () => {
    const pid = useCanvas.getState().projectId;
    if (!isDesktop || !pid) return input.current?.click();
    // Masaüstünde sistemin kendi dosya penceresi (tarayıcı seçicisi pencerenin arkasında açılabiliyor).
    try {
      const a = await pickAndImport(pid, accept.split("/")[0] as "image" | "video" | "audio");
      if (a) setMedia(a);
    } catch (err) {
      toast(`Dosya alınamadı: ${err}`);
    }
  };
  const el = (
    <input
      ref={input}
      type="file"
      accept={accept}
      hidden
      onChange={async (e) => {
        const f = e.target.files?.[0];
        e.target.value = "";
        const pid = useCanvas.getState().projectId;
        if (!f || !pid) return;
        try {
          setMedia(await importFile(pid, f, f.name, "upload"));
        } catch (err) {
          toast(`Dosya alınamadı: ${err}`);
        }
      }}
    />
  );
  return { pick, el };
}

/** Medya ilk yüklendiğinde kartı gerçek oranına getirir (bir kez). */
function fitToMedia(id: string, w: number, h: number, extra: Partial<MediaRef>) {
  const st = useCanvas.getState();
  const node = st.nodes.find((n) => n.id === id);
  if (!node || node.type === undefined) return;
  const media = (node.data as { media?: MediaRef }).media;
  if (!media || media.width) return;
  const maxW = node.type === "video" ? 420 : 340;
  const scale = Math.min(1, maxW / w);
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale) + 30; // başlık şeridi
  st.setNodes((ns) =>
    ns.map((n) =>
      n.id === id ? ({ ...n, width: cw, height: ch, data: { ...n.data, media: { ...media, width: w, height: h, ...extra } } } as CardNode) : n,
    ),
  );
}

function EmptyMedia({ label, onPick, icon: Icon }: { label: string; onPick: () => void; icon: LucideIcon }) {
  return (
    <div className="media-empty">
      <Icon size={26} className="media-empty-icon" />
      <span className="serif-font">{label}</span>
      <button className="chrome-btn prop-btn nodrag" onClick={onPick}>
        <Upload size={14} /> Dosya seç
      </button>
    </div>
  );
}

function ImageCard(props: NodeProps<CardNode>) {
  const { id, data } = props;
  const { pick, el } = useMediaPicker(id, "image/*");
  return (
    <CardShell props={props} minW={80} minH={80} keepRatio={!!data.media?.width} bare>
      {el}
      {data.media ? (
        <img
          className="media-img"
          src={assetUrl(data.media.path)}
          draggable={false}
          onLoad={(e) => fitToMedia(id, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight, {})}
          alt={data.media.name}
        />
      ) : (
        <EmptyMedia label="Görsel bırak, yapıştır ya da seç" onPick={pick} icon={ImageIcon} />
      )}
    </CardShell>
  );
}

function VideoCard(props: NodeProps<CardNode>) {
  const { id, data, positionAbsoluteX: px, positionAbsoluteY: py, width = 360 } = props;
  const { pick, el } = useMediaPicker(id, "video/*");
  const [busy, setBusy] = useState<"first" | "last" | null>(null);

  const grab = async (which: "first" | "last") => {
    const pid = useCanvas.getState().projectId;
    if (!pid || !data.media) return;
    if (!isDesktop) return toast("Kare çıkarma masaüstü uygulamasında çalışır.");
    setBusy(which);
    try {
      const a = await extractFrame(pid, data.media.path, which);
      useCanvas.getState().addCard(
        "image",
        { x: px + width + 40, y: py + (which === "last" ? 200 : 0) },
        { media: { path: a.rel_path, name: a.name, mime: a.mime }, title: which === "first" ? "İlk kare" : "Son kare" },
      );
    } catch (err) {
      toast(String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <CardShell props={props} minW={160} minH={110} bare>
      {el}
      {data.media ? (
        <div className="media-video-wrap">
          <video
            className="media-video nodrag nowheel"
            src={assetUrl(data.media.path)}
            controls
            preload="metadata"
            onLoadedMetadata={(e) =>
              fitToMedia(id, e.currentTarget.videoWidth, e.currentTarget.videoHeight, { duration: e.currentTarget.duration })
            }
          />
          <div className="media-actions">
            <button className="chrome-btn prop-btn nodrag" disabled={!!busy} onClick={() => grab("first")} title="İlk kareyi görsel kartı yap">
              {busy === "first" ? "…" : "İlk kare"}
            </button>
            <button className="chrome-btn prop-btn nodrag" disabled={!!busy} onClick={() => grab("last")} title="Son kareyi görsel kartı yap">
              {busy === "last" ? "…" : "Son kare"}
            </button>
          </div>
        </div>
      ) : (
        <EmptyMedia label="Video bırak ya da seç" onPick={pick} icon={Film} />
      )}
    </CardShell>
  );
}

function AudioCard(props: NodeProps<CardNode>) {
  const { id, data } = props;
  const { pick, el } = useMediaPicker(id, "audio/*");
  const audio = useRef<HTMLAudioElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const src = data.media ? assetUrl(data.media.path) : null;

  // Dalga formu: dosyayı çözüp 96 tepe değeri çıkar.
  useEffect(() => {
    if (!src) return;
    let alive = true;
    (async () => {
      try {
        const buf = await (await fetch(src)).arrayBuffer();
        const ctx = new AudioContext();
        const audioBuf = await ctx.decodeAudioData(buf);
        void ctx.close();
        const ch = audioBuf.getChannelData(0);
        const bins = 96;
        const step = Math.floor(ch.length / bins);
        const p: number[] = [];
        for (let i = 0; i < bins; i++) {
          let m = 0;
          for (let j = i * step; j < (i + 1) * step; j += 16) m = Math.max(m, Math.abs(ch[j]));
          p.push(m);
        }
        const max = Math.max(...p, 0.01);
        if (alive) setPeaks(p.map((x) => x / max));
      } catch {
        if (alive) setPeaks([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [src]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !peaks) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d")!;
    g.scale(dpr, dpr);
    g.clearRect(0, 0, w, h);
    const bw = w / peaks.length;
    peaks.forEach((p, i) => {
      const bh = Math.max(2, p * (h - 6));
      const played = i / peaks.length < progress;
      const grad = g.createLinearGradient(0, h / 2 - bh / 2, 0, h / 2 + bh / 2);
      grad.addColorStop(0, played ? "#ffffff" : "#8c8c92");
      grad.addColorStop(0.5, played ? "#c9c9cf" : "#55555b");
      grad.addColorStop(1, played ? "#ffffff" : "#8c8c92");
      g.fillStyle = grad;
      g.fillRect(i * bw + bw * 0.2, h / 2 - bh / 2, bw * 0.6, bh);
    });
  }, [peaks, progress]);

  return (
    <CardShell props={props} minW={220} minH={110}>
      {el}
      {data.media ? (
        <div className="audio-wrap">
          <audio
            ref={audio}
            src={src!}
            onTimeUpdate={(e) => setProgress(e.currentTarget.currentTime / (e.currentTarget.duration || 1))}
            onEnded={() => setPlaying(false)}
          />
          <button
            className="chrome-btn is-active audio-play nodrag"
            onClick={() => {
              const a = audio.current;
              if (!a) return;
              if (a.paused) {
                void a.play();
                setPlaying(true);
              } else {
                a.pause();
                setPlaying(false);
              }
            }}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <canvas
            ref={canvas}
            className="audio-wave nodrag"
            onClick={(e) => {
              const a = audio.current;
              if (!a || !a.duration) return;
              const r = e.currentTarget.getBoundingClientRect();
              a.currentTime = ((e.clientX - r.left) / r.width) * a.duration;
            }}
          />
        </div>
      ) : (
        <EmptyMedia label="Ses dosyası bırak ya da seç" onPick={pick} icon={AudioLines} />
      )}
    </CardShell>
  );
}

/* ---------- Tablo ---------- */

function TableCard(props: NodeProps<CardNode>) {
  const { id, data } = props;
  const rows = data.rows ?? [[""]];
  const update = useCanvas((s) => s.updateData);
  const setCell = (r: number, c: number, v: string) => {
    const next = rows.map((row) => [...row]);
    next[r][c] = v;
    update(id, { rows: next }, { commit: false });
  };
  return (
    <CardShell props={props} minW={200} minH={120}>
      <div className="table-wrap nowheel">
        <table className="card-table">
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    <input
                      className="nodrag"
                      value={cell}
                      onFocus={() => useCanvas.getState().commit()}
                      onChange={(e) => setCell(r, c, e.target.value)}
                      onKeyDown={(e) => e.stopPropagation()}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="card-foot">
        <button className="card-link nodrag" onClick={() => update(id, { rows: [...rows, rows[0].map(() => "")] })}>
          <Plus size={12} /> Satır
        </button>
        <button className="card-link nodrag" onClick={() => update(id, { rows: rows.map((r) => [...r, ""]) })}>
          <Plus size={12} /> Sütun
        </button>
        <button
          className="card-link nodrag"
          disabled={rows.length < 2}
          onClick={() => update(id, { rows: rows.slice(0, -1) })}
        >
          <X size={12} /> Satır
        </button>
      </div>
    </CardShell>
  );
}

export const cardNodeTypes: Record<CardKind, (p: NodeProps<CardNode>) => ReactNode> = {
  prompt: PromptCard,
  image: ImageCard,
  video: VideoCard,
  audio: AudioCard,
  imageGen: GenCard,
  videoGen: GenCard,
  voiceGen: GenCard,
  changeVoice: GenCard,
  translate: GenCard,
  llm: LlmCard,
  table: TableCard,
};

/* ---------- Krom kablo ---------- */

export function ChromeEdge(props: EdgeProps) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected } = props;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <BaseEdge id={id} path={path} className={`chrome-edge ${selected ? "is-selected" : ""}`} interactionWidth={18} />
      {selected && (
        <EdgeLabelRenderer>
          <button
            className="edge-cut nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            onClick={() => useCanvas.getState().removeEdges([id])}
            title="Bağlantıyı kes"
          >
            <X size={12} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const edgeTypes = { chrome: ChromeEdge };
