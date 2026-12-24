//! ElevenLabs: ses değiştirme ve çeviri (dublaj), kullanıcının kendi hesabıyla.
//!
//! İki yol var: ElevenLabs CLI'ında giriş yapılmışsa o kullanılır (anahtar gerekmez), yoksa ELEVENLABS_API_KEY.
//! İkisi de hesabın aylık kotasından düşer.

use crate::agent::{no_window, which};
use crate::jobs::JobSpec;
use crate::providers::{client, read_key};
use crate::Store;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const API: &str = "https://api.elevenlabs.io";
const STS_MODEL: &str = "eleven_multilingual_sts_v2";

/// Hesaba nasıl ulaşılacağı.
enum Via {
    Cli(PathBuf),
    Key(String),
}

fn cli(exe: &Path, args: &[String]) -> Result<Value, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args).args(["--format", "json"]).stdin(Stdio::null());
    no_window(&mut cmd);
    let out = cmd.output().map_err(|e| format!("ElevenLabs CLI çalışmadı: {e}"))?;
    let v: Value = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    if out.status.success() {
        return Ok(v);
    }
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let msg = ["/error/message", "/detail/message", "/message", "/error", "/detail"].iter().find_map(|p| v.pointer(p).and_then(Value::as_str)).map(str::to_string);
    let msg = msg.unwrap_or_else(|| err.lines().last().unwrap_or("bilinmeyen hata").to_string());
    Err(if msg.to_lowercase().contains("quota") { format!("ElevenLabs kotası yetmiyor ({msg})") } else { format!("ElevenLabs: {msg}") })
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn logged_in(v: &Value) -> bool {
    v["schemes"].as_array().is_some_and(|a| a.iter().any(|s| s["logged_in"] == true))
}

fn via() -> Result<Via, String> {
    if let Some(exe) = which("elevenlabs") {
        if cli(&exe, &args(&["auth", "status"])).is_ok_and(|v| logged_in(&v)) {
            return Ok(Via::Cli(exe));
        }
    }
    read_key("ELEVENLABS_API_KEY")
        .map(Via::Key)
        .ok_or_else(|| "ElevenLabs bağlı değil. Ayarlar → CLI'lar'dan giriş yap ya da anahtarını ekle.".into())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

/// Hata gövdesini sade mesaja çevirir.
async fn check(resp: Result<reqwest::Response, reqwest::Error>) -> Result<reqwest::Response, String> {
    let resp = resp.map_err(|e| format!("ElevenLabs'a ulaşılamadı: {}", e.without_url()))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body: Value = resp.json().await.unwrap_or(json!({}));
    let detail = body.pointer("/detail/message").or_else(|| body.get("detail")).and_then(Value::as_str).unwrap_or("").to_string();
    let head = match status.as_u16() {
        401 => "ElevenLabs anahtarı geçersiz",
        402 | 403 => "ElevenLabs kotası ya da planı yetmiyor",
        422 => "ElevenLabs girdiyi kabul etmedi",
        429 => "ElevenLabs çok fazla istek; biraz sonra tekrar dene",
        _ => "ElevenLabs hatası",
    };
    Err(if detail.is_empty() { format!("{head} ({status})") } else { format!("{head}: {detail}") })
}

async fn get(key: &str, path: &str) -> Result<reqwest::Response, String> {
    check(client().get(format!("{API}{path}")).header("xi-api-key", key).send().await).await
}

async fn post(key: &str, path: &str, form: reqwest::multipart::Form) -> Result<reqwest::Response, String> {
    check(client().post(format!("{API}{path}")).header("xi-api-key", key).multipart(form).send().await).await
}

async fn bytes(r: reqwest::Response) -> Result<Vec<u8>, String> {
    Ok(r.bytes().await.map_err(|e| e.to_string())?.to_vec())
}

/// Aynı okuma isteği: CLI ile ya da doğrudan API'den.
async fn read(via: &Via, cli_args: Vec<String>, path: &str) -> Result<Value, String> {
    match via {
        Via::Cli(exe) => {
            let exe = exe.clone();
            blocking(move || cli(&exe, &cli_args)).await
        }
        Via::Key(k) => get(k, path).await?.json().await.map_err(|e| e.to_string()),
    }
}

/// None: bağlı değil. Bağlıysa kotada kalan karakter.
pub async fn state() -> Option<Result<Option<i64>, String>> {
    let via = blocking(via).await.ok()?;
    Some(
        read(&via, args(&["user", "subscription", "get"]), "/v1/user/subscription")
            .await
            .map(|v| v["character_limit"].as_i64().zip(v["character_count"].as_i64()).map(|(l, c)| (l - c).max(0))),
    )
}

#[derive(Serialize, Clone)]
pub struct Voice {
    pub id: String,
    pub name: String,
    /// Kullanıcının kendi sesi (klon)
    pub mine: bool,
}

static VOICES: Mutex<Vec<Voice>> = Mutex::new(Vec::new());

fn parse_voices(v: &Value) -> Vec<Voice> {
    let mut list: Vec<Voice> = v["voices"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            Some(Voice { id: v["voice_id"].as_str()?.into(), name: v["name"].as_str()?.trim().into(), mine: v["category"] == "cloned" || v["category"] == "generated" })
        })
        .collect();
    // Kullanıcının kendi sesleri en üstte.
    list.sort_by_key(|v| (!v.mine, v.name.to_lowercase()));
    list
}

