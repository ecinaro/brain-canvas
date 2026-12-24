mod agent;
mod backup;
mod clis;
mod eleven;
mod jobs;
mod mcp;
mod openbot;
mod providers;
mod share;
mod storage;

use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use storage::{Asset, JobRow, Project, Suggestion};
use tauri::{ipc::Request, AppHandle, Emitter, Manager, State};
use tauri_plugin_deep_link::DeepLinkExt;

/// braincanvas:// bağlantılarını arayüze iletir (uygulama açıkken ya da bağlantıyla açılınca).
fn forward_links(app: &AppHandle, urls: Vec<String>) {
    for u in urls.into_iter().filter(|u| u.starts_with("braincanvas://")) {
        let _ = app.emit("deep-link", u);
    }
}

/// Uygulamayı açan bağlantı (ilk açılışta olaylar arayüz hazır olmadan gelir; arayüz sonra sorar).
#[tauri::command]
fn pending_link() -> Option<String> {
    std::env::args().find(|a| a.starts_with("braincanvas://"))
}

/// Açık veri klasörü ve veritabanı bağlantısı.
#[derive(Default)]
pub struct Store {
    pub data_dir: Mutex<Option<PathBuf>>,
    pub conn: Mutex<Option<Connection>>,
}

/* ---------- Üretim işleri ---------- */

#[tauri::command]
fn submit_jobs(app: AppHandle, store: State<Store>, specs: Vec<jobs::JobSpec>) -> Result<(), String> {
    for spec in specs {
        let json = serde_json::to_string(&spec).map_err(storage::err)?;
        with_db(&store, |c, _| storage::insert_job(c, &spec.id, &spec.project_id, &spec.card_id, &json))?;
        tauri::async_runtime::spawn(jobs::run(app.clone(), spec, None));
    }
    Ok(())
}

/// Sırada bekleyen işi iptal eder (gönderilmiş iş sağlayıcıda sürer, iptal edilemez).
#[tauri::command]
fn cancel_job(queue: State<jobs::Queue>, id: String) {
    queue.cancelled.lock().unwrap().insert(id);
}

#[tauri::command]
fn set_concurrency(queue: State<jobs::Queue>, n: usize) {
    jobs::set_limit(&queue, n);
}

#[derive(Serialize)]
struct ProviderState {
    connected: bool,
    balance_usd: Option<f64>,
    error: Option<String>,
    /// Bakiye yerine gösterilecek kota (ör. "53.854 karakter")
    note: Option<String>,
}

/// Her sağlayıcının anahtarı var mı ve bakiyesi ne kadar (hepsi aynı anda sorulur).
#[tauri::command]
async fn provider_states(app: AppHandle) -> Result<HashMap<String, ProviderState>, String> {
    let tasks: Vec<_> = providers::all(&cfg_dir(&app)?)
        .into_iter()
        .map(|m| {
            tauri::async_runtime::spawn(async move {
                if m.provider == "elevenlabs" {
                    let st = match eleven::state().await {
                        None => ProviderState { connected: false, balance_usd: None, error: None, note: None },
                        Some(Err(e)) => ProviderState { connected: !e.contains("geçersiz"), balance_usd: None, error: Some(e), note: None },
                        Some(Ok(left)) => ProviderState { connected: true, balance_usd: None, error: None, note: left.map(|n| format!("{n} karakter")) },
                    };
                    return (m.provider, st);
                }
                if m.key().is_err() {
                    return (m.provider, ProviderState { connected: false, balance_usd: None, error: None, note: None });
                }
                // Geçersiz anahtar "bağlı değil" sayılır: en ucuz seçimi oraya iş yollamasın.
                let st = match m.balance_usd().await {
                    Ok(balance_usd) => ProviderState { connected: true, balance_usd, error: None, note: None },
                    Err(providers::ReqError::BadKey(e)) => ProviderState { connected: false, balance_usd: None, error: Some(e), note: None },
                    Err(e) => ProviderState { connected: true, balance_usd: None, error: Some(e.msg()), note: None },
                };
                (m.provider, st)
            })
        })
        .collect();
    let mut out = HashMap::new();
    for t in tasks {
        let (id, st) = t.await.map_err(storage::err)?;
        out.insert(id, st);
    }
    Ok(out)
}

