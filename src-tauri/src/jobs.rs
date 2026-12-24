//! Üretim işleri: seçilen sağlayıcıya gönder, durumu izle, sonucu indir, kütüphaneye yaz, künyeyi kaydet.
//!
//! Akış: sırada → (girdi dosyaları yükleniyor) → gönderildi → üretiliyor → hazırlanıyor (indirme) → hazır.
//! Her adım arayüze "job" olayıyla bildirilir. İş satırı canvas.db'de durur; uygulama kapanırsa
//! açılışta görev numarasıyla sorgulamaya devam edilir.

use crate::providers::{self, Manifest, TaskState};
use crate::storage::{self, Asset, Kunye};
use crate::Store;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Semaphore;

const MAX_WAIT: Duration = Duration::from_secs(45 * 60);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct JobSpec {
    pub id: String,
    pub project_id: String,
    pub card_id: String,
    pub provider: String,
    /// Sağlayıcının model adı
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
    /// Aynı yerel dosya bir oturumda her sağlayıcıya bir kez yüklenir.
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

fn manifest(app: &AppHandle, provider: &str) -> Result<Manifest, String> {
    providers::find(&app.path().app_config_dir().map_err(storage::err)?, provider)
}

/// Yerel dosyayı sağlayıcının geçici dosya alanına yükler, herkese açık adresini döner.
async fn upload(app: &AppHandle, m: &Manifest, rel: &str) -> Result<String, String> {
    let queue = app.state::<Queue>();
    let cache = format!("{}|{}", m.provider, rel);
    if let Some(u) = queue.uploads.lock().unwrap().get(&cache) {
        return Ok(u.clone());
    }
    let dir = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let path = dir.join(rel);
    let bytes = tokio_read(path.clone()).await?;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("dosya").to_string();
    let mime = storage::mime_from_name(&name);
    // Dosya adı sağlayıcıya gitmez (proje adı, kişisel bilgi içerebilir): sadece rastgele ad ve uzantı.
    let remote = format!("{}.{}", uuid::Uuid::new_v4(), storage::ext_from_mime(&mime));
    let url = m.upload(bytes, &remote, &mime).await?;
    queue.uploads.lock().unwrap().insert(cache, url.clone());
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
    m: &'a Manifest,
    v: &'a mut Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
        match v {
            Value::Object(map) => {
                if let Some(Value::String(rel)) = map.get("$asset") {
                    let url = upload(app, m, &rel.clone()).await?;
                    *v = Value::String(url);
                    return Ok(());
                }
                for (_, child) in map.iter_mut() {
                    resolve_assets(app, m, child).await?;
                }
            }
            Value::Array(items) => {
                for child in items.iter_mut() {
                    resolve_assets(app, m, child).await?;
                }
            }
            _ => {}
        }
        Ok(())
    })
}

struct Finished {
    urls: Vec<String>,
    credits: Option<f64>,
    seconds: Option<f64>,
}

