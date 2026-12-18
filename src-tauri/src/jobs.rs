//! Üretim işleri: Kie AI'ye gönder, durumu izle, sonucu indir, kütüphaneye yaz, künyeyi kaydet.
//!
//! Akış: sırada → (girdi dosyaları yükleniyor) → gönderildi → üretiliyor → hazırlanıyor (indirme) → hazır.
//! Her adım arayüze "job" olayıyla bildirilir. İş satırı canvas.db'de durur; uygulama kapanırsa
//! açılışta görev numarasıyla sorgulamaya devam edilir.

use crate::storage::{self, Asset, Kunye};
use crate::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Semaphore;

const API: &str = "https://api.kie.ai";
const UPLOAD_API: &str = "https://kieai.redpandaai.co/api/file-stream-upload";
const MAX_WAIT: Duration = Duration::from_secs(45 * 60);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct JobSpec {
    pub id: String,
    pub project_id: String,
    pub card_id: String,
    pub provider: String,
    /// Kie AI model adı (createTask gövdesindeki "model")
    pub model: String,
    pub model_label: String,
    /// "image" | "video" | "audio"
    pub kind: String,
    /// Model girdisi. Yerel dosyalar {"$asset": "<göreli yol>"} olarak gelir; gönderimden önce yüklenir.
    pub input: Value,
    pub prompt: String,
    pub params: Value,
    pub aspect: Option<String>,
    pub seed: Option<String>,
    pub estimate: Option<f64>,
    pub source_cards: Vec<String>,
    /// Model şeffaf arka plan desteklemiyorsa: sonuç ayrıca arka plan silme modelinden geçer.
    #[serde(default)]
    pub remove_bg: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct ResultAsset {
    #[serde(flatten)]
    pub asset: Asset,
    pub kunye: Kunye,
}

#[derive(Serialize, Clone, Debug)]
pub struct JobEvent {
    pub id: String,
    pub project_id: String,
    pub card_id: String,
    /// queued | uploading | submitted | waiting | generating | downloading | done | error | cancelled
    pub step: String,
    pub progress: Option<f64>,
    pub message: Option<String>,
    pub assets: Vec<ResultAsset>,
}

/// İş kuyruğunun paylaşılan durumu.
pub struct Queue {
    pub sem: Arc<Semaphore>,
    pub limit: std::sync::Mutex<usize>,
    pub cancelled: std::sync::Mutex<std::collections::HashSet<String>>,
    /// Aynı yerel dosya bir oturumda bir kez yüklenir.
    pub uploads: std::sync::Mutex<HashMap<String, String>>,
}

impl Default for Queue {
    fn default() -> Self {
        Self {
            sem: Arc::new(Semaphore::new(3)),
            limit: std::sync::Mutex::new(3),
            cancelled: Default::default(),
            uploads: Default::default(),
        }
    }
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .build()
            .expect("HTTP istemcisi")
    })
}

/// Anahtar: önce ortam değişkeni, yoksa Windows kullanıcı ortamı (uygulama anahtar kaydından önce açıldıysa).
pub fn api_key() -> Result<String, String> {
    if let Ok(k) = std::env::var("KIE_API_KEY") {
        if !k.trim().is_empty() {
            return Ok(k.trim().to_string());
        }
    }
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(env) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Environment") {
            if let Ok(k) = env.get_value::<String, _>("KIE_API_KEY") {
                if !k.trim().is_empty() {
                    return Ok(k.trim().to_string());
                }
            }
        }
    }
    Err("Kie AI anahtarı bulunamadı (KIE_API_KEY).".into())
}

/// Kie AI hata kodlarını sade Türkçe mesaja çevirir.
pub fn kie_error(code: i64, msg: &str) -> String {
    let t = match code {
        401 => "Kie AI anahtarı geçersiz ya da eksik.",
        402 => "Kie AI kredisi yetersiz.",
        404 => "Model ya da uç nokta bulunamadı.",
        408 => "Üretim 10 dakikadan uzun sürdü, zaman aşımı.",
        422 => "Girdi geçersiz",
        429 => "Çok fazla istek; biraz sonra tekrar dene.",
        433 => "Bu IP adresinden istek kabul edilmiyor (Kie AI IP kısıtı).",
        455 => "Kie AI şu an bakımda.",
        501 => "Üretim başarısız oldu.",
        505 => "Bu özellik şu an kapalı.",
        _ => "Kie AI hatası",
    };
    if msg.is_empty() { t.into() } else { format!("{t} ({msg})") }
}

