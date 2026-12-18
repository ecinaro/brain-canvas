//! ElevenLabs bağlayıcısı (kendi API'si, kullanıcının hesabı): seslendirme, ses değiştirme, çeviri (dublaj).
//! Anahtar: ELEVENLABS_API_KEY (ya da XI_API_KEY) ortam değişkeni; dosyaya ve depoya yazılmaz.

use crate::jobs::JobSpec;
use crate::Store;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const API: &str = "https://api.elevenlabs.io";

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().timeout(Duration::from_secs(600)).build().expect("HTTP istemcisi"))
}

pub fn api_key() -> Result<String, String> {
    for name in ["ELEVENLABS_API_KEY", "XI_API_KEY"] {
        if let Ok(k) = std::env::var(name) {
            if !k.trim().is_empty() {
                return Ok(k.trim().to_string());
            }
        }
        #[cfg(windows)]
        {
            use winreg::enums::HKEY_CURRENT_USER;
            if let Ok(env) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey("Environment") {
                if let Ok(k) = env.get_value::<String, _>(name) {
                    if !k.trim().is_empty() {
                        return Ok(k.trim().to_string());
                    }
                }
            }
        }
    }
    Err("ElevenLabs anahtarı bulunamadı (ELEVENLABS_API_KEY ortam değişkeni).".into())
}

/// Hata gövdesini sade mesaja çevirir.
async fn check(resp: reqwest::Response) -> Result<reqwest::Response, String> {
    let status = resp.status();
    if status.is_success() {
        return Ok(resp);
    }
    let body: Value = resp.json().await.unwrap_or(json!({}));
    let detail = body
        .pointer("/detail/message")
        .or_else(|| body.get("detail"))
        .map(|d| d.as_str().map(str::to_string).unwrap_or_else(|| d.to_string()))
        .unwrap_or_default();
    let head = match status.as_u16() {
        401 => "ElevenLabs anahtarı geçersiz",
        402 | 403 => "ElevenLabs kotası ya da planı yetmiyor",
        422 => "ElevenLabs girdiyi kabul etmedi",
        429 => "ElevenLabs çok fazla istek; biraz sonra tekrar dene",
        _ => "ElevenLabs hatası",
    };
    Err(if detail.is_empty() { format!("{head} ({status})") } else { format!("{head}: {detail}") })
}

static VOICES: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// Hesaptaki sesler (ad, kimlik). Hazır sesler + kullanıcının klonları.
pub async fn voices() -> Result<Vec<(String, String)>, String> {
    let resp = client()
        .get(format!("{API}/v1/voices"))
        .header("xi-api-key", api_key()?)
        .send()
        .await
        .map_err(|e| format!("ElevenLabs'a ulaşılamadı: {e}"))?;
    let body: Value = check(resp).await?.json().await.map_err(|e| e.to_string())?;
    let list: Vec<(String, String)> = body["voices"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| Some((v["name"].as_str()?.to_string(), v["voice_id"].as_str()?.to_string())))
                .collect()
        })
        .unwrap_or_default();
    *VOICES.lock().unwrap() = list.clone();
    Ok(list)
}

/// Ses adını kimliğe çevirir ("Liam" ya da "Liam - Energetic..." ya da doğrudan kimlik).
async fn voice_id(v: &str) -> Result<String, String> {
    let find = |list: &[(String, String)]| {
        let low = v.to_lowercase();
        list.iter()
            .find(|(n, id)| n.to_lowercase() == low || id == v || n.to_lowercase().split(" - ").next() == Some(low.as_str()))
            .map(|(_, id)| id.clone())
    };
    if let Some(id) = find(&VOICES.lock().unwrap()) {
        return Ok(id);
    }
    if let Some(id) = find(&voices().await?) {
        return Ok(id);
    }
    if v.len() >= 18 && v.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Ok(v.to_string());
    }
    Err(format!("ElevenLabs hesabında \"{v}\" adlı ses yok."))
}

fn read_asset(app: &AppHandle, input: &Value, key: &str) -> Result<(Vec<u8>, String), String> {
    let rel = input
        .pointer(&format!("/{key}/$asset"))
        .and_then(Value::as_str)
        .ok_or("Bu karta bir ses (ya da video) bağla.")?;
    let dir = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let path = dir.join(rel);
    let bytes = std::fs::read(&path).map_err(|e| format!("Dosya okunamadı: {e}"))?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("ses.mp3").to_string();
    Ok((bytes, name))
}

fn file_part(bytes: Vec<u8>, name: &str) -> Result<reqwest::multipart::Part, String> {
    reqwest::multipart::Part::bytes(bytes)
        .file_name(name.to_string())
        .mime_str(&crate::storage::mime_from_name(name))
        .map_err(|e| e.to_string())
}

fn mime_of(resp: &reqwest::Response, fallback: &str) -> String {
    resp.headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_string())
        .filter(|m| m.starts_with("audio/") || m.starts_with("video/"))
        .unwrap_or_else(|| fallback.to_string())
}

pub struct Output {
    pub files: Vec<(Vec<u8>, String)>,
    pub task_id: Option<String>,
    pub seconds: f64,
}

