//! Markaların komut satırı araçları: kurulu mu, hesap bağlı mı, kur, giriş penceresini aç.
//! Hazır liste `src/providers/clis.json`; kullanıcı kendi CLI'ını da ekleyebilir (ayar dosyasında durur).
//! Ayrıca ajan CLI'larının model listesi ve tek seferlik metin sorusu (LLM kartı) burada.

use crate::agent::{no_window, which, Agents};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const CATALOG: &str = include_str!("../../src/providers/clis.json");

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct Cli {
    pub id: String,
    pub label: String,
    /// "ajan" | "uretim" | "ozel"
    pub group: String,
    pub exe: String,
    #[serde(default)]
    pub npm: Option<String>,
    #[serde(default)]
    pub winget: Option<String>,
    pub login: String,
    /// Giriş yapılmış mı diye çalıştırılan komut; boşsa bilinmez
    #[serde(default)]
    pub status: Vec<String>,
}

#[derive(Serialize)]
pub struct CliState {
    #[serde(flatten)]
    pub cli: Cli,
    pub found: bool,
    /// None: bilinmiyor
    pub connected: Option<bool>,
}

pub fn catalog() -> Vec<Cli> {
    serde_json::from_str(CATALOG).expect("clis.json")
}

/// Komutu süre sınırıyla çalıştırır (giriş bekleyip takılan CLI listeyi dondurmasın).
fn output(exe: &Path, args: &[String], limit: Duration) -> Option<(bool, String)> {
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut cmd);
    let mut child = cmd.spawn().ok()?;
    let (mut o, mut e) = (child.stdout.take()?, child.stderr.take()?);
    let read = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = o.read_to_string(&mut s);
        s
    });
    let read_err = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = e.read_to_string(&mut s);
        s
    });
    let t = Instant::now();
    loop {
        match child.try_wait().ok()? {
            Some(st) => return Some((st.success(), format!("{}{}", read.join().ok()?, read_err.join().ok()?))),
            None if t.elapsed() > limit => {
                crate::agent::kill_tree(child.id());
                return None;
            }
            None => std::thread::sleep(Duration::from_millis(60)),
        }
    }
}

/// Durum komutunun çıktısından giriş yapılmış mı.
fn says_connected(ok: bool, text: &str) -> bool {
    let t: String = text.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    let no = ["not set", "not logged", "not signed", "not authenticated", "no credential", "no api key", "logged out", "unauthenticated", "please log", "please sign", "\"loggedin\": false", "\"logged_in\": false", "\"authenticated\": false"];
    ok && !no.iter().any(|n| t.contains(n))
}

/// Bütün CLI'ların durumu; hepsi aynı anda sorulur.
pub fn states(custom: Vec<Cli>) -> Vec<CliState> {
    let hs: Vec<_> = catalog()
        .into_iter()
        .chain(custom)
        .map(|c| {
            std::thread::spawn(move || {
                let exe = which(&c.exe);
                let connected = match &exe {
                    Some(e) if !c.status.is_empty() => output(e, &c.status, Duration::from_secs(20)).map(|(ok, t)| says_connected(ok, &t)),
                    _ => None,
                };
                CliState { found: exe.is_some(), connected, cli: c }
            })
        })
        .collect();
    hs.into_iter().filter_map(|h| h.join().ok()).collect()
}

/// Kullanıcının eklediği CLI. Komutlar bir pencerede çalışır; kabuk karakteri kabul edilmez.
pub fn custom(label: &str, exe: &str, login: &str) -> Result<Cli, String> {
    let (label, exe, login) = (label.trim(), exe.trim(), login.trim());
    let word = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    if label.is_empty() || !word(exe) {
        return Err("Ad ve komut gerekli (komut tek kelime, ör. runway).".into());
    }
    let login = if login.is_empty() { format!("{exe} login") } else { login.to_string() };
    if login.split(' ').next() != Some(exe) || !safe(&login) {
        return Err("Giriş komutu aynı araçla başlamalı (ör. runway auth login).".into());
    }
    let id = format!("ozel-{}", exe.to_lowercase());
    Ok(Cli { id, label: label.chars().take(40).collect(), group: "ozel".into(), exe: exe.into(), npm: None, winget: None, login, status: vec![] })
}

fn safe(s: &str) -> bool {
    s.chars().all(|c| c.is_ascii_alphanumeric() || " -_.@/".contains(c))
}