/// Kullanıcının eklediği bağlayıcı dosyaları (ayar klasörü/connectors).
#[tauri::command]
fn custom_connectors(app: AppHandle) -> Result<serde_json::Value, String> {
    let dir = cfg_dir(&app)?;
    let c = providers::custom(&dir);
    Ok(serde_json::json!({ "dir": providers::connectors_dir(&dir), "manifests": c.manifests, "errors": c.errors }))
}

#[tauri::command]
async fn live_prices(app: AppHandle, force: bool) -> Result<providers::LivePrices, String> {
    Ok(providers::live_prices(&cfg_dir(&app)?, force).await)
}

#[tauri::command]
fn daily_project(store: State<Store>) -> Result<Project, String> {
    with_db(&store, |c, d| storage::daily_project(c, d))
}

/// Sağlayıcının ödeme sayfasını kullanıcının varsayılan tarayıcısında açar. Adres sadece bağlayıcı tanımından gelir.
#[tauri::command]
fn open_topup(app: AppHandle, provider: String) -> Result<(), String> {
    let url = providers::find(&cfg_dir(&app)?, &provider)?.topup.ok_or("Bu sağlayıcının ödeme sayfası tanımlı değil")?;
    if !url.starts_with("https://") || !url.chars().all(|c| c.is_ascii_alphanumeric() || "-._~:/?#=&%+".contains(c)) {
        return Err("Geçersiz adres".into());
    }
    let (exe, args): (&str, Vec<&str>) = if cfg!(windows) {
        ("rundll32", vec!["url.dll,FileProtocolHandler", &url])
    } else if cfg!(target_os = "macos") {
        ("open", vec![&url])
    } else {
        ("xdg-open", vec![&url])
    };
    std::process::Command::new(exe).args(args).spawn().map(|_| ()).map_err(storage::err)
}

/// Yönlendirme kartı çıkınca pencereyi öne getirir.
#[tauri::command]
fn bring_front(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Onay bekleyen iş var: görev çubuğunda dikkat çeker, odağı almaz.
#[tauri::command]
fn flash_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Critical));
    }
}

/// Arayüz araç çağrılarını dinliyor (proje açık).
#[tauri::command]
fn tools_ready(bridge: State<mcp::Bridge>) {
    bridge.ready.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn unapplied_jobs(store: State<Store>, project_id: String) -> Result<Vec<JobRow>, String> {
    with_db(&store, |c, _| storage::unapplied_jobs(c, &project_id))
}

/// Bugün ve bu ay hangi sağlayıcıya ne kadar gitti.
#[tauri::command]
fn spending(store: State<Store>) -> Result<Vec<storage::Spend>, String> {
    with_db(&store, |c, _| storage::spending_now(c))
}

#[tauri::command]
fn mark_jobs_applied(store: State<Store>, ids: Vec<String>) -> Result<(), String> {
    with_db(&store, |c, _| storage::mark_applied(c, &ids))
}

/// Uygulama kapanırken yarım kalan işleri bir kez devam ettirir.
#[tauri::command]
fn resume_jobs(app: AppHandle, store: State<Store>) -> Result<usize, String> {
    static DONE: AtomicBool = AtomicBool::new(false);
    if DONE.swap(true, Ordering::SeqCst) {
        return Ok(0);
    }
    let rows = with_db(&store, |c, _| storage::pending_jobs(c))?;
    let n = rows.len();
    for row in rows {
        let Ok(spec) = serde_json::from_str::<jobs::JobSpec>(&row.spec) else { continue };
        let task = if row.state == "queued" { None } else { row.task_id.clone() };
        if row.state != "queued" && task.is_none() {
            continue;
        }
        tauri::async_runtime::spawn(jobs::run(app.clone(), spec, task));
    }
    Ok(n)
}

/// Dosyayı dışa aktarır. Uzantı farklıysa FFmpeg ile dönüştürür (PNG→JPG/WebP, MP4→WebM/GIF, WAV↔MP3...).
#[tauri::command]
async fn export_asset(store: State<'_, Store>, rel_path: String, dest: String) -> Result<(), String> {
    let dir = store.data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let src = dir.join(&rel_path);
    let dst = PathBuf::from(&dest);
    let ext = |p: &PathBuf| p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let (se, de) = (ext(&src), ext(&dst));
    let same = se == de || (["jpg", "jpeg"].contains(&se.as_str()) && ["jpg", "jpeg"].contains(&de.as_str()));
    tauri::async_runtime::spawn_blocking(move || {
        if same {
            return std::fs::copy(&src, &dst).map(|_| ()).map_err(storage::err);
        }
        let mut cmd = std::process::Command::new("ffmpeg");
        cmd.arg("-y").arg("-loglevel").arg("error").arg("-i").arg(&src);
        match de.as_str() {
            "gif" => {
                cmd.arg("-vf").arg("fps=15,scale=640:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse");
            }
            "jpg" | "jpeg" => {
                // Şeffaf alan siyaha değil beyaza düşsün.
                cmd.arg("-filter_complex").arg("color=white,format=rgb24[bg];[bg][0]scale2ref[bg][i];[bg][i]overlay=format=auto:shortest=1");
                cmd.arg("-frames:v").arg("1").arg("-q:v").arg("2");
            }
            "png" | "webp" => {
                cmd.arg("-frames:v").arg("1");
            }
            _ => {}
        }
        cmd.arg(&dst);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let out = cmd.output().map_err(|_| "FFmpeg bulunamadı; dönüştürme için FFmpeg kurulu olmalı.".to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!("Dönüştürülemedi: {}", String::from_utf8_lossy(&out.stderr).trim()))
        }
    })
    .await
    .map_err(storage::err)?
}

