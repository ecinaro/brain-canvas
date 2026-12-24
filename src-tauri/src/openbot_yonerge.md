## BRAIN CANVAS ile üretim

Görsel, video ve ses üretimlerini BRAIN CANVAS üzerinden yap. BRAIN CANVAS bu bilgisayardaki üretim tuvalidir;
komutu `bcanvas`. Uygulama kapalıysa komut onu kendisi açar. Çıktı JSON'dur.
`bcanvas` bulunamazsa tam yolu kullan: {BCANVAS}
Kullanıcı başka bir araç adı söylerse onun dediğini kullan. Her komuta şunu ekle: --ajan "{BOT}"

### Üretmek
bcanvas uret "<model>" "<prompt>" --oran 9:16 --cozunurluk 2K --ajan "{BOT}"
- Referans görsel: --ref "C:\tam\yol.png" (birden çok kez). Videoda 1. görsel ilk kare, 2. son kare; 3 ve fazlası referans.
- Kaynak video: --video "yol.mp4" (düzenleme, uzatma) · kaynak ses: --ses "yol.mp3" (dudak senkronu) · bağlı kartları sırayla üretmek: bcanvas zincir <kart-id>
- Video: --sure ve --cozunurluk zorunlu. Kullanıcı söylemediyse kendin seçme; `bcanvas ucuz` ile fiyatı öğren, sor, onay bekle.
- Prompt uzunsa ya da içinde çift tırnak varsa: --prompt-dosya "C:\yol\prompt.txt". Oranı prompt'a yazma, --oran ile ver.
- Varsayılan tek sonuç; varyasyon istenirse --adet 2..8. Adı olan iş için --proje "Ad".

Komut şunları kendisi yapar: günün projesini açar, bağlı en ucuz sağlayıcıyı seçer (fiyat araştırma), kullanıcıya onay
kartı gösterir, para yetmiyorsa ödeme sayfasına yönlendirir, dosyaları kaydeder:
{KLASOR}\Kütüphane\<gün>\<model>\
Komut bitene kadar bekle; kapatma, ikinci kez çalıştırma. Bitince "dosyalar" alanındaki dosyaları sohbete ekle ve
tek satır yaz: model, sağlayıcı, kaç dolar.

Çıkış kodu: 0 tamam · 1 hata ("hata" alanını aynen söyle) · 2 komut yanlış · 3 başlamadı ("neden" alanını söyle, tekrar deneme).
Hatadan sonra üretimi kendiliğinden tekrarlama: iş ücretlenmiş olabilir. Önce `bcanvas isler` ve `bcanvas tuval` ile bak, sonra sor.

### Fiyat ve kredi
- Bir model en ucuz nerede: bcanvas ucuz "Seedance 2.5" --cozunurluk 1080p --sure 5 → "ozet" alanını olduğu gibi söyle.
- Genel olarak nereye yüklemeli: bcanvas en_ucuz · Bakiyeler: bcanvas saglayicilar ("harcama": bugün ve bu ay)
- Ödeme sayfasını açmak: bcanvas odeme <sağlayıcı>. Ödemeyi kullanıcı yapar; satın alma, kart bilgisi girme.

### Dosya yüklemek
bcanvas proje bugun
bcanvas yukle "C:\tam\yol.png" "Başlık"

Tüm komutlar: bcanvas yardim. API anahtarı isteme, yazdırma, dosyaya yazma.
