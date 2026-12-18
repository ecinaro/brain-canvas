//! Haftalık otomatik yedek: canvas.db'nin güvenli kopyası + o haftanın medyası → seçilen yedek klasörü.
//! Yedek düzeni: <yedek>/BrainCanvas-Yedek/<YYYY-MM-DD>/{canvas.db, Kütüphane/...}. Son 8 yedek tutulur.

use crate::storage::{self, err, LIBRARY};
use chrono::{Local, NaiveDateTime};
use rusqlite::Connection;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const ROOT: &str = "BrainCanvas-Yedek";
const KEEP: usize = 8;
const WEEK: i64 = 7 * 24 * 3600;

#[derive(Serialize)]
pub struct BackupInfo {
    pub name: String,
    pub path: String,
    pub files: usize,
    pub bytes: u64,
}

/// Son yedekten bu yana bir hafta geçti mi?
pub fn due(last: Option<&str>) -> bool {
    let Some(last) = last else { return true };
    let Ok(t) = NaiveDateTime::parse_from_str(last, "%Y-%m-%dT%H:%M:%S") else { return true };
    (Local::now().naive_local() - t).num_seconds() >= WEEK
}

fn copy_tree_since(src: &Path, dst: &Path, since: Option<SystemTime>, count: &mut usize, bytes: &mut u64) -> Result<(), String> {
    let Ok(entries) = fs::read_dir(src) else { return Ok(()) };
    for e in entries.flatten() {
        let p = e.path();
        let target = dst.join(e.file_name());
        if p.is_dir() {
            copy_tree_since(&p, &target, since, count, bytes)?;
        } else {
            let meta = e.metadata().map_err(err)?;
            let fresh = since.map(|s| meta.modified().map(|m| m >= s).unwrap_or(true)).unwrap_or(true);
            if fresh && !target.exists() {
                fs::create_dir_all(dst).map_err(err)?;
                fs::copy(&p, &target).map_err(err)?;
                *count += 1;
                *bytes += meta.len();
            }
        }
    }
    Ok(())
}

/// Yedek alır. `full` ise tüm Kütüphane, değilse son yedekten (yoksa son 7 günden) beri değişen dosyalar.
pub fn run(conn: &Connection, data_dir: &Path, backup_dir: &Path, last: Option<&str>, full: bool) -> Result<BackupInfo, String> {
    let name = Local::now().format("%Y-%m-%d_%H%M").to_string();
    let dest = backup_dir.join(ROOT).join(&name);
    fs::create_dir_all(&dest).map_err(err)?;
    // Veritabanının tutarlı kopyası (yazma sürerken bile bozuk olmaz).
    let db_out = dest.join("canvas.db");
    let _ = fs::remove_file(&db_out);
    conn.execute("VACUUM INTO ?1", [db_out.to_string_lossy().to_string()]).map_err(err)?;

    let since = if full {
        None
    } else {
        let from_last = last
            .and_then(|l| NaiveDateTime::parse_from_str(l, "%Y-%m-%dT%H:%M:%S").ok())
            .and_then(|t| t.and_local_timezone(Local).single())
            .map(SystemTime::from);
        Some(from_last.unwrap_or_else(|| SystemTime::now() - Duration::from_secs(WEEK as u64)))
    };
    let (mut files, mut bytes) = (0usize, fs::metadata(&db_out).map(|m| m.len()).unwrap_or(0));
    copy_tree_since(&data_dir.join(LIBRARY), &dest.join(LIBRARY), since, &mut files, &mut bytes)?;
    prune(&backup_dir.join(ROOT));
    Ok(BackupInfo { name, path: dest.display().to_string(), files, bytes })
}

/// En eski yedekleri siler, son 8'i kalır.
fn prune(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    let mut dirs: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.join("canvas.db").exists()).collect();
    dirs.sort();
    while dirs.len() > KEEP {
        let old = dirs.remove(0);
        let _ = fs::remove_dir_all(old);
    }
}

pub fn list(backup_dir: &Path) -> Vec<BackupInfo> {
    let root = backup_dir.join(ROOT);
    let Ok(entries) = fs::read_dir(&root) else { return vec![] };
    let mut out: Vec<BackupInfo> = entries
        .flatten()
        .filter(|e| e.path().join("canvas.db").exists())
        .map(|e| BackupInfo { name: e.file_name().to_string_lossy().into(), path: e.path().display().to_string(), files: 0, bytes: 0 })
        .collect();
    out.sort_by(|a, b| b.name.cmp(&a.name));
    out
}

/// Geri yükleme: önce mevcut veritabanı "canvas.geri-yukleme-oncesi-<zaman>.db" olarak saklanır;
/// sonra yedekteki veritabanı yerine konur. Medya: bu yedek ve ondan eskiler taranır, eksik dosyalar geri kopyalanır
/// (var olan dosyaların üstüne yazılmaz). Bağlantı açıkken çağrılmaz: çağıran önce bağlantıyı kapatır.
pub fn restore(data_dir: &Path, backup: &Path) -> Result<usize, String> {
    let src_db = backup.join("canvas.db");
    if !src_db.exists() {
        return Err("Bu klasörde yedek bulunamadı".into());
    }
    let db = data_dir.join("canvas.db");
    if db.exists() {
        let keep = data_dir.join(format!("canvas.geri-yukleme-oncesi-{}.db", Local::now().format("%Y%m%d-%H%M%S")));
        fs::copy(&db, keep).map_err(err)?;
    }
    fs::copy(&src_db, &db).map_err(err)?;
    let mut files = 0usize;
    let mut bytes = 0u64;
    if let Some(root) = backup.parent() {
        let mut all: Vec<PathBuf> = fs::read_dir(root).map(|r| r.flatten().map(|e| e.path()).collect()).unwrap_or_default();
        all.sort();
        for dir in all.into_iter().filter(|d| d.as_path() <= backup) {
            copy_tree_since(&dir.join(LIBRARY), &data_dir.join(LIBRARY), None, &mut files, &mut bytes)?;
        }
    }
    let _ = storage::LIBRARY;
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_and_restore_roundtrip() {
        let base = std::env::temp_dir().join(format!("bc-yedek-{}", uuid::Uuid::new_v4()));
        let data = base.join("veri");
        let out = base.join("disk");
        let conn = storage::open_db(&data).unwrap();
        let p = storage::create_project(&conn, &data, "Yedek Testi").unwrap();
        storage::store_bytes(&conn, &data, &p.id, "a.png", Some("image/png"), b"x", "upload").unwrap();
        let info = run(&conn, &data, &out, None, false).unwrap();
        assert_eq!(info.files, 1);
        assert_eq!(list(&out).len(), 1);
        drop(conn);
        fs::remove_dir_all(data.join(LIBRARY)).unwrap();
        let restored = restore(&data, Path::new(&info.path)).unwrap();
        assert_eq!(restored, 1);
        let conn = Connection::open(data.join("canvas.db")).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM projects", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        assert!(due(None));
        assert!(!due(Some(&Local::now().format("%Y-%m-%dT%H:%M:%S").to_string())));
        let _ = fs::remove_dir_all(base);
    }
}