/* ---------- Ajan: MCP ve CLI köprüsü ---------- */

#[tauri::command]
fn mcp_reply(bridge: State<mcp::Bridge>, id: String, ok: bool, result: serde_json::Value) {
    mcp::reply(&bridge, &id, ok, result);
}

/// Dış botları bağlamak için adres, anahtar ve hazır kayıt komutları.
#[tauri::command]
fn mcp_info(bridge: State<mcp::Bridge>) -> Result<serde_json::Value, String> {
    let cfg = bridge.info.lock().unwrap().clone().ok_or("Tuval sunucusu çalışmıyor")?;
    Ok(agent::register_commands(&cfg))
}

#[tauri::command]
async fn agent_send(
    app: AppHandle,
    chat_id: String,
    provider: String,
    prompt: String,
    model: Option<String>,
    resume: Option<String>,
) -> Result<(), String> {
    let data_dir = app.state::<Store>().data_dir.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || agent::send(&app, &chat_id, &provider, &prompt, model.as_deref(), resume, data_dir))
        .await
        .map_err(storage::err)?
}

#[tauri::command]
async fn register_bot(bridge: State<'_, mcp::Bridge>, provider: String) -> Result<String, String> {
    let cfg = bridge.info.lock().unwrap().clone().ok_or("Tuval sunucusu çalışmıyor")?;
    tauri::async_runtime::spawn_blocking(move || agent::register(&cfg, &provider))
        .await
        .map_err(storage::err)?
}

/// OpenBot'ta konuşulabilen botlar.
#[tauri::command]
async fn openbot_status() -> Result<openbot::Status, String> {
    tauri::async_runtime::spawn_blocking(openbot::status).await.map_err(storage::err)
}

/// Seçilen OpenBot botuna tuvali kullanmayı öğretir (kalıcı talimatına bölüm ekler).
#[tauri::command]
async fn openbot_connect(app: AppHandle, id: String) -> Result<String, String> {
    let data = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let cfg = cfg_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || openbot::connect(&id, &data, &cfg)).await.map_err(storage::err)?
}

#[tauri::command]
fn agent_stop(app: AppHandle, chat_id: String) {
    agent::stop(&app, &chat_id);
}

#[tauri::command]
fn list_skills() -> Vec<agent::Skill> {
    agent::list_skills()
}

/* ---------- Kütüphane: sohbet, prompt, şablon, assets ---------- */

#[tauri::command]
fn list_chats(store: State<Store>, project_id: String) -> Result<Vec<storage::Chat>, String> {
    with_db(&store, |c, _| storage::list_chats(c, &project_id))
}

