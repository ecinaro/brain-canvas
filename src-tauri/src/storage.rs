//! Veri klasörü, canvas.db ve kütüphaneye dosya alma.
//!
//! Veri klasörü düzeni:
//!   <veri>/canvas.db
//!   <veri>/Kütüphane/<Proje>/<YYYY-MM-DD>/Yüklenenler/<dosya>
//!   <veri>/Kütüphane/<YYYY-MM-DD>/Yüklenenler/<dosya>   (günlük projeler)
//! Veritabanında tüm dosya yolları veri klasörüne göre GÖRELİ tutulur;
//! klasör taşınır ya da paylaşılırsa uygulama onu aynen açar.

use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const LIBRARY: &str = "Kütüphane";
pub const UPLOADS: &str = "Yüklenenler";

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct AppConfig {
    pub data_dir: Option<String>,
    /// Haftalık yedeğin gideceği klasör (harici disk ya da bulut klasörü)
    pub backup_dir: Option<String>,
    /// Son yedeğin zamanı (YYYY-MM-DDTHH:MM:SS)
    pub last_backup: Option<String>,
    /// Kurulum ekranı bir kez gösterildi
    pub setup_done: bool,
    /// Kullanıcının eklediği CLI'lar
    pub custom_clis: Vec<crate::clis::Cli>,
}

#[derive(Serialize, Clone)]
pub struct Suggestion {
    pub label: String,
    pub path: String,
}

#[derive(Serialize, Clone)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub dir_name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct Asset {
    pub id: String,
    pub project_id: String,
    pub rel_path: String,
    pub abs_path: String,
    pub name: String,
    pub kind: String,
    pub mime: String,
}

/* ---------- Ayar dosyası (uygulamanın kendi ayar klasöründe) ---------- */

