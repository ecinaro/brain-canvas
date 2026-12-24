/**
 * Türkçe / İngilizce. Arayüz Türkçe yazılır; İngilizce seçiliyse ekrandaki sabit arayüz metinleri
 * sözlükten çevrilir (yazı, title, placeholder). Kullanıcının yazdıkları (kart metni, prompt, chat) çevrilmez.
 * Yeni bir metin sözlükte yoksa Türkçe kalır: hiçbir şey bozulmaz.
 */
import { create } from "zustand";

export type Lang = "tr" | "en";
const KEY = "braincanvas:lang";

export const useLang = create<{ lang: Lang }>(() => ({
  lang: (localStorage.getItem(KEY) as Lang) || "tr",
}));

export function setLang(lang: Lang) {
  localStorage.setItem(KEY, lang);
  useLang.setState({ lang });
  document.documentElement.lang = lang;
  translateAll();
}

const EN: Record<string, string> = {
  // Sol bar, üst, menüler
  Ara: "Search",
  Ajan: "Agent",
  Projeler: "Projects",
  PROJELER: "PROJECTS",
  Kayıtlı: "Saved",
  KAYITLI: "SAVED",
  Assets: "Assets",
  Ayarlar: "Settings",
  AYARLAR: "SETTINGS",
  "Görsel üretim kartı": "Image generation card",
  "Video üretim kartı": "Video generation card",
  "Seslendirme kartı": "Voiceover card",
  "Yeni proje": "New project",
  "Son kullanılanlar": "Recent",
  "Çift tıkla: adı değiştir": "Double-click: rename",
  Tema: "Theme",
  Sağlayıcı: "Provider",
  "Otomatik: en ucuzu": "Automatic: cheapest",
  "BAKİYE YETMİYOR": "NOT ENOUGH CREDIT",
  "ANAHTAR GEÇERSİZ": "INVALID KEY",
  "ÖNCE KREDİ YÜKLE": "TOP UP FIRST",
  "Ödeme sayfasını aç": "Open payment page",
  "Yükledim, devam et": "Topped up, continue",
  "Kaydet, devam et": "Save and continue",
  Eksik: "Missing",
  "Bu ayarla fiyatlar": "Prices with these settings",
  "bağlı değil": "not connected",
  "Tüm sağlayıcıların fiyatını gör": "See every provider's price",
  "Fiyat karşılaştırması için anahtar gerekmez. Anahtarı sadece kredi yükleyip üretim yapacağın yer için gir.": "Comparing prices needs no key. Add a key only where you top up and generate.",
  "Bağlı sağlayıcı yok": "No provider connected",
  "Gönderilmiş iş iptal edilemez; sağlayıcıda tamamlanır.": "A submitted job can't be cancelled; it finishes at the provider.",
  "Varsayılan ayarla, bağlı en ucuz sağlayıcının fiyatı. ≈ işaretliler yaklaşık.": "Price at the cheapest connected provider with default settings. ≈ means approximate.",
  "Ne kadar çok sağlayıcı bağlarsan en ucuzu o kadar iyi bulunur": "The more providers you connect, the better the cheapest pick",
  Koyu: "Dark",
  Açık: "Light",
  Dil: "Language",
  "Veri klasörü": "Data folder",
  "Botları tuvale bağla": "Connect bots to the canvas",
  Diğer: "Other",
  "Diğer botlar için adres ve anahtar": "Address and key for other bots",
  "Bağlantı bilgisi panoya kopyalandı.": "Connection info copied to clipboard.",
  Yedek: "Backup",
  "Haftalık yedek": "Weekly backup",
  "Yedek klasörü seç": "Choose backup folder",
  "Şimdi yedekle": "Back up now",
  "Geri yükle": "Restore",
  "Henüz yedek yok": "No backups yet",
  Güncelleme: "Update",
  "Güncellemeleri denetle": "Check for updates",
  "Güncel": "Up to date",
  Kurulum: "Setup",
  "Kurulumu aç": "Open setup",
  "tıkla: yenile": "click: refresh",
  // Share
  PAYLAŞ: "SHARE",
  "Linki kopyala": "Copy link",
  "Aynı veri klasörünü (ör. paylaşılan Drive) kullanan biri için": "For someone using the same data folder (e.g. a shared Drive)",
  "Proje paketi kaydet (.bcproj)": "Save project package (.bcproj)",
  "Kartlar, kablolar ve dosyalar tek dosyada; e-postayla, Drive'la gönderilir": "Cards, cables and files in one file; send by email or Drive",
  "Paket aç": "Open package",
  "Gelen .bcproj yeni bir proje olarak açılır": "A received .bcproj opens as a new project",
  "Proje linki kopyalandı. Aynı veri klasörüne (ör. paylaşılan Drive) erişen biri açabilir.":
    "Project link copied. Anyone with access to the same data folder (e.g. a shared Drive) can open it.",
  "Bu bağlantı tanınmadı.": "This link was not recognized.",
  "Bu proje bu veri klasöründe yok. Proje paketi (.bcproj) ile paylaşılabilir.":
    "This project is not in this data folder. Share it as a project package (.bcproj).",
  // Kuyruk ve onay
  İŞLER: "JOBS",
  "Şu an iş yok": "No jobs right now",
  "Aynı anda": "At once",
  "Gönderilmiş iş iptal edilemez; Kie AI'de tamamlanır.": "Submitted jobs can't be cancelled; they finish on Kie AI.",
  "TOPLU ÜRETİM": "BATCH GENERATION",
  "AJAN ÜRETİM İSTİYOR": "AGENT WANTS TO GENERATE",
  "SİLİNSİN Mİ?": "DELETE?",
  İş: "Jobs",
  Model: "Model",
  Toplam: "Total",
  Bakiye: "Balance",
  bilinmiyor: "unknown",
  Vazgeç: "Cancel",
  Onayla: "Confirm",
  Yerleştir: "Place",
  İptal: "Cancel",
  Bekliyor: "Waiting",
  Gönderiliyor: "Sending",
  Sırada: "Queued",
  Üretiliyor: "Generating",
  Hazırlanıyor: "Preparing",
  Hazır: "Ready",
  Hata: "Error",
  "İptal edildi": "Cancelled",
  // Kartlar
  Prompt: "Prompt",
  "Görsel Üret": "Generate Image",
  "Video Üret": "Generate Video",
  Seslendirme: "Voiceover",
  "Ses Değiştir": "Change Voice",
  Çevir: "Translate",
  "LLM Asistan": "LLM Assistant",
  Görsel: "Image",
  Video: "Video",
  Ses: "Audio",
  Tablo: "Table",
  Metin: "Text",
  Not: "Note",
  Üretim: "Generation",
  Referanslar: "References",
  Araçlar: "Tools",
  Şablonlar: "Templates",
  "Kayıtlı prompt'lar": "Saved prompts",
  "Skill'ler": "Skills",
  Üret: "Generate",
  "Üret (Ctrl + Enter)": "Generate (Ctrl + Enter)",
  "Model seç": "Choose model",
  Adet: "Count",
  Şeffaf: "Transparent",
  "Sonuç burada belirecek": "The result will appear here",
  "Ses burada belirecek": "The audio will appear here",
  "Prompt'unu yaz…": "Write your prompt…",
  "Not yaz…": "Write a note…",
  "Karta çıkar": "Pull out as card",
  "Dışa aktar": "Export",
  Künye: "Details",
  KÜNYE: "DETAILS",
  "Tekrar dene": "Try again",
  "Görsel bırak, yapıştır ya da seç": "Drop, paste or choose an image",
  "Video bırak ya da seç": "Drop or choose a video",
  "Ses dosyası bırak ya da seç": "Drop or choose an audio file",
  "Dosya seç": "Choose file",
  "İlk kareyi görsel kartı yap": "Make first frame an image card",
  "Son kareyi görsel kartı yap": "Make last frame an image card",
  Satır: "Row",
  Sütun: "Column",
  "Değişken ekle": "Add variable",
  "Bu kart için henüz bir model yok.": "No model for this card yet.",
  "Fiyatlar Kie kredisi (1 kredi ≈ 0,005 $). ≈ işaretliler yaklaşık.": "Prices in Kie credits (1 credit ≈ $0.005). ≈ means approximate.",
  // Tuval, araçlar, özellik çubuğu
  "BOŞ BİR TUVAL": "AN EMPTY CANVAS",
  "bir şey çiz, bir kart ekle ya da bir görsel bırak.": "draw something, add a card or drop an image.",
  "Çift tık / sağ tık: kart ekle": "Double-click / right-click: add card",
  "Dosya sürükle ya da Ctrl V": "Drag a file or Ctrl V",
  "Space + sürükle kaydır": "Space + drag to pan",
  "Ctrl + tekerlek yakınlaştır": "Ctrl + wheel to zoom",
  "Ctrl + tekerlek · Alt + tekerlek yavaş zoom": "Ctrl + wheel · Alt + wheel slow zoom",
  "Geri al": "Undo",
  Sil: "Delete",
  "Sil (Delete)": "Delete (Delete)",
  Çoğalt: "Duplicate",
  "Çoğalt (Ctrl+D)": "Duplicate (Ctrl+D)",
  "Öne getir": "Bring to front",
  "Arkaya gönder": "Send to back",
  Renk: "Color",
  Dolgu: "Fill",
  Kenar: "Stroke",
  Opaklık: "Opacity",
  Köşe: "Corner",
  Düz: "Solid",
  Kesik: "Dashed",
  Noktalı: "Dotted",
  Hizala: "Align",
  Açı: "Angle",
  "Açıyı sıfırla": "Reset angle",
  "Yatay çevir": "Flip horizontal",
  "Dikey çevir": "Flip vertical",
  "Döndür (Shift: 15° adım)": "Rotate (Shift: 15° steps)",
  Dikdörtgen: "Rectangle",
  Elips: "Ellipse",
  Çizgi: "Line",
  Ok: "Arrow",
  "İki uçlu ok": "Two-way arrow",
  Yıldız: "Star",
  Frame: "Frame",
  "Frame · içindekiler birlikte taşınır": "Frame · contents move together",
  Krom: "Chrome",
  "Koyu krom": "Dark chrome",
  Altın: "Gold",
  Gümüş: "Silver",
  Grafit: "Graphite",
  İnci: "Pearl",
  Duman: "Smoke",
  Hologram: "Hologram",
  "Malzeme ve degradeler": "Materials and gradients",
  "Durak ekle": "Add stop",
  "Seçili durağı sil": "Delete selected stop",
  "Bağlantıyı kes": "Disconnect",
  Bulunamadı: "Not found",
  "Prompt'u kaydet": "Save prompt",
  "Şablon olarak kaydet": "Save as template",
  "Ajana sor": "Ask the agent",
  "Prompt kaydedildi.": "Prompt saved.",
  "Şablon kaydedildi.": "Template saved.",
  "PROMPT KAYDET": "SAVE PROMPT",
  "ŞABLON KAYDET": "SAVE TEMPLATE",
  Ad: "Name",
  "Etiketler (virgülle)": "Tags (comma-separated)",
  "Prompt'lar": "Prompts",
  // Chat
  AJAN: "AGENT",
  "Tuvale ne yapalım?": "What shall we do on the canvas?",
  "Tuvale ne yapalım?  ( / skill )": "What shall we do on the canvas?  ( / skill )",
  "Yeni sohbet": "New chat",
  Sohbetler: "Chats",
  SOHBETLER: "CHATS",
  "Bu projede sohbet yok": "No chats in this project",
  "Bağlamdan çıkar": "Remove from context",
  "Gönder (Enter)": "Send (Enter)",
  Durdur: "Stop",
  Kapat: "Close",
  "Kapat (Esc)": "Close (Esc)",
  "Skill bulunamadı": "No skill found",
  "Seçili görselden 3 varyasyon üret": "Generate 3 variations of the selected image",
  "Bu prompt'u daha sinematik yap": "Make this prompt more cinematic",
  "Karakter kağıdı şablonunu kur": "Set up the character sheet template",
  "Tuvale baktı": "Looked at the canvas",
  "Kart ekledi": "Added a card",
  "Kartı düzenledi": "Edited a card",
  "Kablo bağladı": "Connected a cable",
  "Üretim istedi": "Asked to generate",
  // Assets
  ASSETS: "ASSETS",
  "Prompt, etiket, model, proje ya da tarih ara": "Search prompt, tag, model, project or date",
  Hepsi: "All",
  "Tüm projeler": "All projects",
  "Tüm modeller": "All models",
  "Her zaman": "Any time",
  Bugün: "Today",
  "Bu hafta": "This week",
  "Bu ay": "This month",
  "Henüz dosya yok": "No files yet",
  "Bu aramada dosya yok": "No files for this search",
  Proje: "Project",
  Tarih: "Date",
  Kaynak: "Source",
  Oran: "Ratio",
  Seed: "Seed",
  Maliyet: "Cost",
  Süre: "Duration",
  Kullanıldı: "Used in",
  "Hiçbir tuvalde yok": "Not on any canvas",
  Etiketler: "Tags",
  "+ etiket": "+ tag",
  "Tuvale ekle": "Add to canvas",
  "Prompt'u kütüphaneye kaydet": "Save prompt to library",
  Yüklendi: "Uploaded",
  Sürüklendi: "Dropped",
  Yapıştırıldı: "Pasted",
  Bağlantı: "Link",
  Kare: "Frame",
  // İlk açılış ve hata
  "Projelerin ve ürettiklerin nerede dursun?": "Where should your projects and generations live?",
  "Başka klasör seç…": "Choose another folder…",
  "Veri klasörünü seç": "Choose data folder",
  "BİR ŞEY BOZULDU": "SOMETHING BROKE",
  "Tuvalin kayıtlı. Bu metni kopyalayıp gönderirsen düzeltirim:": "Your canvas is saved. Copy this text and send it so it can be fixed:",
  "Yeniden yükle": "Reload",
  AÇILAMADI: "COULD NOT OPEN",
  KURULUM: "SETUP",
  Anahtarlar: "Keys",
  "Ajan CLI'ları": "Agent CLIs",
  Botlar: "Bots",
  Kaydet: "Save",
  Kayıtlı_: "Saved",
  Kur: "Install",
  Kurulu: "Installed",
  Bitti: "Done",
  İleri: "Next",
  Geri: "Back",
  Atla: "Skip",
  "İsteğe bağlı": "Optional",
};