/// Kie cevabını okur: HTTP 200 olsa bile "code" alanı başarıyı belirler.
async fn kie_json(resp: reqwest::Response) -> Result<Value, String> {
    let status = resp.status();
    let body: Value = resp.json().await.map_err(|e| format!("Kie AI cevabı okunamadı: {e}"))?;
    let code = body.get("code").and_then(Value::as_i64).unwrap_or(status.as_u16() as i64);
    if code != 200 {
        let msg = body.get("msg").and_then(Value::as_str).unwrap_or("");
        return Err(kie_error(code, msg));
    }
    Ok(body)
}

pub async fn credits() -> Result<f64, String> {
    let resp = client()
        .get(format!("{API}/api/v1/chat/credit"))
        .bearer_auth(api_key()?)
        .send()
        .await
        .map_err(|e| format!("Kie AI'ye ulaşılamadı: {e}"))?;
    let body = kie_json(resp).await?;
    body.get("data").and_then(Value::as_f64).ok_or_else(|| "Bakiye okunamadı".into())
}

/// Yerel dosyayı Kie AI'nin geçici dosya alanına yükler, herkese açık adresini döner.
async fn upload(app: &AppHandle, rel: &str) -> Result<String, String> {
    let queue = app.state::<Queue>();
    if let Some(u) = queue.uploads.lock().unwrap().get(rel) {
        return Ok(u.clone());
    }
    let dir = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let path = dir.join(rel);
    let bytes = tokio_read(path.clone()).await?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("dosya").to_string();
    let mime = storage::mime_from_name(&name);
    let part = reqwest::multipart::Part::bytes(bytes).file_name(name.clone()).mime_str(&mime).map_err(storage::err)?;
    let form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("uploadPath", "braincanvas")
        .text("fileName", format!("{}-{}", uuid::Uuid::new_v4(), storage::sanitize(&name)));
    let resp = client()
        .post(UPLOAD_API)
        .bearer_auth(api_key()?)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Dosya yüklenemedi: {e}"))?;
    let body = kie_json(resp).await?;
    let url = body
        .pointer("/data/downloadUrl")
        .and_then(Value::as_str)
        .ok_or("Yüklenen dosyanın adresi alınamadı")?
        .to_string();
    queue.uploads.lock().unwrap().insert(rel.to_string(), url.clone());
    Ok(url)
}

async fn tokio_read(path: PathBuf) -> Result<Vec<u8>, String> {
    tauri::async_runtime::spawn_blocking(move || std::fs::read(&path))
        .await
        .map_err(storage::err)?
        .map_err(|e| format!("Dosya okunamadı: {e}"))
}

/// Girdideki {"$asset": yol} yer tutucularını yüklenmiş adreslerle değiştirir.
fn resolve_assets<'a>(
    app: &'a AppHandle,
    v: &'a mut Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        match v {
            Value::Object(map) => {
                if let Some(Value::String(rel)) = map.get("$asset") {
                    let url = upload(app, &rel.clone()).await?;
                    *v = Value::String(url);
                    return Ok(());
                }
                for (_, child) in map.iter_mut() {
                    resolve_assets(app, child).await?;
                }
            }
            Value::Array(items) => {
                for child in items.iter_mut() {
                    resolve_assets(app, child).await?;
                }
            }
            _ => {}
        }
        Ok(())
    })
}

async fn create_task(model: &str, input: &Value) -> Result<String, String> {
    let resp = client()
        .post(format!("{API}/api/v1/jobs/createTask"))
        .bearer_auth(api_key()?)
        .json(&json!({ "model": model, "input": input }))
        .send()
        .await
        .map_err(|e| format!("Kie AI'ye ulaşılamadı: {e}"))?;
    let body = kie_json(resp).await?;
    body.pointer("/data/taskId")
        .and_then(Value::as_str)
        .map(String::from)
        .ok_or_else(|| "Görev numarası alınamadı".into())
}

struct Finished {
    urls: Vec<String>,
    credits: Option<f64>,
    seconds: Option<f64>,
}