pub fn read_config(config_dir: &Path) -> AppConfig {
    fs::read_to_string(config_dir.join("config.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn write_config(config_dir: &Path, cfg: &AppConfig) -> Result<(), String> {
    fs::create_dir_all(config_dir).map_err(err)?;
    let json = serde_json::to_string_pretty(cfg).map_err(err)?;
    fs::write(config_dir.join("config.json"), json).map_err(err)
}

/* ---------- Veri klasörü önerileri ---------- */

/// Bulut klasörlerini (Google Drive, OneDrive, Dropbox) arar; bulunamazsa Belgeler.
pub fn suggestions(documents: Option<PathBuf>) -> Vec<Suggestion> {
    let mut out = Vec::new();
    let app = "BrainCanvas";

    // Google Drive masaüstü: ayrı bir sürücü harfi altında "My Drive" (dile göre farklı ad).
    let drive_names = ["My Drive", "Drive'ım", "Meine Ablage", "Mi unidad", "Mon Drive", "Il mio Drive"];
    for letter in b'D'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        for name in drive_names {
            let p = Path::new(&root).join(name);
            if p.is_dir() {
                out.push(Suggestion { label: format!("Google Drive ({})", name), path: p.join(app).display().to_string() });
            }
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let gd = Path::new(&home).join("Google Drive");
        if gd.is_dir() {
            out.push(Suggestion { label: "Google Drive".into(), path: gd.join(app).display().to_string() });
        }
        let db = Path::new(&home).join("Dropbox");
        if db.is_dir() {
            out.push(Suggestion { label: "Dropbox".into(), path: db.join(app).display().to_string() });
        }
    }
    if let Ok(od) = std::env::var("OneDrive") {
        if Path::new(&od).is_dir() {
            out.push(Suggestion { label: "OneDrive".into(), path: Path::new(&od).join(app).display().to_string() });
        }
    }
    if let Some(doc) = documents {
        out.push(Suggestion { label: "Belgeler".into(), path: doc.join(app).display().to_string() });
    }
    out
}

/* ---------- Veritabanı ---------- */

pub fn open_db(data_dir: &Path) -> Result<Connection, String> {
    fs::create_dir_all(data_dir.join(LIBRARY)).map_err(err)?;
    let conn = Connection::open(data_dir.join("canvas.db")).map_err(err)?;
    // Drive/OneDrive senkronu için tek dosya modu: yanında -wal/-shm dosyası bırakmaz.
    conn.execute_batch(
        "PRAGMA journal_mode = DELETE;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS projects (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           dir_name TEXT NOT NULL,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS canvas (
           project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
           doc TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS assets (
           id TEXT PRIMARY KEY,
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           rel_path TEXT NOT NULL,
           name TEXT NOT NULL,
           kind TEXT NOT NULL,
           mime TEXT NOT NULL,
           bytes INTEGER NOT NULL,
           source TEXT NOT NULL,
           created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT OR IGNORE INTO meta(key, value) VALUES ('schema', '1');
         -- Künye: üretilen her dosyanın kimliği (prompt, model, seed, oran, maliyet...)
         CREATE TABLE IF NOT EXISTS kunye (
           asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
           job_id TEXT NOT NULL,
           provider TEXT NOT NULL,
           model TEXT NOT NULL,
           model_label TEXT NOT NULL,
           prompt TEXT NOT NULL,
           params TEXT NOT NULL,
           seed TEXT,
           aspect TEXT,
           estimate REAL,
           credits REAL,
           task_id TEXT,
           source_cards TEXT NOT NULL,
           seconds REAL,
           created_at TEXT NOT NULL
         );
         -- Üretim işleri: uygulama kapanırsa açılışta kaldığı yerden devam eder.
         CREATE TABLE IF NOT EXISTS jobs (
           id TEXT PRIMARY KEY,
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           card_id TEXT NOT NULL,
           spec TEXT NOT NULL,
           state TEXT NOT NULL,
           task_id TEXT,
           result TEXT,
           error TEXT,
           applied INTEGER NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         -- Aşama 2: ajan sohbetleri, prompt kütüphanesi, şablonlar, etiketler
         CREATE TABLE IF NOT EXISTS chats (
           id TEXT PRIMARY KEY,
           project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
           provider TEXT NOT NULL,
           title TEXT NOT NULL,
           doc TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS prompts (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           text TEXT NOT NULL,
           tags TEXT NOT NULL DEFAULT '',
           uses INTEGER NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL,
           updated_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS templates (
           id TEXT PRIMARY KEY,
           name TEXT NOT NULL,
           doc TEXT NOT NULL,
           created_at TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS asset_tags (
           asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
           tag TEXT NOT NULL,
           PRIMARY KEY (asset_id, tag)
         );
         UPDATE meta SET value = '3' WHERE key = 'schema';",
    )
    .map_err(err)?;
    Ok(conn)
}

/// Aynı veri klasörü başka bir bilgisayarda açıksa uyarı döner.
pub fn take_lock(data_dir: &Path) -> Option<String> {
    let me = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "bilinmeyen".into());
    let lock = data_dir.join(".braincanvas.lock");
    let warning = fs::read_to_string(&lock).ok().and_then(|other| {
        let other = other.trim().to_string();
        (!other.is_empty() && other != me).then(|| other)
    });
    let _ = fs::write(&lock, &me);
    warning
}

pub fn release_lock(data_dir: &Path) {
    let _ = fs::remove_file(data_dir.join(".braincanvas.lock"));
}

fn now() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S").to_string()
}

/// Dosya/klasör adı için güvenli hale getirir (Windows yasak karakterleri).
pub fn sanitize(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let t = cleaned.trim().trim_end_matches('.').to_string();
    if t.is_empty() { "Proje".into() } else { t.chars().take(80).collect() }
}

pub fn list_projects(conn: &Connection) -> Result<Vec<Project>, String> {
    let mut st = conn
        .prepare("SELECT id, name, dir_name, created_at, updated_at FROM projects ORDER BY updated_at DESC")
        .map_err(err)?;
    let rows = st
        .query_map([], |r| {
            Ok(Project {
                id: r.get(0)?,
                name: r.get(1)?,
                dir_name: r.get(2)?,
                created_at: r.get(3)?,
                updated_at: r.get(4)?,
            })
        })
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn create_project(conn: &Connection, data_dir: &Path, name: &str) -> Result<Project, String> {
    let id = uuid::Uuid::new_v4().to_string();
    // Klasör adı proje adından; çakışırsa sonuna sayı eklenir. Proje sonra yeniden adlandırılsa da klasör kalır.
    let base = sanitize(name);
    let mut dir_name = base.clone();
    let mut i = 2;
    while data_dir.join(LIBRARY).join(&dir_name).exists() {
        dir_name = format!("{} {}", base, i);
        i += 1;
    }
    fs::create_dir_all(data_dir.join(LIBRARY).join(&dir_name)).map_err(err)?;
    let t = now();
    conn.execute(
        "INSERT INTO projects(id, name, dir_name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, name, dir_name, t],
    )
    .map_err(err)?;
    Ok(Project { id, name: name.into(), dir_name, created_at: t.clone(), updated_at: t })
}

/// Günlük projenin klasör adı tarihtir (YYYY-MM-DD).
pub fn is_daily(dir_name: &str) -> bool {
    dir_name.len() == 10 && chrono::NaiveDate::parse_from_str(dir_name, "%Y-%m-%d").is_ok()
}

/// Bugünün projesini döner, yoksa açar. Hiç kullanılmamış eski günlük projeler listeyi kalabalıklaştırmasın diye silinir.
pub fn daily_project(conn: &Connection, data_dir: &Path) -> Result<Project, String> {
    daily_project_for(conn, data_dir, &Local::now().format("%Y-%m-%d").to_string())
}

fn daily_project_for(conn: &Connection, data_dir: &Path, today: &str) -> Result<Project, String> {
    let all = list_projects(conn)?;
    if let Some(p) = all.iter().find(|p| p.dir_name == today) {
        return Ok(p.clone());
    }
    for p in all.iter().filter(|p| is_daily(&p.dir_name)) {
        let used: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM assets WHERE project_id = ?1) OR EXISTS(SELECT 1 FROM jobs WHERE project_id = ?1)
                     OR EXISTS(SELECT 1 FROM chats WHERE project_id = ?1)",
                params![p.id],
                |r| r.get(0),
            )
            .map_err(err)?;
        let blank = load_canvas(conn, &p.id)?
            .map(|d| serde_json::from_str::<serde_json::Value>(&d).is_ok_and(|v| v["nodes"].as_array().is_some_and(|a| a.is_empty())))
            .unwrap_or(true);
        // remove_dir sadece boş klasörü siler; içinde bir şey varsa proje de kalır.
        let dir = data_dir.join(LIBRARY).join(&p.dir_name);
        if !used && blank && p.name == p.dir_name && (!dir.exists() || fs::remove_dir(&dir).is_ok()) {
            conn.execute("DELETE FROM projects WHERE id = ?1", params![p.id]).map_err(err)?;
        }
    }
    let dir = data_dir.join(LIBRARY).join(today);
    fs::create_dir_all(&dir).map_err(err)?;
    let (id, t) = (uuid::Uuid::new_v4().to_string(), now());
    conn.execute(
        "INSERT INTO projects(id, name, dir_name, created_at, updated_at) VALUES (?1, ?2, ?2, ?3, ?3)",
        params![id, today, t],
    )
    .map_err(err)?;
    Ok(Project { id, name: today.into(), dir_name: today.into(), created_at: t.clone(), updated_at: t })
}

pub fn rename_project(conn: &Connection, id: &str, name: &str) -> Result<(), String> {
    conn.execute("UPDATE projects SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name, now()])
        .map_err(err)?;
    Ok(())
}

pub fn load_canvas(conn: &Connection, project_id: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT doc FROM canvas WHERE project_id = ?1", params![project_id], |r| r.get(0))
        .optional()
        .map_err(err)
}

pub fn save_canvas(conn: &Connection, project_id: &str, doc: &str) -> Result<(), String> {
    let t = now();
    conn.execute(
        "INSERT INTO canvas(project_id, doc, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(project_id) DO UPDATE SET doc = excluded.doc, updated_at = excluded.updated_at",
        params![project_id, doc, t],
    )
    .map_err(err)?;
    conn.execute("UPDATE projects SET updated_at = ?2 WHERE id = ?1", params![project_id, t])
        .map_err(err)?;
    Ok(())
}

/* ---------- Ajan sohbetleri ---------- */

#[derive(Serialize, Deserialize, Debug)]
pub struct Chat {
    pub id: String,
    pub project_id: String,
    pub provider: String,
    pub title: String,
    pub doc: String,
    pub updated_at: String,
}

pub fn list_chats(conn: &Connection, project_id: &str) -> Result<Vec<Chat>, String> {
    let mut st = conn
        .prepare("SELECT id, project_id, provider, title, doc, updated_at FROM chats WHERE project_id = ?1 ORDER BY updated_at DESC LIMIT 30")
        .map_err(err)?;
    let rows = st
        .query_map(params![project_id], |r| {
            Ok(Chat { id: r.get(0)?, project_id: r.get(1)?, provider: r.get(2)?, title: r.get(3)?, doc: r.get(4)?, updated_at: r.get(5)? })
        })
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn save_chat(conn: &Connection, c: &Chat) -> Result<(), String> {
    conn.execute(
        "INSERT INTO chats(id, project_id, provider, title, doc, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, title = excluded.title, doc = excluded.doc, updated_at = excluded.updated_at",
        params![c.id, c.project_id, c.provider, c.title, c.doc, now()],
    )
    .map_err(err)?;
    Ok(())
}

pub fn delete_row(conn: &Connection, table: &str, id: &str) -> Result<(), String> {
    let sql = match table {
        "chats" => "DELETE FROM chats WHERE id = ?1",
        "prompts" => "DELETE FROM prompts WHERE id = ?1",
        "templates" => "DELETE FROM templates WHERE id = ?1",
        _ => return Err("Bilinmeyen tablo".into()),
    };
    conn.execute(sql, params![id]).map_err(err)?;
    Ok(())
}

/* ---------- Prompt kütüphanesi ---------- */

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct SavedPrompt {
    pub id: String,
    pub name: String,
    pub text: String,
    /// Virgülle ayrılmış etiketler
    pub tags: String,
    pub uses: i64,
    pub updated_at: String,
}

pub fn list_prompts(conn: &Connection) -> Result<Vec<SavedPrompt>, String> {
    let mut st = conn
        .prepare("SELECT id, name, text, tags, uses, updated_at FROM prompts ORDER BY uses DESC, updated_at DESC")
        .map_err(err)?;
    let rows = st
        .query_map([], |r| {
            Ok(SavedPrompt { id: r.get(0)?, name: r.get(1)?, text: r.get(2)?, tags: r.get(3)?, uses: r.get(4)?, updated_at: r.get(5)? })
        })
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn save_prompt(conn: &Connection, id: Option<&str>, name: &str, text: &str, tags: &str) -> Result<SavedPrompt, String> {
    let t = now();
    let id = id.map(str::to_string).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    conn.execute(
        "INSERT INTO prompts(id, name, text, tags, uses, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5, ?5)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, text = excluded.text, tags = excluded.tags, updated_at = excluded.updated_at",
        params![id, name, text, tags, t],
    )
    .map_err(err)?;
    Ok(SavedPrompt { id, name: name.into(), text: text.into(), tags: tags.into(), uses: 0, updated_at: t })
}

pub fn use_prompt(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("UPDATE prompts SET uses = uses + 1 WHERE id = ?1", params![id]).map_err(err)?;
    Ok(())
}

/* ---------- Şablonlar ---------- */

#[derive(Serialize, Deserialize, Debug)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub doc: String,
    pub created_at: String,
}

pub fn list_templates(conn: &Connection) -> Result<Vec<Template>, String> {
    let mut st = conn.prepare("SELECT id, name, doc, created_at FROM templates ORDER BY name").map_err(err)?;
    let rows = st
        .query_map([], |r| Ok(Template { id: r.get(0)?, name: r.get(1)?, doc: r.get(2)?, created_at: r.get(3)? }))
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

/// Aynı adlı şablon varsa üzerine yazar.
pub fn save_template(conn: &Connection, name: &str, doc: &str) -> Result<Template, String> {
    let existing: Option<String> = conn
        .query_row("SELECT id FROM templates WHERE name = ?1", params![name], |r| r.get(0))
        .optional()
        .map_err(err)?;
    let id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let t = now();
    conn.execute(
        "INSERT INTO templates(id, name, doc, created_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET doc = excluded.doc",
        params![id, name, doc, t],
    )
    .map_err(err)?;
    Ok(Template { id, name: name.into(), doc: doc.into(), created_at: t })
}

/* ---------- Assets (tüm projelerin dosyaları) ---------- */

#[derive(Serialize, Debug)]
pub struct AssetRow {
    pub id: String,
    pub project_id: String,
    pub project: String,
    pub rel_path: String,
    pub name: String,
    pub kind: String,
    pub mime: String,
    pub source: String,
    pub created_at: String,
    pub model: Option<String>,
    pub prompt: Option<String>,
    pub kunye: Option<serde_json::Value>,
    pub tags: Vec<String>,
}

pub fn list_assets(conn: &Connection, limit: i64) -> Result<Vec<AssetRow>, String> {
    let mut st = conn
        .prepare(
            "SELECT a.id, a.project_id, p.name, a.rel_path, a.name, a.kind, a.mime, a.source, a.created_at,
                    k.model_label, k.prompt, k.provider, k.model, k.params, k.seed, k.aspect, k.estimate, k.credits,
                    k.seconds, k.job_id, k.source_cards, k.task_id,
                    (SELECT group_concat(tag, char(31)) FROM asset_tags t WHERE t.asset_id = a.id)
             FROM assets a JOIN projects p ON p.id = a.project_id
             LEFT JOIN kunye k ON k.asset_id = a.id
             ORDER BY a.created_at DESC LIMIT ?1",
        )
        .map_err(err)?;
    let rows = st
        .query_map(params![limit], |r| {
            let model: Option<String> = r.get(9)?;
            let kunye = match &model {
                Some(label) => Some(serde_json::json!({
                    "model_label": label,
                    "prompt": r.get::<_, Option<String>>(10)?,
                    "provider": r.get::<_, Option<String>>(11)?,
                    "model": r.get::<_, Option<String>>(12)?,
                    "params": r.get::<_, Option<String>>(13)?.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
                    "seed": r.get::<_, Option<String>>(14)?,
                    "aspect": r.get::<_, Option<String>>(15)?,
                    "estimate": r.get::<_, Option<f64>>(16)?,
                    "credits": r.get::<_, Option<f64>>(17)?,
                    "seconds": r.get::<_, Option<f64>>(18)?,
                    "job_id": r.get::<_, Option<String>>(19)?,
                    "source_cards": r.get::<_, Option<String>>(20)?.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()),
                    "task_id": r.get::<_, Option<String>>(21)?,
                    "created_at": r.get::<_, String>(8)?,
                })),
                None => None,
            };
            let tags: Option<String> = r.get(22)?;
            Ok(AssetRow {
                id: r.get(0)?,
                project_id: r.get(1)?,
                project: r.get(2)?,
                rel_path: r.get(3)?,
                name: r.get(4)?,
                kind: r.get(5)?,
                mime: r.get(6)?,
                source: r.get(7)?,
                created_at: r.get(8)?,
                prompt: r.get(10)?,
                model,
                kunye,
                tags: tags.map(|t| t.split('\u{1f}').map(str::to_string).collect()).unwrap_or_default(),
            })
        })
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn set_asset_tags(conn: &Connection, asset_id: &str, tags: &[String]) -> Result<(), String> {
    conn.execute("DELETE FROM asset_tags WHERE asset_id = ?1", params![asset_id]).map_err(err)?;
    for t in tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        conn.execute("INSERT OR IGNORE INTO asset_tags(asset_id, tag) VALUES (?1, ?2)", params![asset_id, t]).map_err(err)?;
    }
    Ok(())
}

/// Bir dosyanın hangi projelerin tuvalinde kullanıldığı (tuval belgesinde göreli yol geçiyor mu).
pub fn asset_usage(conn: &Connection, rel_path: &str) -> Result<Vec<String>, String> {
    let needle = serde_json::to_string(rel_path).map_err(err)?;
    let mut st = conn
        .prepare("SELECT p.name FROM canvas c JOIN projects p ON p.id = c.project_id WHERE instr(c.doc, ?1) > 0")
        .map_err(err)?;
    let rows = st.query_map(params![needle], |r| r.get(0)).map_err(err)?;
    rows.collect::<Result<Vec<String>, _>>().map_err(err)
}

fn project_dir(conn: &Connection, project_id: &str) -> Result<String, String> {
    conn.query_row("SELECT dir_name FROM projects WHERE id = ?1", params![project_id], |r| r.get(0))
        .map_err(err)
}

pub fn kind_of(mime: &str) -> &'static str {
    if mime.starts_with("image/") {
        "image"
    } else if mime.starts_with("video/") {
        "video"
    } else if mime.starts_with("audio/") {
        "audio"
    } else {
        "file"
    }
}

pub fn mime_from_name(name: &str) -> String {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "flac" => "audio/flac",
        _ => "application/octet-stream",
    }
    .into()
}

pub fn ext_from_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/mpeg" => "mp3",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/mp4" => "m4a",
        "audio/flac" => "flac",
        "video/x-matroska" => "mkv",
        "image/bmp" => "bmp",
        _ => "bin",
    }
}

/// Baytları projenin bugünkü "Yüklenenler" klasörüne yazar ve assets tablosuna ekler.
pub fn store_bytes(
    conn: &Connection,
    data_dir: &Path,
    project_id: &str,
    name: &str,
    mime: Option<&str>,
    bytes: &[u8],
    source: &str,
) -> Result<Asset, String> {
    store_bytes_in(conn, data_dir, project_id, UPLOADS, name, mime, bytes, source)
}

/// Baytları Kütüphane/<Proje>/<tarih>/<alt klasör>/ altına yazar (alt klasör: "Yüklenenler" ya da model adı).
#[allow(clippy::too_many_arguments)]
pub fn store_bytes_in(
    conn: &Connection,
    data_dir: &Path,
    project_id: &str,
    subdir: &str,
    name: &str,
    mime: Option<&str>,
    bytes: &[u8],
    source: &str,
) -> Result<Asset, String> {
    let dir = project_dir(conn, project_id)?;
    let date = Local::now().format("%Y-%m-%d").to_string();
    let mut rel_dir = Path::new(LIBRARY).join(&dir);
    // Günlük projenin klasörü zaten tarih; ikinci bir tarih klasörü açma.
    if !is_daily(&dir) {
        rel_dir = rel_dir.join(&date);
    }
    let rel_dir = rel_dir.join(sanitize(subdir));
    fs::create_dir_all(data_dir.join(&rel_dir)).map_err(err)?;

    let mime = mime
        .filter(|m| !m.is_empty() && *m != "application/octet-stream")
        .map(String::from)
        .unwrap_or_else(|| mime_from_name(name));
    let mut file_name = sanitize(name);
    if Path::new(&file_name).extension().is_none() {
        file_name = format!("{}.{}", file_name, ext_from_mime(&mime));
    }
    let stamp = Local::now().format("%H%M%S").to_string();
    let mut rel = rel_dir.join(format!("{}-{}", stamp, file_name));
    let mut i = 2;
    while data_dir.join(&rel).exists() {
        rel = rel_dir.join(format!("{}-{}-{}", stamp, i, file_name));
        i += 1;
    }
    fs::write(data_dir.join(&rel), bytes).map_err(err)?;

    let id = uuid::Uuid::new_v4().to_string();
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let kind = kind_of(&mime);
    conn.execute(
        "INSERT INTO assets(id, project_id, rel_path, name, kind, mime, bytes, source, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![id, project_id, rel_str, name, kind, mime, bytes.len() as i64, source, now()],
    )
    .map_err(err)?;

    Ok(Asset {
        id,
        project_id: project_id.into(),
        abs_path: data_dir.join(&rel).display().to_string(),
        rel_path: rel_str,
        name: name.into(),
        kind: kind.into(),
        mime,
    })
}

/* ---------- Künye ---------- */

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Kunye {
    pub job_id: String,
    pub provider: String,
    pub model: String,
    pub model_label: String,
    pub prompt: String,
    pub params: serde_json::Value,
    pub seed: Option<String>,
    pub aspect: Option<String>,
    pub estimate: Option<f64>,
    pub credits: Option<f64>,
    pub task_id: Option<String>,
    pub source_cards: Vec<String>,
    pub seconds: Option<f64>,
    #[serde(default)]
    pub created_at: String,
}

pub fn save_kunye(conn: &Connection, asset_id: &str, k: &Kunye) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO kunye(asset_id, job_id, provider, model, model_label, prompt, params, seed, aspect,
           estimate, credits, task_id, source_cards, seconds, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            asset_id,
            k.job_id,
            k.provider,
            k.model,
            k.model_label,
            k.prompt,
            k.params.to_string(),
            k.seed,
            k.aspect,
            k.estimate,
            k.credits,
            k.task_id,
            serde_json::to_string(&k.source_cards).unwrap_or_default(),
            k.seconds,
            now(),
        ],
    )
    .map_err(err)?;
    Ok(())
}