#[tauri::command]
fn save_chat(store: State<Store>, chat: storage::Chat) -> Result<(), String> {
    with_db(&store, |c, _| storage::save_chat(c, &chat))
}

#[tauri::command]
fn delete_item(store: State<Store>, table: String, id: String) -> Result<(), String> {
    with_db(&store, |c, _| storage::delete_row(c, &table, &id))
}

#[tauri::command]
fn list_prompts(store: State<Store>) -> Result<Vec<storage::SavedPrompt>, String> {
    with_db(&store, |c, _| storage::list_prompts(c))
}

#[tauri::command]
fn save_prompt(store: State<Store>, id: Option<String>, name: String, text: String, tags: String) -> Result<storage::SavedPrompt, String> {
    with_db(&store, |c, _| storage::save_prompt(c, id.as_deref(), &name, &text, &tags))
}

#[tauri::command]
fn use_prompt(store: State<Store>, id: String) -> Result<(), String> {
    with_db(&store, |c, _| storage::use_prompt(c, &id))
}

#[tauri::command]
fn list_templates(store: State<Store>) -> Result<Vec<storage::Template>, String> {
    with_db(&store, |c, _| storage::list_templates(c))
}

#[tauri::command]
fn save_template(store: State<Store>, name: String, doc: String) -> Result<storage::Template, String> {
    with_db(&store, |c, _| storage::save_template(c, &name, &doc))
}

#[tauri::command]
fn list_assets(store: State<Store>, limit: Option<i64>) -> Result<Vec<storage::AssetRow>, String> {
    with_db(&store, |c, _| storage::list_assets(c, limit.unwrap_or(2000)))
}

#[tauri::command]
fn set_asset_tags(store: State<Store>, asset_id: String, tags: Vec<String>) -> Result<(), String> {
    with_db(&store, |c, _| storage::set_asset_tags(c, &asset_id, &tags))
}

#[tauri::command]
fn asset_usage(store: State<Store>, rel_path: String) -> Result<Vec<String>, String> {
    with_db(&store, |c, _| storage::asset_usage(c, &rel_path))
}

/* ---------- Aşama 3: yedek ---------- */

#[derive(Serialize)]
struct BackupStatus {
    backup_dir: Option<String>,
    last_backup: Option<String>,
    due: bool,
    backups: Vec<backup::BackupInfo>,
}

fn cfg_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map_err(storage::err)
}

#[tauri::command]
fn backup_status(app: AppHandle) -> Result<BackupStatus, String> {
    let cfg = storage::read_config(&cfg_dir(&app)?);
    let backups = cfg.backup_dir.as_ref().map(|d| backup::list(Path::new(d))).unwrap_or_default();
    Ok(BackupStatus { due: backup::due(cfg.last_backup.as_deref()), backup_dir: cfg.backup_dir, last_backup: cfg.last_backup, backups })
}

#[tauri::command]
fn set_backup_dir(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let dir = cfg_dir(&app)?;
    let mut cfg = storage::read_config(&dir);
    cfg.backup_dir = path;
    storage::write_config(&dir, &cfg)
}

fn do_backup(app: &AppHandle, full: bool) -> Result<backup::BackupInfo, String> {
    let dir = cfg_dir(app)?;
    let mut cfg = storage::read_config(&dir);
    let target = cfg.backup_dir.clone().ok_or("Önce yedek klasörü seç")?;
    let store = app.state::<Store>();
    let info = with_db(&store, |c, d| backup::run(c, d, Path::new(&target), cfg.last_backup.as_deref(), full))?;
    cfg.last_backup = Some(chrono::Local::now().format("%Y-%m-%dT%H:%M:%S").to_string());
    storage::write_config(&dir, &cfg)?;
    Ok(info)
}

#[tauri::command]
async fn backup_now(app: AppHandle, full: bool) -> Result<backup::BackupInfo, String> {
    tauri::async_runtime::spawn_blocking(move || do_backup(&app, full)).await.map_err(storage::err)?
}

/// Yedeği geri yükler. Bağlantı kapatılır, dosyalar yerine konur, veritabanı yeniden açılır.
#[tauri::command]
fn restore_backup(store: State<Store>, path: String) -> Result<usize, String> {
    let dir = store.data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let mut guard = store.conn.lock().unwrap();
    *guard = None;
    let res = backup::restore(&dir, Path::new(&path));
    *guard = Some(storage::open_db(&dir)?);
    res
}

