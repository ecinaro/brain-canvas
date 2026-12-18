/**
 * Bağlayıcı (connector) manifest türleri. Bir sağlayıcı = bir JSON manifest.
 * Kartın ayar formu bu tanımdan otomatik kurulur; yeni model eklemek = manifeste satır eklemek.
 */

export type ParamValue = string | number | boolean;

export type ParamDef = {
  key: string;
  label: string;
  type: "select" | "number" | "toggle";
  options?: ParamValue[];
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  /** Sadece görsel bağlıyken / bağlı değilken gönderilir */
  onlyWith?: "image" | "noImage";
  /** Ayar satırında gizli tutulur (ör. her zaman sabit) */
  hidden?: boolean;
};

/** Bağlı görsellerin modele nasıl verileceği. */
export type ImageInput = {
  /** list: hepsi tek alana (dizi ya da tek); frames: 1. görsel ilk kare, 2. son kare, 3+ referans */
  mode: "list" | "frames";
  field: string;
  array?: boolean;
  max: number;
  required?: boolean;
  lastField?: string;
  refField?: string;
};

export type Price = {
  /** Kie kredisi (1 kredi ≈ 0,005 $) */
  base: number;
  per: "image" | "second" | "1kchar";
  /** Ayar değerine göre çarpan: { resolution: { "2K": 1.5 } } */
  factors?: Record<string, Record<string, number>>;
  durationKey?: string;
  /** Fiyat Kie fiyat sayfasındaki kesin değer mi, yoksa yaklaşık mı */
  exact?: boolean;
};

export type Capability =
  | "transparent"
  | "edit"
  | "reference"
  | "frames"
  | "svg"
  | "gif"
  | "draft"
  | "audio"
  | "seed"
  | "removeBg";

export type ModelDef = {
  id: string;
  label: string;
  vendor: string;
  card: "imageGen" | "videoGen" | "voiceGen";
  output: "image" | "video" | "audio";
  featured?: boolean;
  /** Görsel bağlı değilken kullanılan model adı */
  model: string;
  /** Görsel bağlıyken kullanılan model adı (ayrı uç nokta gerekiyorsa) */
  imageModel?: string;
  /** Prompt'un gönderileceği alan; null ise prompt yok (ör. arka plan silme) */
  promptField: string | null;
  promptRequired?: boolean;
  images?: ImageInput;
  caps: Capability[];
  params: ParamDef[];
  price: Price;
  note?: string;
};

export type Manifest = {
  provider: string;
  label: string;
  docs: string;
  models: ModelDef[];
};
