//! CLI köprüsü: chat panelindeki mesajı seçilen modelin CLI'ına (Claude Code, Antigravity CLI, Codex) verir.
//! Abonelik kullanılır; tuvalin MCP sunucusu her çalıştırmaya bağlanır.
//! Prompt stdin'den gider (Windows'ta tırnak/özel karakter sorunu olmasın diye).
//! CLI'ın her çıktı satırı "agent" olayıyla arayüze akar; arayüz sağlayıcıya göre ayrıştırır.

use crate::mcp::McpConfig;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Default)]
pub struct Agents {
    /// sohbet kimliği → (çalışan işlemin PID'i, sağlayıcı)
    running: Mutex<HashMap<String, (u32, String)>>,
}

impl Agents {
    /// Durdurulabilsin diye çalışan işlemi kaydeder (LLM kartı da kullanır).
    pub fn track(&self, id: &str, pid: u32, provider: &str) {
        self.running.lock().unwrap().insert(id.to_string(), (pid, provider.to_string()));
    }
    pub fn untrack(&self, id: &str) {
        self.running.lock().unwrap().remove(id);
    }
}

const SERVER: &str = "brain-canvas";

/// Sağlayıcının CLI programı. "gemini" sağlayıcısı Antigravity CLI (agy) ile çalışır;
/// eski Gemini CLI bireysel hesaplarda artık desteklenmiyor.
pub fn exe_name(provider: &str) -> &str {
    match provider {
        "gemini" => "agy",
        // OpenBot'un CLI'ı bir Node betiği
        "openbot" => "node",
        p => p,
    }
}

/// Kendi isteğine sohbet kimliği koyamayan CLI'lar (agy, MCP adresi kullanıcı ayarında) için:
/// o sağlayıcıyla şu an çalışan sohbet.
pub fn running_chat(app: &AppHandle, provider: &str) -> Option<String> {
    app.state::<Agents>()
        .running
        .lock()
        .unwrap()
        .iter()
        .find(|(_, (_, p))| p == provider)
        .map(|(c, _)| c.clone())
}

/// Antigravity CLI'a tuval sunucusunu kaydeder ("ekle ya da güncelle"; port/anahtar değişirse de doğru kalır).
fn ensure_agy_server(exe: &Path, cfg: &McpConfig) -> Result<(), String> {
    use std::sync::atomic::{AtomicU16, Ordering};
    static DONE_PORT: AtomicU16 = AtomicU16::new(0);
    if DONE_PORT.load(Ordering::SeqCst) == cfg.port {
        return Ok(());
    }
    let auth = format!("Authorization: Bearer {}", cfg.token);
    run_cli(exe, &["mcp", "add", "--header", &auth, SERVER, &mcp_url(cfg)]).map_err(|e| format!("Antigravity'ye tuval eklenemedi: {e}"))?;
    DONE_PORT.store(cfg.port, Ordering::SeqCst);
    Ok(())
}

#[cfg(windows)]
pub fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000);
}
#[cfg(not(windows))]
pub fn no_window(_: &mut Command) {}

/// CLI'ın tam yolunu bulur (npm ile kurulanlar Windows'ta .cmd olur).
pub fn which(name: &str) -> Option<PathBuf> {
    let mut cmd = Command::new(if cfg!(windows) { "where.exe" } else { "which" });
    cmd.arg(name);
    no_window(&mut cmd);
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let pick = lines
        .iter()
        .find(|l| l.to_lowercase().ends_with(".exe"))
        .or_else(|| lines.iter().find(|l| l.to_lowercase().ends_with(".cmd")))
        .or_else(|| lines.first())?;
    Some(PathBuf::from(pick))
}

fn mcp_url(cfg: &McpConfig) -> String {
    format!("http://127.0.0.1:{}/mcp", cfg.port)
}