/// Her saat bakar: yedek klasörü seçiliyse ve bir hafta geçtiyse yedek alır.
fn schedule_backups(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(90));
        if let Ok(dir) = cfg_dir(&app) {
            let cfg = storage::read_config(&dir);
            let ready = app.state::<Store>().conn.lock().unwrap().is_some();
            if ready && cfg.backup_dir.as_deref().map(|d| Path::new(d).is_dir()).unwrap_or(false) && backup::due(cfg.last_backup.as_deref()) {
                match do_backup(&app, false) {
                    Ok(info) => {
                        let _ = app.emit("backup", serde_json::json!({"ok": true, "files": info.files, "name": info.name}));
                    }
                    Err(e) => {
                        let _ = app.emit("backup", serde_json::json!({"ok": false, "error": e}));
                    }
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(3600));
    });
}

/* ---------- Aşama 3: paylaşım ---------- */

#[tauri::command]
fn export_package(store: State<Store>, project_id: String, name: String, dest: String) -> Result<usize, String> {
    with_db(&store, |c, d| share::export(c, d, &project_id, &name, Path::new(&dest)))
}

#[tauri::command]
fn import_package(store: State<Store>, path: String) -> Result<Project, String> {
    with_db(&store, |c, d| share::import(c, d, Path::new(&path)))
}

/* ---------- Aşama 3: ilk açılış kurulumu ---------- */

/// Kaydedilebilen anahtarlar: tüm sağlayıcılar + ElevenLabs.
fn key_names(app: &AppHandle) -> Result<Vec<String>, String> {
    let mut v: Vec<String> = providers::all(&cfg_dir(app)?).into_iter().map(|m| m.protocol.key_env).collect();
    v.sort();
    v.dedup();
    Ok(v)
}

/// Hangi anahtarlar kayıtlı (değerleri asla dönmez).
#[tauri::command]
fn key_status(app: AppHandle) -> Result<HashMap<String, bool>, String> {
    Ok(key_names(&app)?.into_iter().map(|k| { let v = providers::read_key(&k).is_some(); (k, v) }).collect())
}

