import type { Transform } from "../store/types";

/** Kartların birbirine bağlanırken taşıdığı veri türleri. */
export type PortType = "text" | "image" | "video" | "audio";

export type CardKind =
  | "prompt"
  | "image"
  | "video"
  | "audio"
  | "imageGen"
  | "videoGen"
  | "voiceGen"
  | "changeVoice"
  | "translate"
  | "llm"
  | "table";

export type MediaRef = {
  /** Veri klasörüne göre göreli yol */
  path: string;
  name: string;
  mime: string;
  width?: number;
  height?: number;
  duration?: number;
};

/** Künye: üretilen dosyanın kimliği (çekirdekteki storage::Kunye ile aynı alanlar). */
export type Kunye = {
  job_id: string;
  provider: string;
  model: string;
  model_label: string;
  prompt: string;
  params: Record<string, unknown>;
  seed?: string | null;
  aspect?: string | null;
  estimate?: number | null;
  credits?: number | null;
  task_id?: string | null;
  source_cards: string[];
  seconds?: number | null;
  created_at: string;
};

export type GenResult = { path: string; name: string; mime: string; kunye?: Kunye };

export type CardData = Transform & {
  title?: string;
  text?: string;
  media?: MediaRef & { kunye?: Kunye };
  rows?: string[][];
  /** Üretim kartı: seçili model kimliği (manifestteki id) */
  model?: string;
  params?: Record<string, string | number | boolean>;
  /** LLM kartı: sağlayıcı, model ve son cevap (çıkıştan akan metin) */
  llm?: string;
  llmModel?: string;
  answer?: string;
  /** Elle seçilen sağlayıcı; boşsa o an bağlı en ucuzu */
  provider?: string;
  count?: number;
  transparent?: boolean;
  /** Üretim sonuçları, en yeni başta */
  results?: GenResult[];
  /** Çıkış portundan aktarılan sonuç */
  sel?: number;
  /** Tanınmayan (yeni sürümden gelen) kart türü için orijinal tür adı */
  unknownType?: string;
};

export type CardGroup = "Üretim" | "Referanslar" | "Ses" | "Araçlar";

export type CardSpec = {
  kind: CardKind;
  label: string;
  group: CardGroup;
  inputs: PortType[];
  output: PortType | null;
  width: number;
  height: number;
  /** Aşama 1C'de gerçek modele bağlanacak üretim kartları */
  generator?: boolean;
  keywords?: string;
};

export const CARD_SPECS: Record<CardKind, CardSpec> = {
  prompt: { kind: "prompt", label: "Prompt", group: "Üretim", inputs: [], output: "text", width: 300, height: 200, keywords: "metin istem" },
  imageGen: { kind: "imageGen", label: "Görsel Üret", group: "Üretim", inputs: ["text", "image"], output: "image", width: 340, height: 470, generator: true, keywords: "image generator resim" },
  videoGen: { kind: "videoGen", label: "Video Üret", group: "Üretim", inputs: ["text", "image", "video", "audio"], output: "video", width: 360, height: 470, generator: true, keywords: "video generator düzenle uzat dudak senkron lipsync" },
  voiceGen: { kind: "voiceGen", label: "Seslendirme", group: "Ses", inputs: ["text"], output: "audio", width: 330, height: 330, generator: true, keywords: "voiceover voice generator ses elevenlabs" },
  changeVoice: { kind: "changeVoice", label: "Ses Değiştir", group: "Ses", inputs: ["audio"], output: "audio", width: 330, height: 300, generator: true, keywords: "change voice" },
  translate: { kind: "translate", label: "Çevir", group: "Ses", inputs: ["audio"], output: "audio", width: 330, height: 300, generator: true, keywords: "translate dublaj" },
  llm: { kind: "llm", label: "LLM Asistan", group: "Üretim", inputs: ["text", "image"], output: "text", width: 340, height: 380, keywords: "llm assistant claude gemini chatgpt" },
  image: { kind: "image", label: "Görsel", group: "Referanslar", inputs: [], output: "image", width: 300, height: 300, keywords: "upload yükle image resim" },
  video: { kind: "video", label: "Video", group: "Referanslar", inputs: [], output: "video", width: 360, height: 240, keywords: "upload yükle video" },
  audio: { kind: "audio", label: "Ses", group: "Referanslar", inputs: [], output: "audio", width: 320, height: 130, keywords: "upload yükle audio müzik" },
  table: { kind: "table", label: "Tablo", group: "Araçlar", inputs: [], output: "text", width: 380, height: 200, keywords: "table" },
};

export const CARD_KINDS = Object.keys(CARD_SPECS) as CardKind[];
export const isCardKind = (t: string | undefined): t is CardKind => !!t && t in CARD_SPECS;

export const PORT_LABEL: Record<PortType, string> = {
  text: "Metin",
  image: "Görsel",
  video: "Video",
  audio: "Ses",
};

/** Bir çıkıştan sürüklenince bağlanabilecek kartlar (girdisi o türü alanlar). */
export const targetsFor = (t: PortType) => CARD_KINDS.filter((k) => CARD_SPECS[k].inputs.includes(t));
/** Bir girişten geriye sürüklenince bağlanabilecek kartlar (çıkışı o tür olanlar). */
export const sourcesFor = (t: PortType) => CARD_KINDS.filter((k) => CARD_SPECS[k].output === t);

export const outHandle = (t: PortType) => `out-${t}`;
export const inHandle = (t: PortType) => `in-${t}`;
export const portOf = (handleId: string | null | undefined): PortType | null =>
  (handleId?.split("-")[1] as PortType) ?? null;

export const mediaKindFor = (mime: string): CardKind | null =>
  mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : null;