/// Görev bitene kadar sorgular (önce 3 sn, giderek 8 sn'ye çıkar).
async fn poll(app: &AppHandle, m: &Manifest, spec: &JobSpec, task_id: &str) -> Result<Finished, String> {
    let started = Instant::now();
    let mut delay = 3u64;
    let mut last_step = String::new();
    loop {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        delay = (delay + 1).min(8);
        if started.elapsed() > MAX_WAIT {
            return Err(format!("Üretim çok uzun sürdü; görev {} panelinde kontrol edilebilir.", m.label));
        }
        match m.status(&spec.kind, task_id).await {
            // Geçici ağ hatası: bir sonraki turda tekrar dene.
            Err(providers::ReqError::Temporary(_)) => continue,
            Err(providers::ReqError::Final(e) | providers::ReqError::BadKey(e)) | Ok(TaskState::Failed(e)) => return Err(e),
            Ok(TaskState::Done { urls, credits, seconds }) => return Ok(Finished { urls, credits, seconds }),
            Ok(TaskState::Running { generating, progress }) => {
                let step = if generating { "generating" } else { "waiting" };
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

/// Bir sonucu kütüphaneye yazar ve künyesini kaydeder.
#[allow(clippy::too_many_arguments)]
fn store_result(app: &AppHandle, spec: &JobSpec, task_id: &str, i: usize, mime: &str, bytes: &[u8], credits: Option<f64>, seconds: Option<f64>) -> Result<ResultAsset, String> {
    let name = format!("{}-{}.{}", storage::sanitize(&spec.model_label), i + 1, storage::ext_from_mime(mime));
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
        credits,
        task_id: Some(task_id.to_string()),
        source_cards: spec.source_cards.clone(),
        seconds,
        created_at: chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string(),
    };
    let asset = db(app, |c, d| {
        let a = storage::store_bytes_in(c, d, &spec.project_id, &spec.model_label, &name, Some(mime), bytes, &spec.provider)?;
        storage::save_kunye(c, &a.id, &kunye)?;
        Ok(a)
    })?;
    Ok(ResultAsset { asset, kunye })
}

/// Sonuç adreslerini indirir, kütüphaneye yazar.
async fn download_all(app: &AppHandle, spec: &JobSpec, task_id: &str, fin: &Finished) -> Result<Vec<ResultAsset>, String> {
    let mut out = Vec::new();
    for (i, url) in fin.urls.iter().enumerate() {
        let resp = providers::client().get(url).send().await.map_err(|e| format!("Sonuç indirilemedi: {e}"))?;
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
        let per_file = fin.credits.map(|c| c / fin.urls.len().max(1) as f64);
        out.push(store_result(app, spec, task_id, i, &mime, &bytes, per_file, fin.seconds)?);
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
        if spec.provider == "elevenlabs" {
            emit(&app, &spec, "submitted", None, None, vec![]);
            let out = crate::eleven::run(
                &app,
                &spec,
                resume_task,
                |t| {
                    let _ = db(&app, |c, _| storage::update_job(c, &spec.id, "submitted", Some(t), None, None));
                },
                |step| emit(&app, &spec, step, None, None, vec![]),
            )
            .await?;
            // Kotadan düşer: dolar maliyeti yok.
            return Ok(vec![store_result(&app, &spec, out.task_id.as_deref().unwrap_or(""), 0, "audio/mpeg", &out.bytes, Some(0.0), Some(out.seconds))?]);
        }
        let m = manifest(&app, &spec.provider)?;
        let task_id = match resume_task {
            Some(t) => t,
            None => {
                let mut input = spec.input.clone();
                if input.to_string().contains("\"$asset\"") {
                    emit(&app, &spec, "uploading", None, None, vec![]);
                    resolve_assets(&app, &m, &mut input).await?;
                }
                emit(&app, &spec, "submitted", None, None, vec![]);
                let t = m.submit(&spec.kind, &spec.model, &input).await?;
                db(&app, |c, _| storage::update_job(c, &spec.id, "submitted", Some(&t), None, None))?;
                t
            }
        };
        let mut fin = poll(&app, &m, &spec, &task_id).await?;
        if fin.urls.is_empty() {
            return Err("Model sonuç döndürmedi.".into());
        }
        // Şeffaf arka plan desteklenmiyorsa: sonucu arka plan silme modelinden geçir.
        if spec.remove_bg && spec.kind == "image" {
            emit(&app, &spec, "generating", None, Some("Arka plan kaldırılıyor".into()), vec![]);
            let kie = manifest(&app, "kie")?;
            let mut urls = Vec::new();
            let mut credits = fin.credits.unwrap_or(0.0);
            for u in &fin.urls {
                let t2 = kie.submit("image", "recraft/remove-background", &json!({ "image": u })).await?;
                let f2 = poll(&app, &kie, &spec, &t2).await?;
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