/// Anahtarı Windows kullanıcı ortamına yazar (veri klasörüne, pakete ve depoya asla yazılmaz).
#[tauri::command]
fn set_key(app: AppHandle, name: String, value: String) -> Result<(), String> {
    if !key_names(&app)?.contains(&name) {
        return Err("Bilinmeyen anahtar".into());
    }
    let v = value.trim();
    if v.is_empty() {
        return Err("Anahtar boş".into());
    }
    #[cfg(windows)]
    {
        let (env, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .create_subkey("Environment")
            .map_err(storage::err)?;
        env.set_value(&name, &v.to_string()).map_err(storage::err)?;
    }
    // Bu çalışma için de geçerli olsun (yeni açılan programlar kayıttan okur).
    unsafe { std::env::set_var(&name, v) };
    Ok(())
}

/// Bütün markaların CLI'ları: kurulu mu, hesap bağlı mı.
#[tauri::command]
async fn cli_states(app: AppHandle) -> Result<Vec<clis::CliState>, String> {
    let custom = storage::read_config(&cfg_dir(&app)?).custom_clis;
    tauri::async_runtime::spawn_blocking(move || clis::states(custom)).await.map_err(storage::err)
}

fn find_cli(app: &AppHandle, id: &str) -> Result<clis::Cli, String> {
    let custom = storage::read_config(&cfg_dir(app)?).custom_clis;
    clis::catalog().into_iter().chain(custom).find(|c| c.id == id).ok_or_else(|| "Bilinmeyen CLI".into())
}

/// Eksik CLI'ı kurar (sadece hazır listedeki resmi paketler).
#[tauri::command]
async fn install_cli(app: AppHandle, id: String) -> Result<String, String> {
    let c = find_cli(&app, &id)?;
    tauri::async_runtime::spawn_blocking(move || clis::install(&c)).await.map_err(storage::err)?
}

/// Hesap bağlama: CLI'ın kendi giriş komutunu yeni bir pencerede açar.
#[tauri::command]
fn cli_login(app: AppHandle, id: String) -> Result<(), String> {
    clis::open_login(&find_cli(&app, &id)?)
}

#[tauri::command]
fn add_cli(app: AppHandle, label: String, exe: String, login: String) -> Result<(), String> {
    let c = clis::custom(&label, &exe, &login)?;
    if clis::catalog().iter().any(|x| x.exe == c.exe) {
        return Err("Bu araç zaten listede.".into());
    }
    let dir = cfg_dir(&app)?;
    let mut cfg = storage::read_config(&dir);
    cfg.custom_clis.retain(|x| x.id != c.id);
    cfg.custom_clis.push(c);
    storage::write_config(&dir, &cfg)
}

#[tauri::command]
fn remove_cli(app: AppHandle, id: String) -> Result<(), String> {
    let dir = cfg_dir(&app)?;
    let mut cfg = storage::read_config(&dir);
    cfg.custom_clis.retain(|x| x.id != id);
    storage::write_config(&dir, &cfg)
}

/// Abonelikteki yapay zekâ modelleri, en ucuzu başta.
#[tauri::command]
async fn agent_models(provider: String) -> Vec<clis::Model> {
    tauri::async_runtime::spawn_blocking(move || clis::models(&provider)).await.unwrap_or_default()
}

/// LLM kartı: tek seferlik soru.
#[tauri::command]
async fn llm_ask(app: AppHandle, card: String, provider: String, model: Option<String>, prompt: String, images: Vec<String>) -> Result<String, String> {
    let dir = app.state::<Store>().data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let images: Vec<PathBuf> = images.iter().map(|r| dir.join(r)).collect();
    tauri::async_runtime::spawn_blocking(move || clis::ask(&app.state::<agent::Agents>(), &card, &provider, model.as_deref(), &prompt, &images))
        .await
        .map_err(storage::err)?
}

#[tauri::command]
async fn eleven_voices() -> Result<Vec<eleven::Voice>, String> {
    eleven::voices().await
}

#[derive(Serialize)]
struct Setup {
    data_dir: Option<String>,
    suggestions: Vec<Suggestion>,
    lock_warning: Option<String>,
    /// Kurulum ekranı daha önce gösterildi ya da zaten anahtar var: bir daha kendiliğinden çıkmaz
    setup_done: bool,
}

fn setup_done(app: &AppHandle) -> bool {
    let Ok(dir) = cfg_dir(app) else { return true };
    storage::read_config(&dir).setup_done || providers::all(&dir).iter().any(|m| m.key().is_ok())
}

#[tauri::command]
fn mark_setup_done(app: AppHandle) -> Result<(), String> {
    let dir = cfg_dir(&app)?;
    let mut cfg = storage::read_config(&dir);
    cfg.setup_done = true;
    storage::write_config(&dir, &cfg)
}

fn with_db<T>(store: &State<Store>, f: impl FnOnce(&Connection, &PathBuf) -> Result<T, String>) -> Result<T, String> {
    let dir = store.data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let guard = store.conn.lock().unwrap();
    let conn = guard.as_ref().ok_or("Veritabanı açık değil")?;
    f(conn, &dir)
}

/// Veri klasörünü açar: klasörleri kurar, veritabanını açar, dosyalara erişim izni verir.
fn open_data_dir(app: &AppHandle, store: &Store, dir: PathBuf) -> Result<Option<String>, String> {
    std::fs::create_dir_all(&dir).map_err(storage::err)?;
    let conn = storage::open_db(&dir)?;
    let warning = storage::take_lock(&dir);
    app.asset_protocol_scope().allow_directory(&dir, true).map_err(storage::err)?;
    *store.conn.lock().unwrap() = Some(conn);
    *store.data_dir.lock().unwrap() = Some(dir);
    Ok(warning)
}

#[tauri::command]
fn get_setup(app: AppHandle, store: State<Store>) -> Result<Setup, String> {
    let docs = app.path().document_dir().ok();
    let suggestions = storage::suggestions(docs);
    let mut lock_warning = None;
    if store.data_dir.lock().unwrap().is_none() {
        let cfg = storage::read_config(&app.path().app_config_dir().map_err(storage::err)?);
        if let Some(d) = cfg.data_dir.map(PathBuf::from).filter(|d| d.is_dir()) {
            lock_warning = open_data_dir(&app, &store, d)?;
        }
    }
    let data_dir = store.data_dir.lock().unwrap().as_ref().map(|d| d.display().to_string());
    let setup_done = setup_done(&app);
    Ok(Setup { data_dir, suggestions, lock_warning, setup_done })
}

#[tauri::command]
fn choose_data_dir(app: AppHandle, store: State<Store>, path: String) -> Result<Setup, String> {
    let dir = PathBuf::from(&path);
    if let Some(old) = store.data_dir.lock().unwrap().as_ref() {
        storage::release_lock(old);
    }
    let lock_warning = open_data_dir(&app, &store, dir)?;
    let cfg_dir = app.path().app_config_dir().map_err(storage::err)?;
    let mut cfg = storage::read_config(&cfg_dir);
    cfg.data_dir = Some(path.clone());
    storage::write_config(&cfg_dir, &cfg)?;
    let setup_done = setup_done(&app);
    Ok(Setup { data_dir: Some(path), suggestions: vec![], lock_warning, setup_done })
}

#[tauri::command]
fn list_projects(store: State<Store>) -> Result<Vec<Project>, String> {
    with_db(&store, |c, _| storage::list_projects(c))
}

#[tauri::command]
fn create_project(store: State<Store>, name: String) -> Result<Project, String> {
    with_db(&store, |c, d| storage::create_project(c, d, &name))
}

#[tauri::command]
fn rename_project(store: State<Store>, id: String, name: String) -> Result<(), String> {
    with_db(&store, |c, _| storage::rename_project(c, &id, &name))
}

#[tauri::command]
fn load_canvas(store: State<Store>, project_id: String) -> Result<Option<String>, String> {
    with_db(&store, |c, _| storage::load_canvas(c, &project_id))
}

#[tauri::command]
fn save_canvas(store: State<Store>, project_id: String, doc: String) -> Result<(), String> {
    with_db(&store, |c, _| storage::save_canvas(c, &project_id, &doc))
}

/// Ham bayt gövdesiyle dosya alır (büyük videolar JSON'a çevrilmeden gelir).
/// Başlıklar: x-project, x-name (URL kodlu), x-mime, x-source.
#[tauri::command]
fn import_bytes(store: State<Store>, request: Request<'_>) -> Result<Asset, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Ham dosya verisi bekleniyordu".into());
    };
    let h = request.headers();
    let get = |k: &str| h.get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let project = get("x-project");
    let name = urlencoding_decode(&get("x-name"));
    let mime = get("x-mime");
    let source = get("x-source");
    with_db(&store, |c, d| {
        storage::store_bytes(c, d, &project, &name, Some(&mime), bytes, if source.is_empty() { "drop" } else { &source })
    })
}

