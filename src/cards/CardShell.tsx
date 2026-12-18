import { Handle, NodeResizer, Position, type NodeProps } from "@xyflow/react";
import { AudioLines, Bot, Film, Image as ImageIcon, Languages, Mic, Table2, Type, Video, Wand2, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { PropertyBar } from "../canvas/PropertyBar";
import { resizerProps } from "../canvas/resizer";
import type { CardNode } from "../store/types";
import { CARD_SPECS, PORT_LABEL, inHandle, outHandle, type CardKind } from "./cardTypes";
import "./cards.css";

export const CARD_ICONS: Record<CardKind, LucideIcon> = {
  prompt: Type,
  image: ImageIcon,
  video: Film,
  audio: AudioLines,
  imageGen: Wand2,
  videoGen: Video,
  voiceGen: Mic,
  changeVoice: AudioLines,
  translate: Languages,
  llm: Bot,
  table: Table2,
};

/** Ortak kart kabuğu: başlık, gövde, portlar, yeniden boyutlandırma ve özellik çubuğu. */
export function CardShell({
  props,
  children,
  minW = 200,
  minH = 120,
  keepRatio,
  bare,
  running,
  badge,
}: {
  props: NodeProps<CardNode>;
  children: ReactNode;
  minW?: number;
  minH?: number;
  keepRatio?: boolean;
  /** Medya kartlarında başlık şeridi olmadan, içerik kenardan kenara */
  bare?: boolean;
  /** Üretim sürerken kenarda yanardöner ışık */
  running?: boolean;
  /** Başlığın sağında (ör. model seçici) */
  badge?: ReactNode;
}) {
  const { type, data, selected } = props;
  const kind = type as CardKind;
  const spec = CARD_SPECS[kind];
  const Icon = CARD_ICONS[kind];
  const n = spec.inputs.length;

  return (
    <>
      <PropertyBar node={props as unknown as CardNode} />
      <NodeResizer {...resizerProps} isVisible={selected} minWidth={minW} minHeight={minH} keepAspectRatio={keepRatio} />
      <div className={`card ${selected ? "is-selected" : ""} ${bare ? "is-bare" : ""} ${running ? "is-running" : ""} card-${kind}`}>
        <div className="card-head">
          <Icon size={13} className="card-icon" />
          <span className="card-title title-font">{data.title ?? spec.label}</span>
          {badge && <span className="card-head-badge">{badge}</span>}
        </div>
        <div className="card-body">{children}</div>
      </div>
      {spec.inputs.map((t, i) => (
        <Handle
          key={t}
          id={inHandle(t)}
          type="target"
          position={Position.Left}
          className={`port port-${t}`}
          style={{ top: `${((i + 1) / (n + 1)) * 100}%` }}
          data-label={PORT_LABEL[t]}
        />
      ))}
      {spec.output && (
        <Handle
          id={outHandle(spec.output)}
          type="source"
          position={Position.Right}
          className={`port port-${spec.output}`}
          data-label={PORT_LABEL[spec.output]}
        />
      )}
    </>
  );
}