/// `on_task`: dublaj işinin kimliği alınınca çağrılır (uygulama kapanırsa kaldığı yerden sürsün).
pub async fn run(
    app: &AppHandle,
    spec: &JobSpec,
    resume: Option<String>,
    on_task: impl Fn(&str),
    on_step: impl Fn(&str),
) -> Result<Output, String> {
    let started = Instant::now();
    let p = &spec.input;
    let s = |k: &str, d: &str| p.get(k).and_then(Value::as_str).unwrap_or(d).to_string();
    let key = api_key()?;
    let out_fmt = "mp3_44100_128";
    match spec.model.as_str() {
        "tts" => {
            let vid = voice_id(&s("voice", "Liam")).await?;
            on_step("generating");
            let body = json!({
                "text": s("text", ""),
                "model_id": s("model_id", "eleven_multilingual_v2"),
                "voice_settings": {
                    "stability": p.get("stability").and_then(Value::as_f64).unwrap_or(0.5),
                    "similarity_boost": p.get("similarity_boost").and_then(Value::as_f64).unwrap_or(0.75),
                }
            });
            let resp = client()
                .post(format!("{API}/v1/text-to-speech/{vid}?output_format={out_fmt}"))
                .header("xi-api-key", &key)
                .json(&body)
                .send()
                .await
                .map_err(|e| format!("ElevenLabs'a ulaşılamadı: {e}"))?;
            let resp = check(resp).await?;
            let mime = mime_of(&resp, "audio/mpeg");
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
            Ok(Output { files: vec![(bytes, mime)], task_id: None, seconds: started.elapsed().as_secs_f64() })
        }
        "sts" => {
            let vid = voice_id(&s("voice", "Liam")).await?;
            let (bytes, name) = read_asset(app, p, "audio")?;
            on_step("generating");
            let form = reqwest::multipart::Form::new()
                .part("audio", file_part(bytes, &name)?)
                .text("model_id", s("model_id", "eleven_multilingual_sts_v2"))
                .text("remove_background_noise", p.get("remove_background_noise").and_then(Value::as_bool).unwrap_or(false).to_string());
            let resp = client()
                .post(format!("{API}/v1/speech-to-speech/{vid}?output_format={out_fmt}"))
                .header("xi-api-key", &key)
                .multipart(form)
                .send()
                .await
                .map_err(|e| format!("ElevenLabs'a ulaşılamadı: {e}"))?;
            let resp = check(resp).await?;
            let mime = mime_of(&resp, "audio/mpeg");
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
            Ok(Output { files: vec![(bytes, mime)], task_id: None, seconds: started.elapsed().as_secs_f64() })
        }
        "dubbing" => {
            let target = s("target_lang", "en");
            let id = match resume {
                Some(id) => id,
                None => {
                    let (bytes, name) = read_asset(app, p, "audio")?;
                    let mut form = reqwest::multipart::Form::new()
                        .part("file", file_part(bytes, &name)?)
                        .text("target_lang", target.clone())
                        .text("num_speakers", "0");
                    let src = s("source_lang", "auto");
                    if src != "auto" {
                        form = form.text("source_lang", src);
                    }
                    let resp = client()
                        .post(format!("{API}/v1/dubbing"))
                        .header("xi-api-key", &key)
                        .multipart(form)
                        .send()
                        .await
                        .map_err(|e| format!("ElevenLabs'a ulaşılamadı: {e}"))?;
                    let body: Value = check(resp).await?.json().await.map_err(|e| e.to_string())?;
                    let id = body["dubbing_id"].as_str().ok_or("Dublaj kimliği alınamadı")?.to_string();
                    on_task(&id);
                    id
                }
            };
            on_step("generating");
            let mut delay = 5u64;
            loop {
                tokio::time::sleep(Duration::from_secs(delay)).await;
                delay = (delay + 2).min(15);
                if started.elapsed() > Duration::from_secs(60 * 60) {
                    return Err("Dublaj çok uzun sürdü; ElevenLabs panelinden bakılabilir.".into());
                }
                let Ok(resp) = client().get(format!("{API}/v1/dubbing/{id}")).header("xi-api-key", &key).send().await else { continue };
                let body: Value = check(resp).await?.json().await.map_err(|e| e.to_string())?;
                match body["status"].as_str().unwrap_or("") {
                    "dubbed" => break,
                    "failed" => {
                        let e = body["error"].as_str().unwrap_or("");
                        return Err(format!("Dublaj başarısız {e}").trim().to_string());
                    }
                    _ => {}
                }
            }
            let resp = client()
                .get(format!("{API}/v1/dubbing/{id}/audio/{target}"))
                .header("xi-api-key", &key)
                .send()
                .await
                .map_err(|e| format!("Dublaj indirilemedi: {e}"))?;
            let resp = check(resp).await?;
            let mime = mime_of(&resp, "audio/mpeg");
            let bytes = resp.bytes().await.map_err(|e| e.to_string())?.to_vec();
            Ok(Output { files: vec![(bytes, mime)], task_id: Some(id), seconds: started.elapsed().as_secs_f64() })
        }
        other => Err(format!("Bilinmeyen ElevenLabs işlemi: {other}")),
    }
}