/* ---------- Harcama özeti ---------- */

/// Bir sağlayıcıya bu ay giden tutar (kredi; 1 kredi = 0,005 $).
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Spend {
    pub provider: String,
    pub today: f64,
    pub month: f64,
    /// Bu ayki iş sayısı
    pub jobs: i64,
    /// Gerçek tutarı bildirilmeyen, tahminle sayılan iş
    pub estimated: i64,
    /// Ne tutarı ne tahmini bilinen iş (toplama girmez)
    pub unknown: i64,
}

/// `day`: YYYY-MM-DD. Çok dosyalı iş bir kez sayılır (tahmin iş başına, gerçek tutar dosyalara bölünmüş durur).
pub fn spending(conn: &Connection, day: &str) -> Result<Vec<Spend>, String> {
    let mut st = conn
        .prepare(
            "SELECT provider, SUM(CASE WHEN d >= ?1 THEN COALESCE(real, est, 0) ELSE 0 END), SUM(COALESCE(real, est, 0)), COUNT(*),
                    SUM(real IS NULL AND est IS NOT NULL), SUM(real IS NULL AND est IS NULL)
             FROM (SELECT provider, MIN(created_at) d, MAX(estimate) est,
                          CASE WHEN COUNT(credits) = COUNT(*) THEN SUM(credits) END real
                   FROM kunye WHERE created_at >= ?2 GROUP BY job_id, provider)
             GROUP BY provider ORDER BY 3 DESC, provider",
        )
        .map_err(err)?;
    let rows = st
        .query_map(params![day, format!("{}-01", &day[..7])], |r| {
            Ok(Spend { provider: r.get(0)?, today: r.get(1)?, month: r.get(2)?, jobs: r.get(3)?, estimated: r.get(4)?, unknown: r.get(5)? })
        })
        .map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn spending_now(conn: &Connection) -> Result<Vec<Spend>, String> {
    spending(conn, &Local::now().format("%Y-%m-%d").to_string())
}

/* ---------- İşler ---------- */

#[derive(Serialize, Clone, Debug)]
pub struct JobRow {
    pub id: String,
    pub project_id: String,
    pub card_id: String,
    pub spec: String,
    pub state: String,
    pub task_id: Option<String>,
    pub result: Option<String>,
    pub error: Option<String>,
    pub applied: bool,
}

pub fn insert_job(conn: &Connection, id: &str, project_id: &str, card_id: &str, spec: &str) -> Result<(), String> {
    let t = now();
    conn.execute(
        "INSERT INTO jobs(id, project_id, card_id, spec, state, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'queued', ?5, ?5)",
        params![id, project_id, card_id, spec, t],
    )
    .map_err(err)?;
    Ok(())
}

pub fn update_job(
    conn: &Connection,
    id: &str,
    state: &str,
    task_id: Option<&str>,
    result: Option<&str>,
    error: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        "UPDATE jobs SET state = ?2, task_id = COALESCE(?3, task_id), result = COALESCE(?4, result),
           error = COALESCE(?5, error), updated_at = ?6 WHERE id = ?1",
        params![id, state, task_id, result, error, now()],
    )
    .map_err(err)?;
    Ok(())
}

