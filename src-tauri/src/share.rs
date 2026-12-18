//! Paylaşım: proje paketi (.bcproj = zip).
//! İçinde: proje.json (format 1, sadece temel alanlar), medya/ (tuvalde kullanılan dosyalar), OKU.md.
//! Sürüm farkına dayanıklı: geçmiş, chat, kuyruk, ayar ve anahtar gitmez; açan uygulama tanımadığı
//! kart türünü basit kart olarak gösterir.

use crate::storage::{self, err};
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;

pub const FORMAT: u64 = 1;

const README: &str = "# BRAIN CANVAS proje paketi

Bu dosya bir BRAIN CANVAS projesidir. BRAIN CANVAS'ta Share → Paket aç ile açılır.

## İçerik
- `proje.json`: `format` (şu an 1), `name`, `nodes` (kartlar), `edges` (kablolar).
  - Kart: `id`, `type` (prompt, imageGen, videoGen, voiceGen, image, video, audio, table, llm, text, note, shape, stroke, frame), `position` {x,y}, `width`, `height`, `data`.
  - `data.text`: metin ya da prompt. `data.model`: üretim modeli. `data.params`: model ayarları. `data.media.path`: dosya (medya/ altında).
  - Kablo: `source` → `target`, `sourceHandle` `out-<tür>`, `targetHandle` `in-<tür>` (tür: text, image, video, audio).
- `medya/`: tuvalde kullanılan görsel, video ve ses dosyaları.

## Ajanlar için
Projeyi BRAIN CANVAS MCP araçlarıyla yeniden kurmak için: her kart için `kart_ekle` (tur = type, metin = data.text,
model = data.model, ayarlar = data.params, medya = medya/ içindeki dosyanın tam yolu, x/y = position),
sonra her kablo için `bagla` (kaynak, hedef).

---

# BRAIN CANVAS project package (English)
Open with Share → Open package. `proje.json` holds cards (`nodes`) and cables (`edges`); `medya/` holds the files.
Agents can rebuild it with the MCP tools `kart_ekle` and `bagla`.
";

