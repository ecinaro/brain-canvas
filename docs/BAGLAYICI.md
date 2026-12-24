# Yeni bir API bağlamak

Her sağlayıcı tek bir JSON dosyasıdır. Hazır olanlar `src/providers/` içinde: Kie AI, PoYo AI, Higgsfield, APIPod, Atlas Cloud, WaveSpeed, Segmind.
Yeni bir tane için uygulamayı derlemek gerekmez: dosyayı `%APPDATA%\com.braincanvas.app\connectors\` klasörüne koy
(yol, Ayarlar → Kurulum → Anahtarlar ekranında da yazar), uygulamayı yeniden aç, anahtarı aynı ekrandan gir.

## Claude'a verilecek istek

> Şu API'yi BRAIN CANVAS'a bağla: `<doküman linki>`. `docs/BAGLAYICI.md` ve `src/providers/poyo.json` dosyalarını oku,
> aynı biçimde bir bağlayıcı yaz ve connectors klasörüne koy. Model adlarını, ayar değerlerini ve fiyatları sadece
> resmi dokümandan al; bulamadığın modeli ekleme. Sonra `bcanvas saglayicilar` ile dosyanın okunduğunu ve
> `bcanvas ucuz "<model>"` ile fiyatın çıktığını kontrol et. Üretim yapma.

## Alanlar

| Alan | Ne |
|---|---|
| `provider`, `label` | Kısa kimlik ve görünen ad |
| `topup` | Kredi yükleme sayfası |
| `protocol.key_env` | Anahtarın ortam değişkeni; `_API_KEY` ile bitmeli. Anahtarın kendisi dosyaya yazılmaz |
| `protocol.base` | `https://` ile başlayan API adresi |
| `protocol.auth` | `Authorization` ön eki; varsayılan `Bearer`, fal ve Higgsfield için `Key`. Anahtar başka bir başlıkta gidiyorsa `auth_header` (Segmind: `x-api-key`) |
| `protocol.unit_usd` | Sağlayıcının 1 biriminin dolar karşılığı (kredi 0,005 $ ise `0.005`, dolarsa `1`) |
| `protocol.ok` | Cevabın başarılı sayıldığı alan ve değer |
| `protocol.submit` | `path` (`{model}`, `{kind}`, `{Kind}` olabilir), `body`: `wrapped` = `{model, input}`, `flat` = girdi doğrudan gövde, `flat_model` = girdi ve model aynı düzeyde, `id`: görev numarasının (ya da tam durum adresinin) yeri |
| `protocol.status` | `path` (`{id}`), `state`, `done` / `fail` / `running` değerleri, `outputs` (dizide `*`), `cost`, `error`; sonuç ayrı adresteyse `result_url` |
| `protocol.upload` | `multipart`, `ticket` (önce bilet, sonra imzalı adrese PUT) ya da `dataurl` (base64) |
| `protocol.balance` | Bakiye adresi ve alanı |
| `offers` | Uygulamadaki modelin (`kie.json` içindeki `id`) bu sağlayıcıdaki karşılığı |
| `models` | Uygulamada hiç olmayan yeni modeller (`kie.json` içindeki model biçimiyle) |

### Teklif (`offers.<model id>`)

- `model`, `imageModel` (görsel bağlıyken), `refModel` (3+ referansta).
- `map`: ayarın bu sağlayıcıdaki adı (`key`), değer dönüşümü (`values`, `null` = gönderme), desteklenen değerler (`only`).
  `only` dışındaki istek bu sağlayıcıya gitmez.
- `combine`: iki ayarı tek alanda birleştirir (`2K|16:9` → `2816*1584`); `fixed`: her istekte giden sabit alanlar; `noTransparent`.
- `price`: `per` (`image` / `second` / `1kchar`), `by` (fiyatı belirleyen ayarlar), `usd` tablosu (anahtar `by` değerleri,
  birden çoksa `|` ile), `perInputImage`, `checked` (fiyatın kontrol edildiği gün), `exact`.

Fiyatlar dolar cinsindendir. En ucuz seçimi bu tabloya güvenir: yanlış fiyat yanlış seçim demektir.
Kie, PoYo, Higgsfield, APIPod ve Atlas Cloud fiyatları 6 saatte bir canlı listeden güncellenir (Atlas'ta GPT Image ve Seedream hariç); diğerleri tablodaki değerle kalır.
`manual: true` olan sağlayıcının fiyatı gösterilir ama kendiliğinden seçilmez.