pub fn mark_applied(conn: &Connection, ids: &[String]) -> Result<(), String> {
    for id in ids {
        conn.execute("UPDATE jobs SET applied = 1 WHERE id = ?1", params![id]).map_err(err)?;
    }
    Ok(())
}

fn job_from_row(r: &rusqlite::Row) -> rusqlite::Result<JobRow> {
    Ok(JobRow {
        id: r.get(0)?,
        project_id: r.get(1)?,
        card_id: r.get(2)?,
        spec: r.get(3)?,
        state: r.get(4)?,
        task_id: r.get(5)?,
        result: r.get(6)?,
        error: r.get(7)?,
        applied: r.get::<_, i64>(8)? != 0,
    })
}

const JOB_COLS: &str = "id, project_id, card_id, spec, state, task_id, result, error, applied";

/// Bitmiş ama karta henüz işlenmemiş işler (uygulama kapalıyken bitenler dahil).
pub fn unapplied_jobs(conn: &Connection, project_id: &str) -> Result<Vec<JobRow>, String> {
    let mut st = conn
        .prepare(&format!(
            "SELECT {JOB_COLS} FROM jobs WHERE project_id = ?1 AND applied = 0 AND state IN ('done', 'error')"
        ))
        .map_err(err)?;
    let rows = st.query_map(params![project_id], job_from_row).map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

/// Yarım kalmış işler (uygulama açılışında devam ettirilir).
pub fn pending_jobs(conn: &Connection) -> Result<Vec<JobRow>, String> {
    let mut st = conn
        .prepare(&format!(
            "SELECT {JOB_COLS} FROM jobs WHERE state NOT IN ('done', 'error', 'cancelled') ORDER BY created_at"
        ))
        .map_err(err)?;
    let rows = st.query_map([], job_from_row).map_err(err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(err)
}

pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_removes_forbidden_chars() {
        assert_eq!(sanitize("a/b:c*?.png"), "a_b_c__.png");
        assert_eq!(sanitize("   "), "Proje");
        assert_eq!(sanitize("Karakter kağıdı."), "Karakter kağıdı");
    }

    #[test]
    fn store_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!("bc-test-{}", uuid::Uuid::new_v4()));
        let conn = open_db(&dir).unwrap();
        let p = create_project(&conn, &dir, "Deneme: 1").unwrap();
        assert_eq!(p.dir_name, "Deneme_ 1");
        save_canvas(&conn, &p.id, "{\"nodes\":[]}").unwrap();
        assert_eq!(load_canvas(&conn, &p.id).unwrap().as_deref(), Some("{\"nodes\":[]}"));
        let a = store_bytes(&conn, &dir, &p.id, "foto", Some("image/png"), b"png", "drop").unwrap();
        assert!(a.rel_path.starts_with("Kütüphane/Deneme_ 1/"));
        assert!(a.rel_path.ends_with("-foto.png"));
        assert_eq!(a.kind, "image");
        assert!(dir.join(&a.rel_path).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn spending_counts_jobs_once() {
        let dir = std::env::temp_dir().join(format!("bc-harcama-{}", uuid::Uuid::new_v4()));
        let conn = open_db(&dir).unwrap();
        let p = create_project(&conn, &dir, "Harcama").unwrap();
        let add = |job: &str, provider: &str, credits: Option<f64>, estimate: Option<f64>, at: &str| {
            let a = store_bytes(&conn, &dir, &p.id, "a.png", None, b"x", "t").unwrap();
            let k = Kunye { job_id: job.into(), provider: provider.into(), credits, estimate, ..Default::default() };
            save_kunye(&conn, &a.id, &k).unwrap();
            conn.execute("UPDATE kunye SET created_at = ?2 WHERE asset_id = ?1", params![a.id, at]).unwrap();
        };
        add("1", "kie", Some(5.0), Some(12.0), "2026-03-10T09:00:00"); // iki dosyalı iş: 5 + 5
        add("1", "kie", Some(5.0), Some(12.0), "2026-03-10T09:00:01");
        add("2", "poyo", None, Some(8.0), "2026-03-02T09:00:00"); // iki dosya, tahmin bir kez
        add("2", "poyo", None, Some(8.0), "2026-03-02T09:00:01");
        add("3", "poyo", None, None, "2026-03-10T10:00:00");
        add("4", "kie", Some(99.0), None, "2026-02-28T23:59:59"); // geçen ay
        let got = spending(&conn, "2026-03-10").unwrap();
        let s = |provider: &str, today, month, jobs, estimated, unknown| Spend { provider: provider.into(), today, month, jobs, estimated, unknown };
        assert_eq!(got, [s("kie", 10.0, 10.0, 1, 0, 0), s("poyo", 0.0, 8.0, 2, 1, 1)]);
        assert!(spending(&conn, "2026-04-01").unwrap().is_empty());
        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn daily_projects() {
        let dir = std::env::temp_dir().join(format!("bc-gun-{}", uuid::Uuid::new_v4()));
        let conn = open_db(&dir).unwrap();
        let a = daily_project_for(&conn, &dir, "2026-01-01").unwrap();
        assert_eq!(daily_project_for(&conn, &dir, "2026-01-01").unwrap().id, a.id);
        // Boş kalan gün silinir
        let b = daily_project_for(&conn, &dir, "2026-01-02").unwrap();
        assert_eq!(list_projects(&conn).unwrap().len(), 1);
        // Kullanılan gün kalır; dosya tarih klasörüne tek kez girer
        let f = store_bytes(&conn, &dir, &b.id, "a.png", None, b"x", "drop").unwrap();
        assert!(f.rel_path.starts_with("Kütüphane/2026-01-02/Yüklenenler/"), "{}", f.rel_path);
        daily_project_for(&conn, &dir, "2026-01-03").unwrap();
        assert_eq!(list_projects(&conn).unwrap().len(), 2);
        // Adı tarihe benzemeyen projeye dokunulmaz
        create_project(&conn, &dir, "Marka işi").unwrap();
        daily_project_for(&conn, &dir, "2026-01-04").unwrap();
        assert!(list_projects(&conn).unwrap().iter().any(|p| p.name == "Marka işi"));
        assert!(!is_daily("DENEME") && !is_daily("2026-13-40"));
        let _ = fs::remove_dir_all(&dir);
    }
}