/// JSON içindeki her {"path": "<göreli yol>"} için dosyayı toplar ve yolu yeniden yazar.
fn rewrite_paths(v: &mut Value, f: &mut dyn FnMut(&str) -> Option<String>) {
    match v {
        Value::Object(map) => {
            if let Some(Value::String(p)) = map.get("path") {
                if let Some(np) = f(&p.clone()) {
                    map.insert("path".into(), Value::String(np));
                }
            }
            for (_, c) in map.iter_mut() {
                rewrite_paths(c, f);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|c| rewrite_paths(c, f)),
        _ => {}
    }
}

/// Kartı paket için sadeleştirir: geçici alanlar ve eski üretim sonuçları gitmez, seçili sonuç kalır.
fn slim_node(n: &Value) -> Value {
    let mut out = Map::new();
    for k in ["id", "type", "position", "width", "height", "zIndex", "parentId"] {
        if let Some(v) = n.get(k) {
            out.insert(k.into(), v.clone());
        }
    }
    let mut data = n.get("data").cloned().unwrap_or(json!({}));
    if let Some(d) = data.as_object_mut() {
        if let Some(Value::Array(results)) = d.get("results").cloned() {
            let sel = d.get("sel").and_then(Value::as_u64).unwrap_or(0) as usize;
            let keep: Vec<Value> = results.get(sel).cloned().into_iter().collect();
            d.insert("results".into(), Value::Array(keep));
            d.insert("sel".into(), json!(0));
        }
    }
    out.insert("data".into(), data);
    Value::Object(out)
}

pub fn export(conn: &Connection, data_dir: &Path, project_id: &str, name: &str, dest: &Path) -> Result<usize, String> {
    let raw = storage::load_canvas(conn, project_id)?.unwrap_or_else(|| "{}".into());
    let doc: Value = serde_json::from_str(&raw).unwrap_or(json!({}));
    let mut nodes: Vec<Value> = doc["nodes"].as_array().cloned().unwrap_or_default().iter().map(slim_node).collect();
    let edges: Vec<Value> = doc["edges"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|e| {
            let mut o = Map::new();
            for k in ["id", "source", "target", "sourceHandle", "targetHandle", "type", "data"] {
                if let Some(v) = e.get(k) {
                    o.insert(k.into(), v.clone());
                }
            }
            Value::Object(o)
        })
        .collect();

    let file = std::fs::File::create(dest).map_err(|e| format!("Paket yazılamadı: {e}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

    // Dosyaları topla: aynı dosya bir kez girer, ad çakışırsa numara alır.
    let mut map: HashMap<String, String> = HashMap::new();
    let mut used: HashMap<String, usize> = HashMap::new();
    let mut files: Vec<(String, std::path::PathBuf)> = vec![];
    for n in nodes.iter_mut() {
        rewrite_paths(n, &mut |rel| {
            if let Some(m) = map.get(rel) {
                return Some(m.clone());
            }
            let abs = data_dir.join(rel);
            if !abs.is_file() {
                return None;
            }
            let base = storage::sanitize(abs.file_name()?.to_str()?);
            let i = used.entry(base.clone()).or_insert(0);
            *i += 1;
            let unique = if *i == 1 { base } else { format!("{i}-{base}") };
            let inner = format!("medya/{unique}");
            map.insert(rel.to_string(), inner.clone());
            files.push((inner.clone(), abs));
            Some(inner)
        });
    }

    let proje = json!({
        "format": FORMAT,
        "app": "BRAIN CANVAS",
        "app_version": env!("CARGO_PKG_VERSION"),
        "name": name,
        "nodes": nodes,
        "edges": edges,
    });
    zip.start_file("proje.json", opts).map_err(err)?;
    zip.write_all(serde_json::to_string_pretty(&proje).map_err(err)?.as_bytes()).map_err(err)?;
    zip.start_file("OKU.md", opts).map_err(err)?;
    zip.write_all(README.as_bytes()).map_err(err)?;
    for (inner, abs) in &files {
        let bytes = std::fs::read(abs).map_err(err)?;
        // Medya zaten sıkıştırılmış: tekrar sıkıştırmak zaman kaybı.
        zip.start_file(inner, stored).map_err(err)?;
        zip.write_all(&bytes).map_err(err)?;
    }
    zip.finish().map_err(err)?;
    Ok(files.len())
}

/// Paketi yeni bir proje olarak açar. Dosyalar Kütüphane/<Proje>/<tarih>/Paket/ altına kopyalanır.
pub fn import(conn: &Connection, data_dir: &Path, src: &Path) -> Result<storage::Project, String> {
    let file = std::fs::File::open(src).map_err(|e| format!("Paket açılamadı: {e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "Bu dosya bir BRAIN CANVAS paketi değil".to_string())?;
    let mut text = String::new();
    zip.by_name("proje.json")
        .map_err(|_| "Pakette proje.json yok".to_string())?
        .read_to_string(&mut text)
        .map_err(err)?;
    let doc: Value = serde_json::from_str(&text).map_err(|_| "proje.json okunamadı".to_string())?;
    let format = doc["format"].as_u64().unwrap_or(1);
    let base_name = doc["name"].as_str().filter(|s| !s.trim().is_empty()).unwrap_or("PAYLAŞILAN PROJE");
    let name = format!("{base_name} (paket)");
    let project = storage::create_project(conn, data_dir, &name)?;

    let mut map: HashMap<String, String> = HashMap::new();
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(err)?;
        let inner = f.name().to_string();
        if !inner.starts_with("medya/") || f.is_dir() {
            continue;
        }
        let mut bytes = vec![];
        f.read_to_end(&mut bytes).map_err(err)?;
        let fname = inner.trim_start_matches("medya/");
        let a = storage::store_bytes_in(conn, data_dir, &project.id, "Paket", fname, None, &bytes, "package")?;
        map.insert(inner, a.rel_path);
    }
    let mut nodes = doc["nodes"].as_array().cloned().unwrap_or_default();
    for n in nodes.iter_mut() {
        rewrite_paths(n, &mut |p| map.get(p).cloned());
    }
    // Yeni sürümden gelen paket: tanınmayan alanlar korunur, arayüz tanımadığı türü basit kart gösterir.
    let out = json!({ "format": format.min(FORMAT), "nodes": nodes, "edges": doc["edges"].as_array().cloned().unwrap_or_default() });
    storage::save_canvas(conn, &project.id, &out.to_string())?;
    Ok(project)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_roundtrip_and_future_format() {
        let base = std::env::temp_dir().join(format!("bc-paket-{}", uuid::Uuid::new_v4()));
        let data = base.join("veri");
        let conn = storage::open_db(&data).unwrap();
        let p = storage::create_project(&conn, &data, "Paylaşım").unwrap();
        let a = storage::store_bytes(&conn, &data, &p.id, "ref.png", Some("image/png"), b"png", "upload").unwrap();
        let doc = json!({"format": 1, "nodes": [
            {"id": "a", "type": "image", "position": {"x": 0, "y": 0}, "width": 300, "height": 300, "selected": true,
             "data": {"media": {"path": a.rel_path, "name": "ref.png", "mime": "image/png"}}},
            {"id": "b", "type": "hologram", "position": {"x": 400, "y": 0}, "data": {"text": "yeni sürüm kartı"}}
        ], "edges": [{"id": "e", "source": "a", "target": "b", "sourceHandle": "out-image", "targetHandle": "in-image"}]});
        storage::save_canvas(&conn, &p.id, &doc.to_string()).unwrap();
        let pkg = base.join("test.bcproj");
        assert_eq!(export(&conn, &data, &p.id, "Paylaşım", &pkg).unwrap(), 1);

        let q = import(&conn, &data, &pkg).unwrap();
        assert_eq!(q.name, "Paylaşım (paket)");
        let back: Value = serde_json::from_str(&storage::load_canvas(&conn, &q.id).unwrap().unwrap()).unwrap();
        let path = back["nodes"][0]["data"]["media"]["path"].as_str().unwrap();
        assert!(path.contains("Paket"));
        assert!(data.join(path).is_file());
        assert_eq!(back["nodes"][1]["type"], "hologram");
        assert!(back["nodes"][0].get("selected").is_none());
        let _ = std::fs::remove_dir_all(base);
    }
}