/// Giriş komutunu kullanıcının göreceği yeni bir pencerede açar; girişi kullanıcı yapar.
pub fn open_login(c: &Cli) -> Result<(), String> {
    if which(&c.exe).is_none() {
        return Err(format!("{} kurulu değil.", c.label));
    }
    if !safe(&c.login) {
        return Err("Geçersiz giriş komutu".into());
    }
    let mut cmd;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd = Command::new("cmd");
        cmd.args(["/k", &c.login]).creation_flags(0x0000_0010); // yeni konsol penceresi
    }
    #[cfg(target_os = "macos")]
    {
        cmd = Command::new("osascript");
        cmd.args(["-e", &format!("tell application \"Terminal\" to do script \"{}\"", c.login), "-e", "tell application \"Terminal\" to activate"]);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        cmd = Command::new("x-terminal-emulator");
        cmd.args(["-e", &c.login]);
    }
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

pub fn install(c: &Cli) -> Result<String, String> {
    let (exe, args): (&str, Vec<&str>) = match (&c.npm, &c.winget) {
        (Some(p), _) => ("npm", vec!["install", "-g", p]),
        (_, Some(p)) => ("winget", vec!["install", "-e", "--id", p, "--accept-source-agreements", "--accept-package-agreements"]),
        _ => return Err("Bu aracın kurulumu tanımlı değil.".into()),
    };
    let path = which(exe).ok_or_else(|| if exe == "npm" { "Node.js (npm) kurulu değil: nodejs.org".to_string() } else { "winget bulunamadı".to_string() })?;
    let mut cmd = Command::new(path);
    cmd.args(&args).stdin(Stdio::null());
    no_window(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let lines: Vec<&str> = text.lines().collect();
    let tail = lines[lines.len().saturating_sub(6)..].join("\n");
    if out.status.success() { Ok(tail) } else { Err(tail) }
}

/* ---------- Ajan modelleri ---------- */

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Model {
    pub id: String,
    pub label: String,
}

fn model(id: &str, label: &str) -> Model {
    Model { id: id.into(), label: label.into() }
}

fn parse_codex(text: &str) -> Vec<Model> {
    let v: Value = serde_json::from_str(text.trim()).unwrap_or(Value::Null);
    v["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["visibility"] == "list")
        .filter_map(|m| Some(model(m["slug"].as_str()?, m["display_name"].as_str().unwrap_or(m["slug"].as_str()?))))
        .collect()
}

fn parse_agy(text: &str) -> Vec<Model> {
    text.lines().filter_map(|l| l.split_once('\t')).filter(|(id, _)| id.starts_with("gemini-") && !id.contains("orchestrator")).map(|(id, l)| model(id.trim(), l.trim())).collect()
}

/// En ucuz model başta. Sağlayıcıların küçük model aileleri: Haiku, Luna, Hydrogen.
fn cheapest_first(mut list: Vec<Model>, small: &str) -> Vec<Model> {
    let rank = |m: &Model| {
        let id = m.id.to_lowercase();
        (!id.contains(small), !(id.ends_with("-low") || !id.contains(small)))
    };
    if let Some(i) = (0..list.len()).min_by_key(|&i| rank(&list[i])) {
        let m = list.remove(i);
        list.insert(0, m);
    }
    list
}

/// Sağlayıcının modelleri, en ucuzu başta. Liste okunamazsa boş döner (CLI kendi varsayılanını kullanır).
pub fn models(provider: &str) -> Vec<Model> {
    let ask = |exe: &str, a: &[&str]| {
        let a: Vec<String> = a.iter().map(|s| s.to_string()).collect();
        which(exe).and_then(|e| output(&e, &a, Duration::from_secs(25))).filter(|(ok, _)| *ok).map(|(_, t)| t).unwrap_or_default()
    };
    match provider {
        // Takma adlar her zaman ailenin en yeni sürümüne gider.
        "claude" => vec![model("haiku", "Haiku"), model("sonnet", "Sonnet"), model("opus", "Opus")],
        "codex" => cheapest_first(parse_codex(&ask("codex", &["debug", "models"])), "luna"),
        "gemini" => cheapest_first(parse_agy(&ask("agy", &["models"])), "hydrogen"),
        _ => vec![],
    }
}

/* ---------- LLM kartı: tek seferlik soru ---------- */

/// Seçilen modele sorar, yazılı cevabı döner. Dosya değiştirme ve komut çalıştırma yetkisi verilmez.
pub fn ask(agents: &Agents, card: &str, provider: &str, model: Option<&str>, prompt: &str, images: &[std::path::PathBuf]) -> Result<String, String> {
    let exe_name = crate::agent::exe_name(provider);
    let exe = which(exe_name).ok_or_else(|| format!("{exe_name} kurulu değil (Ayarlar → CLI'lar)."))?;
    let work = std::env::temp_dir().join("brain-canvas-llm");
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let mut cmd = Command::new(&exe);
    let mut text = prompt.to_string();
    match provider {
        "claude" => {
            cmd.args(["-p", "--output-format", "text", "--strict-mcp-config", "--allowedTools", "Read", "--disallowedTools", "Bash,PowerShell,Write,Edit"]);
            if !images.is_empty() {
                text.push_str("\n\nÖnce şu görselleri Read aracıyla aç:");
                for i in images {
                    text.push_str(&format!("\n{}", i.display()));
                    if let Some(d) = i.parent() {
                        cmd.arg("--add-dir").arg(d);
                    }
                }
            }
        }
        "codex" => {
            cmd.args(["exec", "--skip-git-repo-check", "-s", "read-only", "--color", "never"]);
            for i in images {
                cmd.arg(format!("--image={}", i.display()));
            }
        }
        "gemini" => {
            if !images.is_empty() {
                return Err("Gemini kartı şimdilik görsel okumuyor. Claude ya da ChatGPT seç.".into());
            }
            cmd.args(["--output-format", "text"]);
        }
        _ => return Err("Bilinmeyen model".into()),
    }
    if let Some(m) = model.filter(|m| !m.is_empty()) {
        cmd.arg("--model").arg(m);
    }
    match provider {
        "codex" => {
            cmd.arg("-");
        }
        "gemini" => {
            cmd.arg("-p").arg(text.chars().take(28_000).collect::<String>());
        }
        _ => {}
    }
    cmd.current_dir(&work).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("{exe_name} başlatılamadı: {e}"))?;
    let mut stdin = child.stdin.take();
    if provider != "gemini" {
        if let Some(i) = stdin.as_mut() {
            i.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        }
    }
    drop(stdin);
    agents.track(card, child.id(), provider);
    let out = child.wait_with_output();
    agents.untrack(card);
    let out = out.map_err(|e| e.to_string())?;
    let answer = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if out.status.success() && !answer.is_empty() {
        return Ok(answer);
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let last: Vec<&str> = err.lines().chain(answer.lines()).filter(|l| !l.trim().is_empty()).collect();
    Err(if last.is_empty() { "Cevap gelmedi.".into() } else { last[last.len().saturating_sub(3)..].join("\n") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_is_valid() {
        for c in catalog() {
            assert!(c.npm.is_some() != c.winget.is_some(), "{}", c.id);
            assert!(safe(&c.login) && c.login.starts_with(&c.exe), "{}", c.id);
        }
    }

    #[test]
    fn connection_text() {
        assert!(says_connected(true, "{\n  \"logged_in\": true }"));
        assert!(!says_connected(true, "{ \"logged_in\":  false }"));
        assert!(!says_connected(true, "API key:    not set — run `wavespeed login`"));
        assert!(!says_connected(false, "ok"));
        assert!(says_connected(true, "sk-abc (keyring)"));
    }

    #[test]
    fn custom_cli_rejects_shell() {
        assert_eq!(custom("Runway", "runway", "").unwrap().login, "runway login");
        assert!(custom("X", "x", "x login & del *").is_err());
        assert!(custom("X", "x y", "").is_err());
        assert!(custom("X", "x", "curl kotu").is_err());
    }

    #[test]
    fn cheapest_is_first() {
        let c = parse_codex(r#"{"models":[{"slug":"gpt-6.3-astra","display_name":"A","visibility":"list"},{"slug":"gpt-6-luna","display_name":"L","visibility":"list"},{"slug":"gpt-5.6-luna","display_name":"L5","visibility":"list"},{"slug":"gizli","visibility":"hide"}]}"#);
        assert_eq!(c.len(), 3);
        assert_eq!(cheapest_first(c, "luna")[0].id, "gpt-6-luna");
        let g = parse_agy("Fetching\ngemini-4-neon-low\tNeon\ngemini-4-hydrogen-high\tH\ngemini-4-hydrogen-low\tHL\nclaude-x\tC\n");
        assert_eq!(cheapest_first(g, "hydrogen")[0].id, "gemini-4-hydrogen-low");
        assert!(cheapest_first(vec![], "x").is_empty());
    }

    /// Kurulu CLI'lara gerçekten sorar (abonelikten çok küçük bir kullanım): `cargo test clis -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_clis() {
        for s in states(vec![]) {
            println!("{:12} kurulu={} bağlı={:?}", s.cli.id, s.found, s.connected);
        }
        let agents = Agents::default();
        for p in ["claude", "codex", "gemini"] {
            let m = models(p);
            println!("{p}: {:?} (+{})", m.first(), m.len().saturating_sub(1));
            println!("  cevap: {:?}", ask(&agents, "t", p, m.first().map(|m| m.id.as_str()), "Sadece şu kelimeyi yaz: tamam", &[]));
        }
    }
}
