# BRAIN CANVAS

Ajanlı, node tabanlı yapay zekâ üretim tuvali. Masaüstü uygulaması (Tauri 2 + React).

> Agentic, node-based AI generation canvas. Desktop app (Tauri 2 + React).

## Kurulum

[Releases](../../releases/latest) sayfasından `BRAIN CANVAS_x.y.z_x64-setup.exe` dosyasını indirip çalıştır. Uygulama yeni sürümleri kendisi bulur (Ayarlar → Güncelleme).

İlk açılışta:
1. **Veri klasörü**: projeler ve üretilen dosyalar burada durur. Google Drive / OneDrive / Dropbox varsa orası önerilir, yoksa Belgeler.
2. **Anahtarlar**: görsel ve video üretimi için [Kie AI](https://kie.ai) anahtarı. Anahtar bu bilgisayarın kullanıcı ayarlarına yazılır; veri klasörüne, paketlere ve depoya asla yazılmaz.
3. **Ajan CLI'ları** (isteğe bağlı): chat paneli aboneliğinle çalışır: Claude Code, Antigravity CLI (Gemini), Codex CLI (ChatGPT). Eksikse kurulum ekranından tek tıkla kurulur.
4. **Botlar** (isteğe bağlı): terminaldeki Claude Code, Codex ya da Antigravity tuvale bağlanıp kart ekleyebilir.

> Download the Windows installer from Releases. On first run choose a data folder, add your Kie AI key, and optionally install/connect the agent CLIs. Settings → Language switches to English.

## Neler var

- **Tuval**: sonsuz tuval, krom tema (koyu / açık), kalem, şekil, metin, not, frame, geri al / yinele.
- **Kartlar ve kablolar**: prompt, görsel, video, ses, tablo; boşluğa bırakılan kablo sadece uyumlu kartları önerir; sürükle-bırak ve yapıştır.
- **Üretim** (Kie AI): öne çıkan modeller, maliyet tahmini, toplu üretimde onay kartı, iş kuyruğu, şeffaf arka plan, dışa aktarma. Her dosya `Kütüphane/<Proje>/<Tarih>/<Model>/` altına künyesiyle kaydedilir.
- **Ajan**: sağdaki chat paneli (Claude / Gemini / ChatGPT), seçili kartlar bağlam olur, `/` ile skill çağrılır. Tuval yerel bir MCP sunucusudur: ajanlar `tuval_oku`, `kart_ekle`, `uret`, `bagla`... araçlarını kullanır. Silme ve kredi harcayan üretim her zaman senin onayınla olur.
- **Kütüphane**: kayıtlı prompt'lar (`{değişken}` destekli), şablonlar (hazır "Karakter kağıdı" dahil), tüm projelerin dosyalarını arayan Assets sayfası ve etiketler.
- **Paylaşım**: proje linki (`braincanvas://proje/<id>`) ve tek dosyalık proje paketi (`.bcproj`). Paket sürüm farkına dayanıklıdır: yeni sürümden gelen tanınmayan kart basit kart olarak açılır.
- **Yedek**: haftalık otomatik yedek (veritabanı + o haftanın dosyaları) seçtiğin klasöre; son 8 yedek tutulur, geri yüklenebilir.
- **Dil**: Türkçe / English.

## Yeni sürüm yayınlama

`src-tauri/tauri.conf.json` ve `package.json` içindeki sürümü artır, sonra `git tag v0.2.0 && git push --tags`. GitHub Actions Windows kurulum dosyasını derler, Releases'a koyar ve güncelleme dosyasını (`latest.json`) yazar. Depo ayarlarında `TAURI_SIGNING_PRIVATE_KEY` ve `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` gizli değişkenleri olmalı.

## Kısayollar

| Kısayol | İş |
|---|---|
| V / H / P / S / T / N / F | Seçim / El / Kalem / Şekil / Metin / Not / Frame |
| Ctrl + tekerlek | İmlece doğru yakınlaştır |
| Alt + tekerlek | Yavaş yakınlaştır |
| Space + sürükle, orta tuş + sürükle | Ekranı tutup kaydır |
| Shift + tekerlek | Yatay kaydır |
| Ctrl + / Ctrl − / Ctrl 0 | Yakınlaştır / Uzaklaştır / %100 |
| Shift + 1 | Hepsini ekrana sığdır |
| Alt + sürükle | Kopyalayarak taşı |
| Ctrl Z / Ctrl Y | Geri al / Yinele |
| Ctrl D, Ctrl C / Ctrl V | Çoğalt, Kopyala / Yapıştır |
| Ctrl G | Seçilenleri frame içine al |
| Ctrl A | Hepsini seç |
| Delete | Sil |
| Esc | Seçim aracına dön |

## Geliştirme

Gerekenler: Node 22+, Rust (stable), Windows'ta WebView2 (Windows 11'de hazır gelir).

```bash
npm install
npm run tauri dev     # masaüstü uygulaması
npm run dev           # sadece arayüz, tarayıcıda (http://localhost:1420)
```

## Lisans

Fontlar (Anton, Arimo, Instrument Serif) SIL Open Font License ile dağıtılır.