pub async fn voices() -> Result<Vec<Voice>, String> {
    let via = blocking(via).await?;
    let list = parse_voices(&read(&via, args(&["voices", "search", "--page-size", "100"]), "/v2/voices?page_size=100").await?);
    *VOICES.lock().unwrap() = list.clone();
    Ok(list)
}

/// Ses adını kimliğe çevirir ("EREN V4", "Roger" ya da doğrudan kimlik).
fn find_voice(list: &[Voice], v: &str) -> Option<String> {
    let low = v.trim().to_lowercase();
    list.iter()
        .find(|x| x.id == v || x.name.to_lowercase() == low)
        .or_else(|| list.iter().find(|x| x.name.to_lowercase().split([' ', '-', '–']).next() == Some(low.as_str())))
        .map(|x| x.id.clone())
}

async fn voice_id(v: &str) -> Result<String, String> {
    if v.trim().is_empty() {
        return Err("Bir ses seç.".into());
    }
    let cached = VOICES.lock().unwrap().clone();
    if let Some(id) = find_voice(&cached, v) {
        return Ok(id);
    }
    find_voice(&voices().await?, v).ok_or_else(|| format!("ElevenLabs hesabında \"{v}\" adlı ses yok."))
}

fn source_file(app: &AppHandle, input: &Value) -> Result<PathBuf, String> {
    let rel = input.pointer("/audio/$asset").and_then(Value::as_str).ok_or("Bu karta bir ses bağla.")?;
    let dir = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    Ok(dir.join(rel))
}

fn part(path: &Path) -> Result<reqwest::multipart::Part, String> {
    let data = std::fs::read(path).map_err(|e| format!("Dosya okunamadı: {e}"))?;
    let mime = crate::storage::mime_from_name(&path.to_string_lossy());
    reqwest::multipart::Part::bytes(data)
        .file_name(format!("ses.{}", crate::storage::ext_from_mime(&mime)))
        .mime_str(&mime)
        .map_err(|e| e.to_string())
}

/// CLI'ın dosyaya yazdığı sonucu okur ve geçici dosyayı siler.
async fn cli_file(exe: PathBuf, mut a: Vec<String>) -> Result<Vec<u8>, String> {
    let out = std::env::temp_dir().join(format!("bc-ses-{}.mp3", uuid::Uuid::new_v4()));
    a.extend(["-o".into(), out.display().to_string()]);
    blocking(move || {
        let r = cli(&exe, &a).and_then(|_| std::fs::read(&out).map_err(|_| "ElevenLabs sonuç vermedi.".to_string()));
        let _ = std::fs::remove_file(&out);
        r.and_then(|b| if b.is_empty() { Err("ElevenLabs boş sonuç verdi.".into()) } else { Ok(b) })
    })
    .await
}

fn sts_args(voice: &str, file: &Path, denoise: bool) -> Vec<String> {
    let file = file.display().to_string();
    // --no-retry: kota iki kez harcanmasın.
    args(&["speech-to-speech", "convert", "--voice-id", voice, "--audio", &file, "--model-id", STS_MODEL, "--remove-background-noise", if denoise { "true" } else { "false" }, "--no-retry"])
}

fn dub_args(file: &Path, target: &str, source: &str) -> Vec<String> {
    let mut a = args(&["dubbing", "create", "--file", &file.display().to_string(), "--target-lang", target, "--num-speakers", "0", "--no-retry"]);
    if source != "auto" {
        a.extend(args(&["--source-lang", source]));
    }
    a
}

pub struct Output {
    pub bytes: Vec<u8>,
    pub task_id: Option<String>,
    pub seconds: f64,
}