/// Diskteki bir dosyayı (masaüstü dosya penceresinden seçilen) kütüphaneye kopyalar.
#[tauri::command]
fn import_path(store: State<Store>, project_id: String, path: String) -> Result<Asset, String> {
    let p = PathBuf::from(&path);
    let bytes = std::fs::read(&p).map_err(storage::err)?;
    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("dosya").to_string();
    with_db(&store, |c, d| storage::store_bytes(c, d, &project_id, &name, None, &bytes, "upload"))
}

/// Tarayıcıdan sürüklenen ya da yapıştırılan bir bağlantıdaki dosyayı indirir.
#[tauri::command]
async fn import_url(store: State<'_, Store>, project_id: String, url: String) -> Result<Asset, String> {
    let resp = reqwest::get(&url).await.map_err(storage::err)?;
    if !resp.status().is_success() {
        return Err(format!("İndirilemedi: {}", resp.status()));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or("").trim().to_string())
        .unwrap_or_default();
    let bytes = resp.bytes().await.map_err(storage::err)?;
    let name = url
        .split(['?', '#'])
        .next()
        .and_then(|u| u.rsplit('/').next())
        .filter(|s| !s.is_empty())
        .map(urlencoding_decode)
        .unwrap_or_else(|| "baglanti".into());
    with_db(&store, |c, d| storage::store_bytes(c, d, &project_id, &name, Some(&mime), &bytes, "url"))
}

