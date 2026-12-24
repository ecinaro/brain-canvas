//! bcanvas: BRAIN CANVAS'ın komut satırı. Botlar (OpenBot, Claude Code, Codex...) tuvali buradan kullanır.
//!
//! Uygulamanın yerel sunucusuna (127.0.0.1) bağlanır; uygulama kapalıysa açar.
//! Çıktı her zaman JSON'dur. Çıkış kodu: 0 tamam, 1 hata, 2 yanlış kullanım, 3 kullanıcı onaylamadı.

use serde_json::{json, Map, Value};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::{Duration, Instant};

const HELP: &str = r#"bcanvas: BRAIN CANVAS komut satırı

FİYAT (kredi harcamaz)
  bcanvas ucuz <model> [ayarlar]         O an en ucuz sağlayıcı ve nereye kredi yükleneceği
  bcanvas saglayicilar                   Bağlı API'ler, bakiyeler, bugünkü ve aylık harcama
  bcanvas modeller [image|video|audio]   Öncü modeller ve ayarları
  bcanvas modeller <ad>                  Bütün modellerde ara (1000+), ör. bcanvas modeller veo 3.1
  bcanvas fiyat-yenile                   Canlı fiyatları şimdi çek (kendiliğinden 6 saatte bir)

  bcanvas odeme <sağlayıcı>              Kredi yükleme sayfasını tarayıcıda açar (ödemeyi kullanıcı yapar)

ÜRETİM (kredi harcar; kullanıcı tuvalde onaylar)
  bcanvas uret <model> "<prompt>" [ayarlar]
      Günün projesini açar, kartları kurar, en ucuz bağlı sağlayıcıda üretir, dosya yollarını döner.

AYARLAR
  --oran 9:16            --cozunurluk 720p     --sure 5 (saniye; videoda zorunlu)
  --ref <dosya|url>      referans görsel (birden çok kez yazılabilir)
  --video <dosya|url>    kaynak video (düzenleme, uzatma, hareket)
  --ses <dosya|url>      kaynak ses (dudak senkronu, konuşan avatar)
  --adet 1..8            --seffaf              --ayar ad=değer (modele özel)
  --saglayici <id>       en ucuz yerine bunu kullan
  --proje "<ad>"         günlük proje yerine bu projede üret (yoksa açılır)
  --prompt-dosya <yol>   uzun prompt'u dosyadan oku
  --bekleme              bitmesini bekleme, iş numarasıyla dön

TUVAL
  bcanvas ac | durum | araclar | isler | tuval | projeler
  bcanvas zincir <kart-id>               O karttan başlayıp bağlı kartları sırayla üretir (tek onay)
  bcanvas proje <ad>|bugun               Projeyi açar (yoksa oluşturur)
  bcanvas yukle <dosya|url> ["başlık"]   Dosyayı tuvale kart olarak koyar
  bcanvas <araç> ['{json}' | @dosya]     Herhangi bir tuval aracı (liste: bcanvas araclar)

KURULUM
  bcanvas kur                            Komutu PATH'e ekler (bir kez)

Genel: --ajan "<bot adı>" tuvalde kimin istediğini gösterir (ya da BCANVAS_AJAN ortam değişkeni)."#;

fn fail(code: i32, msg: &str) -> ! {
    println!("{}", json!({ "ok": false, "hata": msg }));
    std::process::exit(code)
}

/* ---------- Sunucuyla konuşma ---------- */

fn config() -> Option<(u16, String)> {
    let dir = PathBuf::from(std::env::var("APPDATA").ok()?).join("com.braincanvas.app").join("mcp.json");
    let v: Value = serde_json::from_str(&std::fs::read_to_string(dir).ok()?).ok()?;
    Some((v["port"].as_u64()? as u16, v["token"].as_str()?.to_string()))
}

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b == b'-' { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// HTTP/1.0: sunucu cevabı parçalamaz, bağlantı kapanınca cevap tamdır.
fn http(method: &str, path: &str, body: &str, agent: &str, wait: Duration) -> Result<(u16, Value), String> {
    let (port, token) = config().ok_or("BRAIN CANVAS bu bilgisayarda henüz açılmamış")?;
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).map_err(|e| e.to_string())?;
    s.set_read_timeout(Some(wait)).map_err(|e| e.to_string())?;
    let req = format!(
        "{method} {path} HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nUser-Agent: bcanvas-{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
        encode(agent),
        body.len()
    );
    s.write_all(req.as_bytes()).and_then(|_| s.write_all(body.as_bytes())).map_err(|e| e.to_string())?;
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).map_err(|e| format!("Tuval cevap vermedi: {e}"))?;
    let text = String::from_utf8_lossy(&raw);
    let (head, payload) = text.split_once("\r\n\r\n").ok_or("Boş cevap")?;
    let status = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    Ok((status, serde_json::from_str(payload).unwrap_or(Value::Null)))
}