/// `on_task`: dublaj işinin kimliği alınınca çağrılır (uygulama kapanırsa kaldığı yerden sürsün).
pub async fn run(app: &AppHandle, spec: &JobSpec, resume: Option<String>, on_task: impl Fn(&str), on_step: impl Fn(&str)) -> Result<Output, String> {
    let started = Instant::now();
    let p = &spec.input;
    let s = |k: &str, d: &str| p.get(k).and_then(Value::as_str).unwrap_or(d).to_string();
    let via = blocking(via).await?;
    let done = |bytes, task_id| Ok(Output { bytes, task_id, seconds: started.elapsed().as_secs_f64() });
    match spec.model.as_str() {
        "sts" => {
            let vid = voice_id(&s("voice", "")).await?;
            let file = source_file(app, p)?;
            let denoise = p["remove_background_noise"] == true;
            on_step("generating");
            let out = match via {
                Via::Cli(exe) => cli_file(exe, sts_args(&vid, &file, denoise)).await?,
                Via::Key(key) => {
                    let form = reqwest::multipart::Form::new().part("audio", part(&file)?).text("model_id", STS_MODEL).text("remove_background_noise", denoise.to_string());
                    bytes(post(&key, &format!("/v1/speech-to-speech/{vid}?output_format=mp3_44100_128"), form).await?).await?
                }
            };
            done(out, None)
        }
        "dubbing" => {
            let target = s("target_lang", "en");
            let id = match resume {
                Some(id) => id,
                None => {
                    let file = source_file(app, p)?;
                    let source = s("source_lang", "auto");
                    let v: Value = match &via {
                        Via::Cli(exe) => {
                            let (exe, a) = (exe.clone(), dub_args(&file, &target, &source));
                            blocking(move || cli(&exe, &a)).await?
                        }
                        Via::Key(key) => {
                            let mut form = reqwest::multipart::Form::new().part("file", part(&file)?).text("target_lang", target.clone()).text("num_speakers", "0");
                            if source != "auto" {
                                form = form.text("source_lang", source);
                            }
                            post(key, "/v1/dubbing", form).await?.json().await.map_err(|e| e.to_string())?
                        }
                    };
                    let id = v["dubbing_id"].as_str().ok_or("Dublaj kimliği alınamadı")?.to_string();
                    on_task(&id);
                    id
                }
            };
            if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                return Err("Geçersiz dublaj kimliği".into());
            }
            on_step("generating");
            let mut delay = 5u64;
            loop {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                delay = (delay + 2).min(15);
                if started.elapsed() > Duration::from_secs(60 * 60) {
                    return Err("Dublaj çok uzun sürdü; ElevenLabs panelinden bakılabilir.".into());
                }
                let v = read(&via, args(&["dubbing", "get", "--dubbing-id", &id]), &format!("/v1/dubbing/{id}")).await?;
                match v["status"].as_str().unwrap_or("") {
                    "dubbed" => break,
                    "failed" => return Err(format!("Dublaj başarısız. {}", v["error"].as_str().unwrap_or("")).trim().to_string()),
                    _ => {}
                }
            }
            let out = match via {
                Via::Cli(exe) => cli_file(exe, args(&["dubbing", "audio", "get", "--dubbing-id", &id, "--language-code", &target])).await?,
                Via::Key(key) => bytes(get(&key, &format!("/v1/dubbing/{id}/audio/{target}")).await?).await?,
            };
            done(out, Some(id))
        }
        other => Err(format!("Bilinmeyen ElevenLabs işlemi: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voices_sorted_and_found() {
        let l = parse_voices(&json!({"voices": [
            {"voice_id": "r", "name": "Roger - Laid-Back", "category": "premade"},
            {"voice_id": "e", "name": "SESIM V4", "category": "cloned"},
            {"voice_id": "c", "name": "Ece – Sweet", "category": "professional"}]}));
        assert_eq!(l[0].id, "e");
        assert_eq!(find_voice(&l, "sesim v4").as_deref(), Some("e"));
        assert_eq!(find_voice(&l, "Roger").as_deref(), Some("r"));
        assert_eq!(find_voice(&l, "c").as_deref(), Some("c"));
        assert_eq!(find_voice(&l, "yok"), None);
    }

    /// Hesapta giriş gerekir; kota harcamaz (--dry-run ve okuma): `cargo test eleven -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn cli_accepts_our_commands() {
        let exe = which("elevenlabs").expect("elevenlabs CLI");
        let wav = std::env::temp_dir().join(format!("bc-{}.wav", uuid::Uuid::new_v4()));
        std::fs::write(&wav, b"RIFF....WAVE").unwrap();
        let get_audio = args(&["dubbing", "audio", "get", "--dubbing-id", "x", "--language-code", "en", "-o", "x.mp3"]);
        for mut a in [sts_args("abc", &wav, true), dub_args(&wav, "en", "tr"), args(&["dubbing", "get", "--dubbing-id", "x"]), get_audio] {
            a.push("--dry-run".into());
            let v = cli(&exe, &a).unwrap_or_else(|e| panic!("{a:?}: {e}"));
            println!("{}", v.to_string().chars().take(260).collect::<String>());
        }
        let _ = std::fs::remove_file(&wav);
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        println!("kalan {:?}, ses {}", rt.block_on(state()), rt.block_on(voices()).unwrap().len());
        let m = cli(&exe, &args(&["models", "list"])).unwrap();
        assert!(m.to_string().contains(STS_MODEL), "model listede yok");
    }
}