/// Bir sohbet turunu başlatır. `resume`: CLI'ın önceki oturum kimliği (sohbetin devamı için).
pub fn send(
    app: &AppHandle,
    chat_id: &str,
    provider: &str,
    prompt: &str,
    model: Option<&str>,
    resume: Option<String>,
    data_dir: Option<PathBuf>,
) -> Result<(), String> {
    let cfg = app
        .state::<crate::mcp::Bridge>()
        .info
        .lock()
        .unwrap()
        .clone()
        .ok_or("Tuval sunucusu çalışmıyor")?;
    let agents = app.state::<Agents>();
    if agents.running.lock().unwrap().contains_key(chat_id) {
        return Err("Bu sohbette bir yanıt zaten sürüyor".into());
    }
    let exe = which(exe_name(provider)).ok_or_else(|| format!("{} CLI bulunamadı.", exe_name(provider)))?;

    // Her sohbetin kendi çalışma klasörü (Gemini oturumu ve MCP ayarı buraya yazılır).
    let safe: String = chat_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    let work = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("ajan").join(&safe);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let headers = json!({"Authorization": format!("Bearer {}", cfg.token), "X-BC-Chat": chat_id});

    let mut cmd = Command::new(&exe);
    match provider {
        "claude" => {
            let mcp_file = work.join("mcp.json");
            let conf = json!({"mcpServers": {SERVER: {"type": "http", "url": mcp_url(&cfg), "headers": headers}}});
            std::fs::write(&mcp_file, conf.to_string()).map_err(|e| e.to_string())?;
            cmd.args(["-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config"]);
            cmd.arg(&mcp_file);
            cmd.args(["--permission-mode", "acceptEdits", "--allowedTools"]);
            cmd.args([
                &format!("mcp__{SERVER}"),
                "Skill",
                "Read",
                "Glob",
                "Grep",
                "WebSearch",
                "WebFetch",
                "Write",
                "Edit",
                "Bash",
                "PowerShell",
                "TodoWrite",
            ]);
            if let Some(d) = &data_dir {
                cmd.arg("--add-dir").arg(d);
            }
            if let Some(m) = model {
                cmd.arg("--model").arg(m);
            }
            if let Some(r) = &resume {
                cmd.arg("--resume").arg(r);
            }
        }
        "gemini" => {
            // Antigravity CLI: MCP sunucusu kullanıcı ayarına bir kez eklenir; izin sadece bu oturum için
            // ve sadece tuval araçlarına verilir (kullanıcının diğer MCP sunucularına değil).
            ensure_agy_server(&exe, &cfg)?;
            let settings = work.join("agy-settings.json");
            let rules = json!({"permissions": {"allow": [format!("mcp({SERVER}/*)")]}});
            std::fs::write(&settings, rules.to_string()).map_err(|e| e.to_string())?;
            // agy bir .exe: prompt argüman olarak güvenle geçer (Windows komut satırı sınırının altında kalsın).
            let p: String = prompt.chars().take(28_000).collect();
            cmd.arg("-p").arg(p);
            cmd.args(["--output-format", "stream-json", "--mode", "auto", "--settings"]);
            cmd.arg(&settings);
            if let Some(m) = model {
                cmd.arg("--model").arg(m);
            }
            if let Some(r) = &resume {
                cmd.arg("--conversation").arg(r);
            }
        }
        "codex" => {
            cmd.args(["exec", "--json", "--skip-git-repo-check", "-s", "workspace-write"]);
            if let Some(m) = model {
                cmd.arg("--model").arg(m);
            }
            let set = |k: &str, v: &str| format!("{k}={v}");
            for (k, v) in [
                ("approval_policy", "never".to_string()),
                (&format!("mcp_servers.{SERVER}.url"), mcp_url(&cfg)),
                (&format!("mcp_servers.{SERVER}.http_headers.Authorization"), format!("Bearer {}", cfg.token)),
                (&format!("mcp_servers.{SERVER}.http_headers.X-BC-Chat"), chat_id.to_string()),
                // approval_policy=never iken MCP araçları da reddedilir; tuval araçlarını açıkça onayla
                // (silme ve kredi harcayan üretim zaten tuvalde kullanıcı onayı ister).
                (&format!("mcp_servers.{SERVER}.default_tools_approval_mode"), "approve".to_string()),
            ] {
                cmd.arg("-c").arg(set(k, &v));
            }
            if let Some(r) = &resume {
                cmd.arg("resume").arg(r);
            }
            cmd.arg("-");
        }
        "openbot" => {
            // `resume` burada botun kimliğidir; sohbetin hafızasını OpenBot kendisi tutar.
            let bot = resume.as_deref().ok_or("Önce bir bot seç.")?;
            cmd.arg(crate::openbot::cli_path().ok_or("OpenBot kurulu değil.")?);
            cmd.args(["run", bot, "-", "--wait", "--timeout", "60m", "--json"]);
        }
        _ => return Err(format!("Bilinmeyen model sağlayıcısı: {provider}")),
    }
    cmd.current_dir(&work)
        .env("BRAINCANVAS_CHAT", chat_id)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    no_window(&mut cmd);

    if provider == "gemini" {
        cmd.stdin(Stdio::null());
    }
    let mut child = cmd.spawn().map_err(|e| format!("{provider} başlatılamadı: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let p = prompt.to_string();
        std::thread::spawn(move || {
            let _ = stdin.write_all(p.as_bytes());
        });
    }
    agents.running.lock().unwrap().insert(chat_id.to_string(), (child.id(), provider.to_string()));

    let stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let (app2, chat) = (app.clone(), chat_id.to_string());
    std::thread::spawn(move || {
        let err_handle = std::thread::spawn(move || {
            let mut s = String::new();
            if let Some(e) = stderr.as_mut() {
                let _ = e.read_to_string(&mut s);
            }
            s
        });
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if line.trim().is_empty() {
                    continue;
                }
                let _ = app2.emit("agent", json!({"chat": chat, "line": line}));
            }
        }
        let code = child.wait().ok().and_then(|s| s.code());
        let err = err_handle.join().unwrap_or_default();
        let tail: String = err.chars().rev().take(1500).collect::<Vec<_>>().into_iter().rev().collect();
        app2.state::<Agents>().running.lock().unwrap().remove(&chat);
        let _ = app2.emit("agent", json!({"chat": chat, "done": true, "code": code, "stderr": tail}));
    });
    Ok(())
}

