//! OpenBot köprüsü: OpenBot'un kendi komut satırıyla (openbot-cli) botları listeler, bota mesaj yollar ve
//! botun kalıcı talimatına tuvali nasıl kullanacağını ekler.
//!
//! OpenBot sadece ayarında "Local scripts" açık olan botları dışarıya gösterir.

use crate::agent::which;
use serde::Serialize;
use serde_json::Value;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const GUIDE: &str = include_str!("openbot_yonerge.md");
const START: &str = "<!-- BRAIN-CANVAS:BASLA (bu bölümü BRAIN CANVAS günceller) -->";
const END: &str = "<!-- BRAIN-CANVAS:BITIR -->";
const HEADING: &str = "## BRAIN CANVAS ile üretim";

/// OpenBot ile gelen openbot-cli.mjs dosyası.
pub fn cli_path() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("OPENBOT_CLI").map(PathBuf::from) {
        return p.is_file().then_some(p);
    }
    let rel = Path::new("resources").join("cli").join("openbot-cli.mjs");
    let mut roots = vec![];
    if let Some(l) = std::env::var_os("LOCALAPPDATA") {
        roots.push(PathBuf::from(l).join("Programs").join("OpenBot"));
    }
    if let Some(p) = std::env::var_os("ProgramFiles") {
        roots.push(PathBuf::from(p).join("OpenBot"));
    }
    roots.push(PathBuf::from("/Applications/OpenBot.app/Contents"));
    roots.into_iter().flat_map(|r| [r.join(&rel), r.join("Resources").join("cli").join("openbot-cli.mjs")]).find(|p| p.is_file())
}