/** Sayılı metinler. */
const PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^(\d+) çalışıyor$/, (m) => `${m[1]} running`],
  [/^ · (\d+) bekliyor$/, (m) => ` · ${m[1]} waiting`],
  [/^(\d+) dosya$/, (m) => `${m[1]} files`],
  [/^(\d+) kart$/, (m) => `${m[1]} cards`],
  [/^(.+) çalışıyor$/, (m) => `${m[1]} is working`],
  [/^Prompt'lar · (\d+)$/, (m) => `Prompts · ${m[1]}`],
  [/^Şablonlar · (\d+)$/, (m) => `Templates · ${m[1]}`],
  [/^Şablon olarak kaydet \((\d+) kart\)$/, (m) => `Save as template (${m[1]} cards)`],
];

export function tr2en(s: string): string | null {
  const t = s.trim();
  if (!t) return null;
  const hit = EN[t];
  if (hit) return s.replace(t, hit);
  for (const [re, fn] of PATTERNS) {
    const m = t.match(re);
    if (m) return s.replace(t, fn(m));
  }
  return null;
}

/** Çevrilmeyecek yerler: kullanıcının yazdıkları. */
const SKIP = "textarea, input, [contenteditable], .chat-assistant, .chat-user, .chat-ctx-sent, .asset-prompt, .asset-detail-name, .project-title, .saved-text, .saved-name, .menu-item .title-font, code, pre, .toast-user";