/// Sürmekte olan yanıtı durdurur (işlem ağacıyla birlikte).
pub fn stop(app: &AppHandle, chat_id: &str) {
    let pid = app.state::<Agents>().running.lock().unwrap().get(chat_id).map(|(p, _)| *p);
    if let Some(pid) = pid {
        kill_tree(pid);
    }
}

/// İşlemi alt işlemleriyle birlikte kapatır.
pub fn kill_tree(pid: u32) {
    let mut cmd = if cfg!(windows) { Command::new("taskkill") } else { Command::new("kill") };
    if cfg!(windows) {
        cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
    } else {
        cmd.arg(pid.to_string());
    }
    no_window(&mut cmd);
    let _ = cmd.output();
}

/* ---------- Skill'ler ---------- */

#[derive(Serialize, Clone)]
pub struct Skill {
    pub name: String,
    pub description: String,
}

/// SKILL.md başındaki name/description alanlarını okur (çok satırlı açıklama dahil).
fn parse_front(text: &str) -> Option<(String, String)> {
    let mut lines = text.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    let mut name = String::new();
    let mut desc = String::new();
    let mut in_desc = false;
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        let indented = line.starts_with(' ') || line.starts_with('\t');
        if in_desc && indented {
            desc.push(' ');
            desc.push_str(line.trim());
            continue;
        }
        in_desc = false;
        if let Some(v) = line.strip_prefix("name:") {
            name = v.trim().trim_matches(['"', '\'']).to_string();
        } else if let Some(v) = line.strip_prefix("description:") {
            let v = v.trim();
            if v.is_empty() || v == ">" || v == "|" || v == ">-" || v == "|-" {
                in_desc = true;
            } else {
                desc = v.trim_matches(['"', '\'']).to_string();
            }
        }
    }
    let desc = desc.trim().to_string();
    (!name.is_empty()).then(|| (name, desc))
}