/// bcanvas komutunun tam yolu (uygulamanın yanında durur).
pub fn bcanvas_path() -> String {
    std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|d| d.join(if cfg!(windows) { "bcanvas.exe" } else { "bcanvas" })))
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "bcanvas".into())
}

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// openbot-cli'ı --json ile çalıştırır.
fn run(args: &[&str], stdin: Option<&str>) -> Result<Value, String> {
    let cli = cli_path().ok_or("OpenBot kurulu değil.")?;
    let node = which("node").ok_or("Node.js bulunamadı (nodejs.org).")?;
    let mut cmd = Command::new(node);
    cmd.arg(cli).args(args).arg("--json").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Some(mut i) = child.stdin.take() {
        i.write_all(stdin.unwrap_or("").as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&out.stdout).map_err(|_| "OpenBot cevap vermedi.".to_string())?;
    if v["ok"] == true {
        return Ok(v);
    }
    Err(if v["exitCode"] == 5 {
        "OpenBot kapalı ya da hiçbir botta \"Local scripts\" açık değil.".into()
    } else {
        v["error"].as_str().unwrap_or("OpenBot hatası").to_string()
    })
}

#[derive(Serialize)]
pub struct Bot {
    pub id: String,
    pub name: String,
    /// Talimatında BRAIN CANVAS bölümü var mı
    pub connected: bool,
}

#[derive(Serialize)]
pub struct Status {
    pub found: bool,
    pub bots: Vec<Bot>,
    pub error: Option<String>,
    pub bcanvas: String,
}

fn instructions(id: &str) -> Result<String, String> {
    Ok(run(&["agent", "instructions", id], None)?.pointer("/instructions/text").and_then(Value::as_str).unwrap_or("").to_string())
}

/// Konuşulabilen botlar ve tuvale bağlı olup olmadıkları.
pub fn status() -> Status {
    let mut s = Status { found: cli_path().is_some(), bots: vec![], error: None, bcanvas: bcanvas_path() };
    if !s.found {
        return s;
    }
    match run(&["list"], None) {
        Ok(v) => {
            for a in v["agents"].as_array().into_iter().flatten() {
                let (Some(id), Some(name)) = (a["id"].as_str(), a["name"].as_str()) else { continue };
                let connected = instructions(id).is_ok_and(|t| t.contains(HEADING));
                s.bots.push(Bot { id: id.into(), name: name.into(), connected });
            }
        }
        Err(e) => s.error = Some(e),
    }
    s
}

/// Botun talimatına bizim bölümü ekler ya da günceller; geri kalanına dokunmaz.
fn merge(current: &str, block: &str) -> Result<String, String> {
    let ours = format!("{START}\n{}\n{END}", block.trim());
    match (current.find(START), current.find(END)) {
        (Some(a), Some(b)) if b > a => Ok(format!("{}{}{}", &current[..a], ours, &current[b + END.len()..])),
        (None, None) if current.contains(HEADING) => Err("Bu botun talimatında BRAIN CANVAS bölümü zaten var (elle eklenmiş).".into()),
        (None, None) => Ok(if current.trim().is_empty() { format!("{ours}\n") } else { format!("{}\n\n{ours}\n", current.trim_end()) }),
        _ => Err("Botun talimatındaki BRAIN CANVAS bölümü bozulmuş; elle düzelt.".into()),
    }
}

/// Botu tuvale bağlar. Eski talimat ayar klasörüne yedeklenir.
pub fn connect(id: &str, data_dir: &Path, cfg_dir: &Path) -> Result<String, String> {
    let list = run(&["list"], None)?;
    let name = list["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == id)
        .and_then(|a| a["name"].as_str())
        .ok_or("Bot bulunamadı")?
        .to_string();
    let current = instructions(id)?;
    let block = GUIDE
        .replace("{BCANVAS}", &bcanvas_path())
        .replace("{KLASOR}", &data_dir.display().to_string())
        .replace("{BOT}", &name.replace('"', "'"));
    let next = merge(&current, &block)?;
    if next != current {
        let dir = cfg_dir.join("openbot-yedek");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let safe: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
        std::fs::write(dir.join(format!("{safe}-{}.md", chrono::Local::now().format("%Y%m%d-%H%M%S"))), &current).map_err(|e| e.to_string())?;
        run(&["agent", "instructions", id, "--set", "-"], Some(&next))?;
    }
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_keeps_the_rest() {
        let a = merge("# Kurallar\n- kısa yaz\n", "## BRAIN CANVAS ile üretim\nv1").unwrap();
        assert!(a.starts_with("# Kurallar\n- kısa yaz\n\n<!-- BRAIN-CANVAS:BASLA"));
        let with_tail = format!("{a}\n## Son\nx\n");
        let b = merge(&with_tail, "## BRAIN CANVAS ile üretim\nv2").unwrap();
        assert!(b.contains("v2") && !b.contains("v1") && b.ends_with("## Son\nx\n"));
        assert_eq!(merge(&b, "## BRAIN CANVAS ile üretim\nv2").unwrap(), b);
        assert!(merge("## BRAIN CANVAS ile üretim\nelle", "x").is_err());
        assert!(merge(START, "x").is_err());
        assert!(GUIDE.starts_with(HEADING));
    }

    /// Kurulu OpenBot CLI'ı gerekir, OpenBot'un kendisine bağlanmaz (sahte sunucu): `cargo test openbot -- --ignored`
    #[test]
    #[ignore]
    fn cli_against_mock() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let dir = std::env::temp_dir().join(format!("bc-openbot-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("url"), format!("http://127.0.0.1:{}", server.server_addr().to_ip().unwrap().port())).unwrap();
        std::fs::write(dir.join("token"), "t").unwrap();
        unsafe { std::env::set_var("OPENBOT_AUTOMATION_DIR", &dir) };
        std::thread::spawn(move || {
            let mut text = "# Eski kural".to_string();
            for mut r in server.incoming_requests() {
                let mut body = String::new();
                let _ = r.as_reader().read_to_string(&mut body);
                let post = r.method().as_str() == "POST";
                let out = match r.url() {
                    "/v1/agents" => serde_json::json!([{"id": "a1", "name": "Tasarım Stüdyosu"}]),
                    "/v1/agents/a1/instructions" => {
                        if post {
                            text = serde_json::from_str::<Value>(&body).unwrap()["text"].as_str().unwrap().into();
                        }
                        serde_json::json!({"fileName": "AGENTS.md", "text": text})
                    }
                    "/v1/agents/a1/messages" => serde_json::json!({"messageId": "m", "deliveries": [{"id": "d", "recipientAgentId": "a1", "status": "queued"}]}),
                    _ => serde_json::json!({"id": "d", "status": "completed", "answer": format!("aldım: {}", text.len())}),
                };
                let _ = r.respond(tiny_http::Response::from_string(out.to_string()));
            }
        });
        let s = status();
        assert_eq!((s.bots.len(), s.bots[0].connected, s.error), (1, false, None));
        assert_eq!(connect("a1", Path::new("D:\\Veri"), &dir).unwrap(), "Tasarım Stüdyosu");
        let t = instructions("a1").unwrap();
        assert!(t.starts_with("# Eski kural") && t.contains("--ajan \"Tasarım Stüdyosu\"") && t.contains("D:\\Veri\\Kütüphane") && !t.contains("{BOT}"));
        assert!(status().bots[0].connected);
        connect("a1", Path::new("D:\\Veri"), &dir).unwrap();
        assert_eq!(instructions("a1").unwrap(), t);
        let v = run(&["run", "a1", "-", "--wait"], Some("selam ğüş")).unwrap();
        assert!(v["answer"].as_str().unwrap().starts_with("aldım"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
