/**
 * Bağlayıcı (connector) manifest türleri. Bir sağlayıcı = bir JSON manifest.
 * Kartın ayar formu bu tanımdan otomatik kurulur; yeni model eklemek = manifeste satır eklemek.
 */

export type ParamValue = string | number | boolean;

export type ParamDef = {
  key: string;
  label: string;
  /** voice: ElevenLabs hesabındaki sesler; text: serbest yazı */
  type: "select" | "number" | "toggle" | "voice" | "text";
  options?: ParamValue[];
  /** Seçeneklerin ekranda görünen adı */
  names?: Record<string, string>;
  default: ParamValue;
  /** Boş bırakılamaz (yazı alanı) */
  required?: boolean;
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
  /** list: hepsi tek alana (dizi ya da tek); frames: 1. görsel ilk kare, 2. son kare, 3+ referans; framesList: ilk ve son kare tek dizide */
  mode: "list" | "frames" | "framesList";
  field: string;
  array?: boolean;
  max: number;
  /** En az kaç görsel (ör. geçiş modelleri iki kare ister) */
  min?: number;
  required?: boolean;
  lastField?: string;
  refField?: string;
};

/** Bağlı video ya da sesin gideceği alan. */
export type MediaInput = { field: string; array?: boolean; max: number; required?: boolean };

export type Price = {
  /** quota: dolar değil, hesabın aylık kotasından düşer */
  per: "image" | "second" | "1kchar" | "quota";
  /** Fiyatı belirleyen ayarlar; usd tablosunun anahtarı bunların değerleri ("medium|2K"), yoksa "*" */
  by: string[];
  /** Dolar fiyatı (uygulamayla gelen tablo) */
  usd: Record<string, number>;
  /** Aynı anahtarın canlı fiyat listesindeki adı; gelirse tablonun yerine geçer */
  live?: Record<string, string>;
  durationKey?: string;
  /** Bağlanan her görsel için ek ücret ($) */
  perInputImage?: number;
  /** Fiyat sağlayıcının listesindeki kesin değer mi, yoksa yaklaşık mı */
  exact?: boolean;
  /** Canlı listesi olmayan sağlayıcıda fiyatın elle kontrol edildiği gün */
  checked?: string;
  /** Sağlayıcı bu ayar için tek bir fiyat yayımlamıyor (ör. token başına); üretmeden önce hep onay istenir */
  unknown?: boolean;
  /** Fiyat belirsizse sağlayıcının yazdığı başlangıç fiyatı ($) */
  from?: number;
  /** Saniye fiyatı kaynak videonun ya da sesin süresiyle çarpılır; tutar önceden bilinmez */
  bySource?: boolean;
};

/** Bir ayarın sağlayıcıdaki karşılığı. */
export type ParamMap = {
  key?: string;
  /** Değer dönüşümü; null ise alan hiç gönderilmez */
  values?: Record<string, ParamValue | null>;
  /** Sağlayıcının desteklediği değerler; dışındaki istek bu sağlayıcıya gitmez */
  only?: ParamValue[];
  /** İlk/son kare modunda gönderilmez */
  notWithFrames?: boolean;
};

/** Bir modelin başka bir sağlayıcıdaki karşılığı. */
export type Offer = {
  model: string;
  imageModel?: string;
  /** 3+ referans görselde kullanılan model adı */
  refModel?: string;
  promptField?: string;
  promptRequired?: boolean;
  images?: ImageInput;
  video?: MediaInput;
  audio?: MediaInput;
  map?: Record<string, ParamMap>;
  /** Birkaç ayarı tek alanda birleştirir (ör. "2K|16:9" → "2816*1584"); tabloda olmayan istek desteklenmez */
  combine?: { params: string[]; key: string; values: Record<string, string> };
  /** Her istekte gönderilen sabit alanlar */
  fixed?: Record<string, ParamValue>;
  /** Model destekliyor olsa da bu sağlayıcı şeffaf arka plan vermiyor */
  noTransparent?: boolean;
  /** Kullanıcıya gösterilecek fark (ör. "Sessiz video.") */
  note?: string;
  price: Price;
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
  | "videoIn"
  | "audioIn"
  | "seed"
  | "removeBg";

export type ModelDef = {
  id: string;
  label: string;
  vendor: string;
  card: "imageGen" | "videoGen" | "voiceGen" | "changeVoice" | "translate";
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
  video?: MediaInput;
  audio?: MediaInput;
  caps: Capability[];
  params: ParamDef[];
  price: Price;
  note?: string;
  /** Kartın henüz gönderemediği zorunlu girdi (ör. "özel ayar"); menüde görünür ama seçilemez */
  needs?: string;
};

export type Manifest = {
  provider: string;
  label: string;
  docs: string;
  /** Kredi yükleme sayfası */
  topup?: string;
  /** Anahtar alanındaki ipucu */
  keyHint?: string;
  note?: string;
  /** Fiyatı gösterilir ama kendiliğinden seçilmez (resmi olmayan ucuz sürüm) */
  manual?: boolean;
  protocol: { key_env: string; base: string; unit_usd: number };
  /** Bu sağlayıcının tanımladığı modeller */
  models: ModelDef[];
  /** Başka manifestte tanımlı modellerin buradaki karşılığı (model kimliğiyle) */
  offers?: Record<string, Offer>;
};
