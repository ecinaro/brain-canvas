//! Tuvalin yerel MCP sunucusu (127.0.0.1, gizli anahtar).
//!
//! İki kapı var, ikisi de aynı araçlara gider:
//! - `POST /mcp`: MCP (JSON-RPC, Streamable HTTP; tek JSON cevap). Claude Code, Codex, Gemini bağlanır.
//! - `POST /api/<araç>`: MCP bilmeyen botlar için düz JSON. `GET /api/araclar` araç listesini verir.
//!
//! Araçlar arayüzde çalışır (elle yapılan işlemlerle aynı komut katmanı, geri al dahil):
//! çekirdek "mcp-call" olayı yollar, arayüz `mcp_reply` ile cevap verir.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const TOOLS: &str = include_str!("mcp_tools.json");
const DEFAULT_PORT: u16 = 47821;
/// Onay bekleyen araçlar (sil, üret) kullanıcıyı bekleyebilir.
const CALL_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct McpConfig {
    pub port: u16,
    pub token: String,
}

#[derive(Default)]
pub struct Bridge {
    pending: Mutex<HashMap<String, mpsc::Sender<Result<Value, String>>>>,
    pub info: Mutex<Option<McpConfig>>,
    /// Arayüz araç çağrılarını dinlemeye başladı mı (proje açık)
    pub ready: AtomicBool,
}

pub fn tools() -> Value {
    serde_json::from_str(TOOLS).unwrap_or_else(|_| json!([]))
}

fn load_or_create(cfg_dir: &Path) -> McpConfig {
    let path = cfg_dir.join("mcp.json");
    if let Some(c) = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<McpConfig>(&s).ok()) {
        if !c.token.is_empty() && c.port != 0 {
            return c;
        }
    }
    let c = McpConfig {
        port: DEFAULT_PORT,
        token: format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple()),
    };
    let _ = std::fs::create_dir_all(cfg_dir);
    let _ = std::fs::write(&path, serde_json::to_string_pretty(&c).unwrap_or_default());
    c
}

/// Sunucuyu ayrı bir iş parçacığında başlatır. Kayıtlı port doluysa sıradaki boş portu dener.
pub fn start(app: AppHandle) {
    let Ok(cfg_dir) = app.path().app_config_dir() else { return };
    let mut cfg = load_or_create(&cfg_dir);
    let mut server = None;
    for p in [cfg.port, DEFAULT_PORT, DEFAULT_PORT + 1, DEFAULT_PORT + 2, DEFAULT_PORT + 3] {
        if let Ok(s) = tiny_http::Server::http(("127.0.0.1", p)) {
            if p != cfg.port {
                cfg.port = p;
                let _ = std::fs::write(cfg_dir.join("mcp.json"), serde_json::to_string_pretty(&cfg).unwrap_or_default());
            }
            server = Some(s);
            break;
        }
    }
    let Some(server) = server else {
        log::warn!("MCP sunucusu için boş port bulunamadı");
        return;
    };
    *app.state::<Bridge>().info.lock().unwrap() = Some(cfg.clone());
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let app = app.clone();
            let token = cfg.token.clone();
            std::thread::spawn(move || handle(app, req, &token));
        }
    });
}

fn respond(req: tiny_http::Request, status: u16, body: Option<Value>) {
    let text = body.map(|b| b.to_string()).unwrap_or_default();
    let mut resp = tiny_http::Response::from_string(text).with_status_code(status);
    if let Ok(h) = tiny_http::Header::from_bytes("Content-Type", "application/json; charset=utf-8") {
        resp = resp.with_header(h);
    }
    let _ = req.respond(resp);
}