/// Görev bitene kadar sorgular (önce 3 sn, giderek 8 sn'ye çıkar).
async fn poll(app: &AppHandle, spec: &JobSpec, task_id: &str) -> Result<Finished, String> {
    let started = Instant::now();
    let mut delay = 3u64;
    let mut last_step = String::new();
    loop {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        delay = (delay + 1).min(8);
        if started.elapsed() > MAX_WAIT {
            return Err("Üretim çok uzun sürdü; görev Kie AI panelinde kontrol edilebilir.".into());
        }
        let resp = client()
            .get(format!("{API}/api/v1/jobs/recordInfo?taskId={task_id}"))
            .bearer_auth(api_key()?)
            .send()
            .await;
        // Geçici ağ hatası: bir sonraki turda tekrar dene.
        let Ok(resp) = resp else { continue };
        let body = match kie_json(resp).await {
            Ok(b) => b,
            Err(e) if e.contains("Çok fazla istek") => continue,
            Err(e) => return Err(e),
        };
        let d = &body["data"];
        let state = d["state"].as_str().unwrap_or("");
        match state {
            "success" => {
                let parsed: Value = d["resultJson"]
                    .as_str()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_else(|| d["response"].clone());
                let urls = parsed["resultUrls"]
                    .as_array()
                    .map(|a| a.iter().filter_map(|u| u.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                return Ok(Finished { urls, credits: d["creditsConsumed"].as_f64(), seconds: d["costTime"].as_f64() });
            }
            "fail" => {
                let msg = d["failMsg"].as_str().unwrap_or("");
                return Err(if msg.is_empty() { "Üretim başarısız oldu.".into() } else { format!("Üretim başarısız: {msg}") });
            }
            _ => {
                let step = if state == "generating" { "generating" } else { "waiting" };
                let progress = d["progress"].as_f64();
                if step != last_step || progress.is_some() {
                    emit(app, spec, step, progress, None, vec![]);
                    last_step = step.into();
                }
            }
        }
    }
}

fn emit(app: &AppHandle, spec: &JobSpec, step: &str, progress: Option<f64>, message: Option<String>, assets: Vec<ResultAsset>) {
    let _ = app.emit(
        "job",
        JobEvent {
            id: spec.id.clone(),
            project_id: spec.project_id.clone(),
            card_id: spec.card_id.clone(),
            step: step.into(),
            progress,
            message,
            assets,
        },
    );
}

fn db<T>(app: &AppHandle, f: impl FnOnce(&rusqlite::Connection, &PathBuf) -> Result<T, String>) -> Result<T, String> {
    let store = app.state::<Store>();
    let dir = store.data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let guard = store.conn.lock().unwrap();
    let conn = guard.as_ref().ok_or("Veritabanı açık değil")?;
    f(conn, &dir)
}

/// Sonuç adreslerini indirir, kütüphaneye yazar ve künyeyi kaydeder.
async fn download_all(app: &AppHandle, spec: &JobSpec, task_id: &str, fin: &Finished) -> Result<Vec<ResultAsset>, String> {
    let mut out = Vec::new();
    for (i, url) in fin.urls.iter().enumerate() {
        let resp = client().get(url).send().await.map_err(|e| format!("Sonuç indirilemedi: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Sonuç indirilemedi ({})", resp.status()));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.split(';').next().unwrap_or("").trim().to_string())
            .filter(|m| !m.is_empty() && m != "application/octet-stream" && m != "binary/octet-stream")
            .unwrap_or_else(|| {
                let from_url = storage::mime_from_name(url.split(['?', '#']).next().unwrap_or(url));
                if from_url != "application/octet-stream" { from_url } else { default_mime(&spec.kind).into() }
            });
        let bytes = resp.bytes().await.map_err(|e| format!("Sonuç indirilemedi: {e}"))?;
        let ext = storage::ext_from_mime(&mime);
        let short = spec.model.rsplit('/').next().unwrap_or(&spec.model);
        let name = format!("{}-{}.{}", short, i + 1, ext);
        let per_file = fin.credits.map(|c| c / fin.urls.len().max(1) as f64);
        let kunye = Kunye {
            job_id: spec.id.clone(),
            provider: spec.provider.clone(),
            model: spec.model.clone(),
            model_label: spec.model_label.clone(),
            prompt: spec.prompt.clone(),
            params: spec.params.clone(),
            seed: spec.seed.clone(),
            aspect: spec.aspect.clone(),
            estimate: spec.estimate,
            credits: per_file,
            task_id: Some(task_id.to_string()),
            source_cards: spec.source_cards.clone(),
            seconds: fin.seconds,
            created_at: chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
        };
        let asset = db(app, |c, d| {
            let a = storage::store_bytes_in(c, d, &spec.project_id, &spec.model_label, &name, Some(&mime), &bytes, "kie")?;
            storage::save_kunye(c, &a.id, &kunye)?;
            Ok(a)
        })?;
        out.push(ResultAsset { asset, kunye });
    }
    Ok(out)
}

fn default_mime(kind: &str) -> &'static str {
    match kind {
        "video" => "video/mp4",
        "audio" => "audio/mpeg",
        _ => "image/png",
    }
}