/// Videonun ilk ya da son karesini PNG olarak çıkarır (FFmpeg ile) ve kütüphaneye ekler.
#[tauri::command]
async fn extract_frame(store: State<'_, Store>, project_id: String, rel_path: String, which: String) -> Result<Asset, String> {
    let dir = store.data_dir.lock().unwrap().clone().ok_or("Veri klasörü seçilmedi")?;
    let input = dir.join(&rel_path);
    let tmp = std::env::temp_dir().join(format!("bc-frame-{}.png", uuid::Uuid::new_v4()));
    let mut cmd = std::process::Command::new("ffmpeg");
    cmd.arg("-y").arg("-loglevel").arg("error");
    if which == "last" {
        cmd.arg("-sseof").arg("-0.1");
    }
    cmd.arg("-i").arg(&input).arg("-frames:v").arg("1").arg("-update").arg("1").arg(&tmp);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // konsol penceresi açma
    }
    let out = tauri::async_runtime::spawn_blocking(move || cmd.output())
        .await
        .map_err(storage::err)?
        .map_err(|_| "FFmpeg bulunamadı. Kare çıkarmak için FFmpeg kurulu olmalı.".to_string())?;
    if !out.status.success() || !tmp.exists() {
        return Err(format!("Kare çıkarılamadı: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let bytes = std::fs::read(&tmp).map_err(storage::err)?;
    let _ = std::fs::remove_file(&tmp);
    let stem = std::path::Path::new(&rel_path).file_stem().and_then(|s| s.to_str()).unwrap_or("video").to_string();
    let label = if which == "last" { "son-kare" } else { "ilk-kare" };
    with_db(&store, |c, d| {
        storage::store_bytes(c, d, &project_id, &format!("{}-{}.png", stem, label), Some("image/png"), &bytes, "frame")
    })
}

fn urlencoding_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(Store::default())
        .manage(jobs::Queue::default())
        .manage(mcp::Bridge::default())
        .manage(agent::Agents::default())
        // Tek örnek: ikinci açılış (ör. braincanvas:// bağlantısı) açık pencereye iletilir.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            forward_links(app, argv);
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            mcp::start(app.handle().clone());
            schedule_backups(app.handle().clone());
            // Kurulu uygulamada şema kurulumla kaydolur; geliştirme sürümünde burada kaydedilir.
            #[cfg(any(windows, target_os = "linux"))]
            {
                let _ = app.deep_link().register_all();
            }
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |e| {
                forward_links(&handle, e.urls().iter().map(|u| u.to_string()).collect());
            });
            if cfg!(debug_assertions) {
                app.handle().plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_setup,
            choose_data_dir,
            mark_setup_done,
            list_projects,
            create_project,
            rename_project,
            load_canvas,
            save_canvas,
            import_bytes,
            import_path,
            import_url,
            extract_frame,
            submit_jobs,
            cancel_job,
            set_concurrency,
            provider_states,
            custom_connectors,
            live_prices,
            daily_project,
            tools_ready,
            open_topup,
            bring_front,
            flash_window,
            unapplied_jobs,
            spending,
            mark_jobs_applied,
            resume_jobs,
            export_asset,
            mcp_reply,
            mcp_info,
            agent_send,
            agent_stop,
            openbot_status,
            openbot_connect,
            register_bot,
            pending_link,
            backup_status,
            set_backup_dir,
            backup_now,
            restore_backup,
            export_package,
            import_package,
            key_status,
            set_key,
            install_cli,
            cli_states,
            cli_login,
            add_cli,
            remove_cli,
            agent_models,
            llm_ask,
            eleven_voices,
            list_skills,
            list_chats,
            save_chat,
            delete_item,
            list_prompts,
            save_prompt,
            use_prompt,
            list_templates,
            save_template,
            list_assets,
            set_asset_tags,
            asset_usage
        ])
        .build(tauri::generate_context!())
        .expect("BRAIN CANVAS başlatılamadı");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            let store = handle.state::<Store>();
            if let Some(dir) = store.data_dir.lock().unwrap().as_ref() {
                storage::release_lock(dir);
            }
        }
    });
}