fn header(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn handle(app: AppHandle, mut req: tiny_http::Request, token: &str) {
    let url = req.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let path = path.trim_end_matches('/').to_string();

    // Kimlik: "Authorization: Bearer <anahtar>" ya da ?token=<anahtar>
    let bearer = header(&req, "Authorization").map(|v| v.trim_start_matches("Bearer ").trim().to_string());
    let q_token = query.split('&').find_map(|kv| kv.strip_prefix("token=")).map(str::to_string);
    if bearer.as_deref() != Some(token) && q_token.as_deref() != Some(token) {
        return respond(req, 401, Some(json!({"error": "Yetkisiz: BRAIN CANVAS anahtarı gerekli"})));
    }
    // Kaynak: chat panelinden açılan ajanlar kendi sohbet kimliğini yollar; yoksa dış bot.
    // Antigravity sohbet kimliği yollayamaz: o an chat'ten çalışan bir Antigravity yanıtı varsa ona yazılır.
    let source = header(&req, "X-BC-Chat")
        .or_else(|| crate::agent::running_chat(&app, "gemini"))
        .or_else(|| header(&req, "User-Agent").map(|u| format!("dış:{}", u.split('/').next().unwrap_or("bot"))))
        .unwrap_or_else(|| "dış".into());

    let mut body = String::new();
    let _ = req.as_reader().read_to_string(&mut body);
    let method = req.method().as_str().to_uppercase();

    if path == "/mcp" {
        if method != "POST" {
            return respond(req, 405, None);
        }
        let Ok(msg) = serde_json::from_str::<Value>(&body) else {
            return respond(req, 400, Some(rpc_error(Value::Null, -32700, "Geçersiz JSON")));
        };
        let out = match msg {
            Value::Array(items) => {
                let rs: Vec<Value> = items.into_iter().filter_map(|m| rpc(&app, m, &source)).collect();
                if rs.is_empty() { None } else { Some(Value::Array(rs)) }
            }
            m => rpc(&app, m, &source),
        };
        return match out {
            Some(v) => respond(req, 200, Some(v)),
            None => respond(req, 202, None),
        };
    }

    if path == "/api/saglik" {
        let ready = app.state::<Bridge>().ready.load(Ordering::SeqCst);
        return respond(req, 200, Some(json!({"hazir": ready, "surum": env!("CARGO_PKG_VERSION")})));
    }
    if path == "/api/araclar" || path == "/api/tools" {
        return respond(req, 200, Some(tools()));
    }
    if let Some(tool) = path.strip_prefix("/api/") {
        let args = serde_json::from_str::<Value>(&body).unwrap_or(json!({}));
        return match call(&app, tool, args, &source) {
            Ok(v) => respond(req, 200, Some(json!({"ok": true, "sonuc": v}))),
            Err(e) => respond(req, 400, Some(json!({"ok": false, "hata": e}))),
        };
    }
    respond(req, 404, Some(json!({"error": "Bilinmeyen adres"})))
}

fn rpc_error(id: Value, code: i64, msg: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": msg}})
}

/// Tek bir JSON-RPC mesajını işler. Bildirimler (id'siz) cevapsız kalır.
fn rpc(app: &AppHandle, msg: Value, source: &str) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or(json!({}));
    let id = id?; // bildirim
    let result = match method {
        "initialize" => {
            let version = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("2025-06-18");
            json!({
                "protocolVersion": version,
                "capabilities": {"tools": {"listChanged": false}},
                "serverInfo": {"name": "brain-canvas", "version": env!("CARGO_PKG_VERSION")},
                "instructions": "BRAIN CANVAS tuvali. Önce tuval_oku ile tuvale bak. Kart ekle, bağla, düzenle; kredi harcayan üretimler (uret) ve silme kullanıcı onayıyla çalışır. Model id'lerini modeller aracından al. Tek adımda üretim için hizli_uret kullan: günün projesini açar, o an bağlı en ucuz sağlayıcıyı seçer. Fiyat sorusu için en_ucuz."
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools": tools()}),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match call(app, name, args, source) {
                Ok(v) => json!({
                    "content": [{"type": "text", "text": if v.is_string() { v.as_str().unwrap().to_string() } else { serde_json::to_string_pretty(&v).unwrap_or_default() }}],
                    "isError": false
                }),
                Err(e) => json!({"content": [{"type": "text", "text": e}], "isError": true}),
            }
        }
        "resources/list" => json!({"resources": []}),
        "prompts/list" => json!({"prompts": []}),
        _ => return Some(rpc_error(id, -32601, "Bilinmeyen yöntem")),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

/// Aracı arayüze iletir ve cevabı bekler.
pub fn call(app: &AppHandle, tool: &str, args: Value, source: &str) -> Result<Value, String> {
    let known = tools().as_array().map(|a| a.iter().any(|t| t["name"] == tool)).unwrap_or(false);
    if !known {
        return Err(format!("Bilinmeyen araç: {tool}"));
    }
    let bridge = app.state::<Bridge>();
    // Uygulama yeni açılıyorsa arayüzü bekle; dinleyen yokken yollanan çağrı kaybolur.
    let mut waited = 0;
    while !bridge.ready.load(Ordering::SeqCst) {
        if waited >= 45 {
            return Err("Tuval henüz hazır değil. BRAIN CANVAS penceresinde veri klasörü seçili mi?".into());
        }
        std::thread::sleep(Duration::from_secs(1));
        waited += 1;
    }
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = mpsc::channel();
    bridge.pending.lock().unwrap().insert(id.clone(), tx);
    let _ = app.emit("mcp-call", json!({"id": id, "tool": tool, "args": args, "source": source}));
    let out = rx.recv_timeout(CALL_TIMEOUT).unwrap_or_else(|_| Err("Tuval cevap vermedi (uygulama açık mı?)".into()));
    bridge.pending.lock().unwrap().remove(&id);
    out
}

/// Arayüzün araç cevabı.
pub fn reply(bridge: &Bridge, id: &str, ok: bool, result: Value) {
    if let Some(tx) = bridge.pending.lock().unwrap().remove(id) {
        let _ = tx.send(if ok { Ok(result) } else { Err(result.as_str().map(str::to_string).unwrap_or_else(|| result.to_string())) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tools_json_is_valid() {
        let t = tools();
        let arr = t.as_array().expect("dizi");
        assert!(arr.len() >= 15);
        for tool in arr {
            assert!(tool["name"].is_string());
            assert_eq!(tool["inputSchema"]["type"], "object");
        }
    }
}