/// Bir işi baştan sona yürütür. `resume_task` varsa görev zaten açılmıştır: sadece sorgulanır.
pub async fn run(app: AppHandle, spec: JobSpec, resume_task: Option<String>) {
    let queue = app.state::<Queue>();
    let sem = queue.sem.clone();
    emit(&app, &spec, "queued", None, None, vec![]);
    let _permit = match sem.acquire_owned().await {
        Ok(p) => p,
        Err(_) => return,
    };
    if queue.cancelled.lock().unwrap().remove(&spec.id) {
        let _ = db(&app, |c, _| storage::update_job(c, &spec.id, "cancelled", None, None, None));
        emit(&app, &spec, "cancelled", None, None, vec![]);
        return;
    }

    let result: Result<Vec<ResultAsset>, String> = async {
        let task_id = match resume_task {
            Some(t) => t,
            None => {
                let mut input = spec.input.clone();
                if input.to_string().contains("\"$asset\"") {
                    emit(&app, &spec, "uploading", None, None, vec![]);
                    resolve_assets(&app, &mut input).await?;
                }
                emit(&app, &spec, "submitted", None, None, vec![]);
                let t = create_task(&spec.model, &input).await?;
                db(&app, |c, _| storage::update_job(c, &spec.id, "submitted", Some(&t), None, None))?;
                t
            }
        };
        let mut fin = poll(&app, &spec, &task_id).await?;
        if fin.urls.is_empty() {
            return Err("Model sonuç döndürmedi.".into());
        }
        // Şeffaf arka plan desteklenmiyorsa: sonucu arka plan silme modelinden geçir.
        if spec.remove_bg && spec.kind == "image" {
            emit(&app, &spec, "generating", None, Some("Arka plan kaldırılıyor".into()), vec![]);
            let mut urls = Vec::new();
            let mut credits = fin.credits.unwrap_or(0.0);
            for u in &fin.urls {
                let t2 = create_task("recraft/remove-background", &json!({ "image": u })).await?;
                let f2 = poll(&app, &spec, &t2).await?;
                credits += f2.credits.unwrap_or(0.0);
                urls.extend(f2.urls);
            }
            fin = Finished { urls, credits: Some(credits), seconds: fin.seconds };
        }
        emit(&app, &spec, "downloading", None, None, vec![]);
        download_all(&app, &spec, &task_id, &fin).await
    }
    .await;

    match result {
        Ok(assets) => {
            let json = serde_json::to_string(&assets).unwrap_or_default();
            let _ = db(&app, |c, _| storage::update_job(c, &spec.id, "done", None, Some(&json), None));
            emit(&app, &spec, "done", None, None, assets);
        }
        Err(e) => {
            let _ = db(&app, |c, _| storage::update_job(c, &spec.id, "error", None, None, Some(&e)));
            emit(&app, &spec, "error", None, Some(e), vec![]);
        }
    }
}

/// Eşzamanlı iş sınırını değiştirir.
pub fn set_limit(queue: &Queue, n: usize) {
    let n = n.clamp(1, 10);
    let mut cur = queue.limit.lock().unwrap();
    if n > *cur {
        queue.sem.add_permits(n - *cur);
    } else if n < *cur {
        let _ = queue.sem.try_acquire_many((*cur - n) as u32).map(|p| p.forget());
    }
    *cur = n;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_are_turkish() {
        assert!(kie_error(402, "").contains("kredi"));
        assert!(kie_error(422, "prompt is required").contains("prompt is required"));
    }

    #[test]
    fn spec_roundtrip() {
        let s = JobSpec {
            id: "j".into(),
            project_id: "p".into(),
            card_id: "c".into(),
            provider: "kie".into(),
            model: "nano-banana-3".into(),
            model_label: "Nano Banana 3".into(),
            kind: "image".into(),
            input: json!({"prompt": "x", "image_input": [{"$asset": "Kütüphane/a.png"}]}),
            prompt: "x".into(),
            params: json!({}),
            aspect: None,
            seed: None,
            estimate: Some(4.0),
            source_cards: vec![],
            remove_bg: false,
        };
        let back: JobSpec = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
        assert_eq!(back.model, "nano-banana-3");
        assert!(back.input.to_string().contains("$asset"));
    }
}