fn health() -> Option<bool> {
    match http("GET", "/api/saglik", "", "", Duration::from_secs(5)) {
        Ok((200, v)) => Some(v["hazir"] == true),
        _ => None,
    }
}

fn app_exe() -> Option<PathBuf> {
    let dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    ["brain-canvas.exe", "BRAIN CANVAS.exe"].iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

/// Açılan uygulama bu komutun çıktı kanalını devralmasın: devralırsa komutu çağıran bot,
/// uygulama kapanana kadar "çıktı bitmedi" sanıp bekler.
#[cfg(windows)]
fn detach_stdio() {
    unsafe extern "system" {
        fn GetStdHandle(n: u32) -> *mut std::ffi::c_void;
        fn SetHandleInformation(h: *mut std::ffi::c_void, mask: u32, flags: u32) -> i32;
    }
    for n in [-10i32, -11, -12] {
        unsafe { SetHandleInformation(GetStdHandle(n as u32), 1, 0) };
    }
}

/// Uygulama kapalıysa açar ve tuval hazır olana kadar bekler.
fn ensure_app() {
    if health() == Some(true) {
        return;
    }
    if health().is_none() {
        let Some(exe) = app_exe() else { fail(1, "BRAIN CANVAS bulunamadı. Uygulama kurulu mu?") };
        let mut cmd = std::process::Command::new(&exe);
        cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0000_0008 | 0x0000_0200); // terminalden bağımsız
            detach_stdio();
        }
        if let Err(e) = cmd.spawn() {
            fail(1, &format!("BRAIN CANVAS açılamadı: {e}"));
        }
    }
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(60) {
        if health() == Some(true) {
            return;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    fail(1, "BRAIN CANVAS açıldı ama tuval hazır değil. Pencerede veri klasörünü seçmek gerekiyor olabilir.")
}

fn call(tool: &str, args: Value, agent: &str) -> ! {
    ensure_app();
    match http("POST", &format!("/api/{tool}"), &args.to_string(), agent, Duration::from_secs(31 * 60)) {
        Ok((200, v)) => {
            let declined = v.pointer("/sonuc/basladi") == Some(&Value::Bool(false));
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            std::process::exit(if declined { 3 } else { 0 })
        }
        Ok((_, v)) => fail(1, v["hata"].as_str().or(v["error"].as_str()).unwrap_or("Bilinmeyen hata")),
        Err(e) => fail(1, &e),
    }
}

/* ---------- PATH ---------- */

#[cfg(windows)]
fn install() -> Result<Value, String> {
    use winreg::enums::{RegType, HKEY_CURRENT_USER};
    let dir = std::env::current_exe().map_err(|e| e.to_string())?.parent().ok_or("klasör yok")?.display().to_string();
    let (env, _) = winreg::RegKey::predef(HKEY_CURRENT_USER).create_subkey("Environment").map_err(|e| e.to_string())?;
    let old: String = match env.get_value("Path") {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        // Okunamayan PATH'in üzerine asla yazma.
        Err(e) => return Err(format!("PATH okunamadı: {e}")),
    };
    let present = old.split(';').any(|p| p.trim_end_matches('\\').eq_ignore_ascii_case(dir.trim_end_matches('\\')));
    if !present {
        // Değerin türü korunur (%USERPROFILE% gibi parçalar bozulmasın).
        let vtype = env.get_raw_value("Path").map(|v| v.vtype).unwrap_or(RegType::REG_EXPAND_SZ);
        let new = if old.is_empty() { dir.clone() } else { format!("{};{}", old.trim_end_matches(';'), dir) };
        let bytes: Vec<u8> = new.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect();
        env.set_raw_value("Path", &winreg::RegValue { bytes: bytes.into(), vtype }).map_err(|e| e.to_string())?;
    }
    // setx açık programlara "ortam değişti" haberini de yollar.
    let _ = std::process::Command::new("setx").args(["BCANVAS_HOME", &dir]).stdout(std::process::Stdio::null()).status();
    Ok(json!({ "ok": true, "klasor": dir, "eklendi": !present, "not": "Yeni açılan terminallerde ve botlarda 'bcanvas' çalışır." }))
}
#[cfg(not(windows))]
fn install() -> Result<Value, String> {
    Err("Bu komut Windows içindir".into())
}

/* ---------- Komutlar ---------- */

/// Metin değeri JSON'a: sayı ve doğru/yanlış tanınır.
fn scalar(s: &str) -> Value {
    match s {
        "true" => json!(true),
        "false" => json!(false),
        _ => s.parse::<i64>().map(|n| json!(n)).or_else(|_| s.parse::<f64>().map(|n| json!(n))).unwrap_or_else(|_| json!(s)),
    }
}

/// Göreli dosya yolunu tam yola çevirir (uygulama başka klasörde çalışır).
fn media(s: &str) -> Result<String, String> {
    if s.starts_with("http://") || s.starts_with("https://") {
        return Ok(s.into());
    }
    let p = std::path::absolute(s).map_err(|e| e.to_string())?;
    if p.is_file() { Ok(p.display().to_string()) } else { Err(format!("Dosya yok: {}", p.display())) }
}

fn parse_flags(args: &[String]) -> Result<(Vec<String>, Map<String, Value>), String> {
    let (mut pos, mut out, mut extra) = (vec![], Map::new(), Map::new());
    let mut files: std::collections::BTreeMap<&str, Vec<Value>> = Default::default();
    let mut it = args.iter();
    while let Some(a) = it.next() {
        let Some(flag) = a.strip_prefix("--") else {
            pos.push(a.clone());
            continue;
        };
        let mut val = || it.next().cloned().ok_or(format!("--{flag} için değer gerekli"));
        match flag {
            "oran" | "cozunurluk" | "saglayici" | "proje" => {
                out.insert(flag.into(), json!(val()?));
            }
            "sure" | "adet" => {
                let v = val()?;
                let n: f64 = v.parse().map_err(|_| format!("--{flag} sayı olmalı: {v}"))?;
                out.insert(flag.into(), json!(n));
            }
            "ref" => files.entry("gorseller").or_default().push(json!(media(&val()?)?)),
            "video" => files.entry("videolar").or_default().push(json!(media(&val()?)?)),
            "ses" => files.entry("sesler").or_default().push(json!(media(&val()?)?)),
            "seffaf" => {
                out.insert("seffaf".into(), json!(true));
            }
            "bekleme" => {
                out.insert("bekle".into(), json!(false));
            }
            "ayar" => {
                let v = val()?;
                let (k, x) = v.split_once('=').ok_or("--ayar ad=değer biçiminde olmalı")?;
                extra.insert(k.into(), scalar(x));
            }
            "prompt-dosya" => {
                let f = val()?;
                let t = std::fs::read_to_string(&f).map_err(|e| format!("{f}: {e}"))?;
                out.insert("prompt".into(), json!(t.trim_start_matches('\u{feff}').trim()));
            }
            _ => return Err(format!("Bilinmeyen seçenek: --{flag}")),
        }
    }
    for (k, v) in files {
        out.insert(k.into(), Value::Array(v));
    }
    if !extra.is_empty() {
        out.insert("ayarlar".into(), Value::Object(extra));
    }
    Ok((pos, out))
}

fn main() {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut agent = std::env::var("BCANVAS_AJAN").unwrap_or_else(|_| "Bot".into());
    if let Some(i) = args.iter().position(|a| a == "--ajan") {
        if i + 1 >= args.len() {
            fail(2, "--ajan için bot adı gerekli");
        }
        agent = args.remove(i + 1);
        args.remove(i);
    }
    let Some(cmd) = args.first().cloned() else {
        println!("{HELP}");
        return;
    };
    let rest = &args[1..];
    match cmd.as_str() {
        "yardim" | "help" | "--help" | "-h" => println!("{HELP}"),
        "surum" | "--version" => println!("{}", env!("CARGO_PKG_VERSION")),
        "kur" => match install() {
            Ok(v) => println!("{v}"),
            Err(e) => fail(1, &e),
        },
        "durum" => println!("{}", json!({ "ok": true, "acik": health().is_some(), "hazir": health() == Some(true), "surum": env!("CARGO_PKG_VERSION") })),
        "ac" => {
            ensure_app();
            println!("{}", json!({ "ok": true, "hazir": true }));
        }
        "araclar" => {
            ensure_app();
            match http("GET", "/api/araclar", "", &agent, Duration::from_secs(10)) {
                Ok((200, v)) => println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default()),
                Ok((c, _)) => fail(1, &format!("Sunucu hatası {c}")),
                Err(e) => fail(1, &e),
            }
        }
        "ucuz" | "uret" if rest.first().is_none_or(|a| !a.trim_start().starts_with('{') && !a.starts_with('@')) => {
            let (pos, mut o) = parse_flags(rest).unwrap_or_else(|e| fail(2, &e));
            let Some(model) = pos.first() else { fail(2, &format!("Kullanım: bcanvas {cmd} <model> ...")) };
            o.insert("model".into(), json!(model));
            if cmd == "ucuz" {
                if let Some(n) = o.remove("gorseller").and_then(|g| g.as_array().map(Vec::len)) {
                    o.insert("gorsel_sayisi".into(), json!(n));
                }
                call("en_ucuz", Value::Object(o), &agent)
            }
            if pos.len() > 2 {
                fail(2, "Prompt'u tırnak içinde tek parça yaz ya da --prompt-dosya kullan");
            }
            if let Some(p) = pos.get(1) {
                o.insert("prompt".into(), json!(p));
            }
            call("hizli_uret", Value::Object(o), &agent)
        }
        "saglayicilar" => call("saglayicilar", json!({}), &agent),
        "modeller" => {
            let args = match rest.first().map(String::as_str) {
                None => json!({}),
                Some(t @ ("image" | "video" | "audio")) if rest.len() == 1 => json!({ "tur": t }),
                Some(_) => json!({ "ara": rest.join(" ") }),
            };
            call("modeller", args, &agent)
        }
        "fiyat-yenile" => call("fiyat_yenile", json!({}), &agent),
        "odeme" => match rest.first() {
            Some(p) => call("odeme_ac", json!({ "saglayici": p }), &agent),
            None => fail(2, "Kullanım: bcanvas odeme <sağlayıcı>"),
        },
        "zincir" => match rest.first() {
            Some(id) => call("uret", json!({ "idler": [id], "zincir": true, "bekle": true }), &agent),
            None => fail(2, "Kullanım: bcanvas zincir <kart-id> (id: bcanvas tuval)"),
        },
        "isler" => call("is_durumu", json!({}), &agent),
        "tuval" => call("tuval_oku", json!({}), &agent),
        "projeler" => call("projeler", json!({}), &agent),
        "proje" => match rest.first() {
            Some(n) => call("proje_ac", json!({ "ad": n }), &agent),
            None => fail(2, "Kullanım: bcanvas proje <ad>|bugun"),
        },
        "yukle" => {
            let Some(f) = rest.first() else { fail(2, "Kullanım: bcanvas yukle <dosya|url> [\"başlık\"]") };
            let path = media(f).unwrap_or_else(|e| fail(1, &e));
            let mut a = json!({ "tur": "image", "medya": path });
            if let Some(t) = rest.get(1) {
                a["baslik"] = json!(t);
            }
            call("kart_ekle", a, &agent)
        }
        tool => {
            if !tool.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                fail(2, &format!("Bilinmeyen komut: {tool}. bcanvas yardim"));
            }
            let raw = match rest.first() {
                Some(a) if a.starts_with('@') => std::fs::read_to_string(&a[1..]).unwrap_or_else(|e| fail(1, &e.to_string())),
                Some(a) => a.clone(),
                None => "{}".into(),
            };
            let v: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or_else(|e| fail(2, &format!("Geçersiz JSON: {e}")));
            // "uret" ham JSON ile çağrılırsa kart id'leriyle çalışan tuval aracıdır.
            call(tool, v, &agent)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(a: &[&str]) -> Result<(Vec<String>, Map<String, Value>), String> {
        parse_flags(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn flags() {
        let (pos, o) = p(&["seedance 2.5", "bir kedi", "--sure", "5", "--cozunurluk", "720p", "--ayar", "draft=true", "--ref", "https://x/y.png", "--video", "https://x/y.mp4", "--bekleme"]).unwrap();
        assert_eq!(pos, ["seedance 2.5", "bir kedi"]);
        assert_eq!(o["sure"], 5.0);
        assert_eq!(o["ayarlar"]["draft"], true);
        assert_eq!(o["gorseller"][0], "https://x/y.png");
        assert_eq!(o["videolar"][0], "https://x/y.mp4");
        assert_eq!(o["bekle"], false);
        assert!(p(&["m", "--sure"]).is_err());
        assert!(p(&["m", "--sure", "beş"]).is_err());
        assert!(p(&["m", "--yok"]).is_err());
        assert!(p(&["m", "--ref", "olmayan-dosya.png"]).is_err());
    }

    #[test]
    fn agent_name_is_header_safe() {
        assert_eq!(encode("Tasarım Stüdyosu"), "Tasar%C4%B1m%20St%C3%BCdyosu");
    }
}