pub fn skills_in(dir: &Path) -> Vec<Skill> {
    let mut out = vec![];
    let Ok(entries) = std::fs::read_dir(dir) else { return out };
    for e in entries.flatten() {
        let md = e.path().join("SKILL.md");
        let Ok(text) = std::fs::read_to_string(&md) else { continue };
        let folder = e.file_name().to_string_lossy().to_string();
        let (name, description) = parse_front(&text).unwrap_or((folder, String::new()));
        let description: String = description.chars().take(220).collect();
        out.push(Skill { name, description });
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

pub fn list_skills() -> Vec<Skill> {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    skills_in(&Path::new(&home).join(".claude").join("skills"))
}

fn run_cli(exe: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null());
    no_window(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() { Ok(text) } else { Err(text.trim().to_string()) }
}

/// Bir botu (kullanıcı kapsamında) tuvalin MCP sunucusuna kaydeder. Varsa önce eskisini siler.
pub fn register(cfg: &McpConfig, provider: &str) -> Result<String, String> {
    let exe = which(exe_name(provider)).ok_or_else(|| format!("{} CLI bulunamadı", exe_name(provider)))?;
    let url = mcp_url(cfg);
    let auth = format!("Authorization: Bearer {}", cfg.token);
    match provider {
        "claude" => {
            let _ = run_cli(&exe, &["mcp", "remove", SERVER, "--scope", "user"]);
            run_cli(&exe, &["mcp", "add", "--scope", "user", "--transport", "http", SERVER, &url, "--header", &auth])
        }
        "gemini" => run_cli(&exe, &["mcp", "add", "--header", &auth, SERVER, &url]),
        "codex" => {
            // Codex anahtarı ortam değişkeninden okur.
            #[cfg(windows)]
            {
                let env = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
                    .create_subkey("Environment")
                    .map_err(|e| e.to_string())?
                    .0;
                env.set_value("BRAINCANVAS_TOKEN", &cfg.token).map_err(|e| e.to_string())?;
            }
            let _ = run_cli(&exe, &["mcp", "remove", SERVER]);
            run_cli(&exe, &["mcp", "add", SERVER, "--url", &url, "--bearer-token-env-var", "BRAINCANVAS_TOKEN"])
        }
        _ => Err("Bilinmeyen bot".into()),
    }
}

/// Dış botları (Claude Code, Codex, Gemini) tuvale bağlamak için hazır komutlar.
pub fn register_commands(cfg: &McpConfig) -> Value {
    let url = mcp_url(cfg);
    json!({
        "url": url,
        "token": cfg.token,
        "claude": format!("claude mcp add --scope user --transport http {SERVER} {url} --header \"Authorization: Bearer {}\"", cfg.token),
        "gemini": format!("agy mcp add --header \"Authorization: Bearer {}\" {SERVER} {url}", cfg.token),
        "codex": format!("codex mcp add {SERVER} --url {url} --bearer-token-env-var BRAINCANVAS_TOKEN"),
        "http": format!("POST {}/api/<araç>  (Authorization: Bearer <anahtar>)", url.trim_end_matches("/mcp")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn front_matter() {
        let t = "---\nname: toz-stili\ndescription: >\n  Siyah zemin,\n  beyaz toz.\n---\n# Başlık";
        let (n, d) = parse_front(t).unwrap();
        assert_eq!(n, "toz-stili");
        assert_eq!(d, "Siyah zemin, beyaz toz.");
        let t2 = "---\nname: \"a\"\ndescription: \"tek satır\"\n---";
        assert_eq!(parse_front(t2).unwrap().1, "tek satır");
    }
}