const original = new WeakMap<Node, string>();
const originalAttr = new WeakMap<Element, Record<string, string>>();
const ATTRS = ["title", "placeholder", "aria-label"];

function skip(el: Element | null) {
  return !!el?.closest(SKIP);
}

function translateNode(n: Node, lang: Lang) {
  if (n.nodeType === Node.TEXT_NODE) {
    if (skip(n.parentElement)) return;
    const cur = n.nodeValue ?? "";
    if (lang === "tr") {
      const o = original.get(n);
      if (o !== undefined && cur !== o) n.nodeValue = o;
      return;
    }
    const base = original.get(n);
    // React metni değiştirdiyse yeni Türkçe metin esas alınır.
    const source = base !== undefined && cur === (tr2en(base) ?? base) ? base : cur;
    const en = tr2en(source);
    if (en && en !== cur) {
      original.set(n, source);
      n.nodeValue = en;
    }
    return;
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return;
  const el = n as Element;
  if (skip(el) && el.matches(SKIP)) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (v == null) continue;
    const store = originalAttr.get(el) ?? {};
    if (lang === "tr") {
      if (store[a] !== undefined && v !== store[a]) el.setAttribute(a, store[a]);
      continue;
    }
    const src = store[a] !== undefined && v === (tr2en(store[a]) ?? store[a]) ? store[a] : v;
    const en = tr2en(src);
    if (en && en !== v) {
      store[a] = src;
      originalAttr.set(el, store);
      el.setAttribute(a, en);
    }
  }
  el.childNodes.forEach((c) => translateNode(c, lang));
}

export function translateAll() {
  translateNode(document.body, useLang.getState().lang);
}

let observer: MutationObserver | null = null;

/** Ekrana gelen her yeni metni çevirir (İngilizce seçiliyken). */
export function startI18n() {
  document.documentElement.lang = useLang.getState().lang;
  if (observer) return;
  observer = new MutationObserver((muts) => {
    const lang = useLang.getState().lang;
    if (lang === "tr") return;
    observer!.disconnect();
    for (const m of muts) {
      if (m.type === "characterData") translateNode(m.target, lang);
      else if (m.type === "attributes") translateNode(m.target, lang);
      else m.addedNodes.forEach((n) => translateNode(n, lang));
    }
    observer!.observe(document.body, OPTS);
  });
  observer.observe(document.body, OPTS);
  translateAll();
}

const OPTS: MutationObserverInit = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS };
