//! Sağlayıcı bağlayıcıları: Kie AI, PoYo, WaveSpeed ve kullanıcının eklediği her API tek bir JSON tanımından çalışır.
//!
//! Hazır tanımlar `src/providers/*.json` içindedir (arayüzle ortak). Yeni bir API için uygulamanın ayar
//! klasöründeki `connectors/` içine aynı biçimde bir .json bırakmak yeter; derleme gerekmez.
//! Tanımda anahtarın kendisi değil, sadece hangi ortam değişkeninde durduğu yazar.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

/// Uygulamanın ortak para birimi: 1 kredi = 0,005 $ (Kie ve PoYo kredisiyle aynı).
pub const CREDIT_USD: f64 = 0.005;

const BUILTIN: [&str; 9] = [
    include_str!("../../src/providers/kie.json"),
    include_str!("../../src/providers/poyo.json"),
    include_str!("../../src/providers/higgsfield.json"),
    include_str!("../../src/providers/apipod.json"),
    include_str!("../../src/providers/atlas.json"),
    include_str!("../../src/providers/wavespeed.json"),
    include_str!("../../src/providers/segmind.json"),
    include_str!("../../src/providers/apipod-saver.json"),
    // Kendi modülüyle çalışır (eleven.rs); burada sadece anahtar adı ve ödeme sayfası için
    include_str!("../../src/providers/elevenlabs.json"),
];

#[derive(Deserialize, Clone, Debug)]
pub struct Manifest {
    pub provider: String,
    pub label: String,
    /// Kredi yükleme sayfası
    pub topup: Option<String>,
    pub protocol: Protocol,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Protocol {
    pub key_env: String,
    pub base: String,
    /// Sağlayıcının 1 biriminin (kredi ya da dolar) dolar karşılığı
    pub unit_usd: f64,
    /// Authorization başlığının ön eki ("Bearer", fal için "Key")
    #[serde(default = "bearer")]
    pub auth: String,
    /// Anahtarın gittiği başlık (Segmind: x-api-key)
    #[serde(default = "authorization")]
    pub auth_header: String,
    pub ok: Option<OkRule>,
    pub submit: Submit,
    pub status: Status,
    pub upload: Option<Upload>,
    pub balance: Option<Balance>,
}

fn bearer() -> String {
    "Bearer".into()
}
fn authorization() -> String {
    "Authorization".into()
}

#[derive(Deserialize, Clone, Debug)]
pub struct OkRule {
    pub path: String,
    pub value: Value,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Submit {
    /// {model}, {kind} (image/video/audio) ve {Kind} (Image/Video/Audio) yer tutucuları desteklenir
    pub path: String,
    /// "wrapped": {model, input} · "flat": girdi doğrudan gövde · "flat_model": girdi + model aynı düzeyde
    pub body: String,
    /// Görev numarasının yeri. Tam bir durum adresi de olabilir (fal: /status_url)
    pub id: String,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Status {
    pub path: String,
    pub state: String,
    pub done: Vec<String>,
    pub fail: Vec<String>,
    pub running: Vec<String>,
    pub error: String,
    /// İçinde JSON metni duran alan (Kie: resultJson)
    pub parse: Option<String>,
    /// Sonuç ayrı bir adresteyse onun yeri (fal: /response_url)
    pub result_url: Option<String>,
    /// Sonuç dosyalarının yerleri; * dizideki her öğe
    pub outputs: Vec<String>,
    pub cost: Option<String>,
    pub progress: Option<String>,
    pub seconds: Option<String>,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Upload {
    Multipart {
        url: String,
        file: String,
        name: Option<String>,
        #[serde(default)]
        extra: BTreeMap<String, String>,
        out: String,
    },
    /// Önce yükleme bileti alınır, dosya imzalı adrese PUT edilir
    Ticket {
        url: String,
        name: Option<String>,
        size: Option<String>,
        #[serde(rename = "type")]
        type_: Option<String>,
        put_url: String,
        put_headers: Option<String>,
        out: String,
    },
    /// Dosya base64 veri adresi olarak JSON dizisinde gider
    Dataurl { url: String, field: String, out: String },
}

#[derive(Deserialize, Clone, Debug)]
pub struct Balance {
    pub path: String,
    /// Bakiyenin yeri. Yoksa istek sadece anahtarın geçerliliğini sınar (401 = geçersiz)
    pub value: Option<String>,
}

pub fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(300))
            .build()
            .expect("HTTP istemcisi")
    })
}

/* ---------- Tanımları yükleme ---------- */

pub fn builtin() -> Vec<Manifest> {
    BUILTIN.iter().map(|s| serde_json::from_str(s).expect("hazır bağlayıcı")).collect()
}

pub fn connectors_dir(cfg_dir: &Path) -> PathBuf {
    cfg_dir.join("connectors")
}

#[derive(Serialize, Default)]
pub struct CustomConnectors {
    pub manifests: Vec<Value>,
    /// Okunamayan dosyalar ve nedenleri
    pub errors: Vec<String>,
}

/// Kullanıcının bağlayıcıları. Hatalı dosya uygulamayı durdurmaz, nedeni arayüzde görünür.
pub fn custom(cfg_dir: &Path) -> CustomConnectors {
    let mut out = CustomConnectors::default();
    let known = builtin();
    let Ok(rd) = std::fs::read_dir(connectors_dir(cfg_dir)) else { return out };
    let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "json")).collect();
    files.sort();
    for f in files {
        let name = f.file_name().unwrap_or_default().to_string_lossy().to_string();
        let parsed = std::fs::read_to_string(&f)
            .map_err(|e| e.to_string())
            .and_then(|s| serde_json::from_str::<Value>(s.trim_start_matches('\u{feff}')).map_err(|e| e.to_string()))
            .and_then(|v| {
                let m: Manifest = serde_json::from_value(v.clone()).map_err(|e| e.to_string())?;
                validate(&m, &known)?;
                Ok(v)
            });
        match parsed {
            Ok(v) => out.manifests.push(v),
            Err(e) => out.errors.push(format!("{name}: {e}")),
        }
    }
    out
}

/// Bağlayıcı dosyası başka bir servisin anahtarını kendi adresine yollayamasın.
fn validate(m: &Manifest, known: &[Manifest]) -> Result<(), String> {
    let p = &m.protocol;
    if !p.key_env.ends_with("_API_KEY") || !p.key_env.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
        return Err("key_env BÜYÜK_HARF olmalı ve _API_KEY ile bitmeli".into());
    }
    const RESERVED: [&str; 4] = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"];
    if RESERVED.contains(&p.key_env.as_str()) {
        return Err(format!("{} bağlayıcıda kullanılamaz; sağlayıcıya özel bir ad ver", p.key_env));
    }
    if known.iter().any(|k| k.provider == m.provider || k.protocol.key_env == p.key_env) {
        return Err("bu ad ya da anahtar hazır bir sağlayıcıya ait".into());
    }
    let mut urls = vec![p.base.clone()];
    match &p.upload {
        Some(Upload::Multipart { url, .. } | Upload::Ticket { url, .. } | Upload::Dataurl { url, .. }) => urls.push(url.clone()),
        None => {}
    }
    urls.extend(m.topup.clone());
    if urls.iter().any(|u| !u.starts_with("https://")) {
        return Err("adresler https:// ile başlamalı".into());
    }
    if !(p.unit_usd > 0.0) {
        return Err("unit_usd sıfırdan büyük olmalı".into());
    }
    Ok(())
}

pub fn all(cfg_dir: &Path) -> Vec<Manifest> {
    let mut v = builtin();
    v.extend(custom(cfg_dir).manifests.into_iter().filter_map(|m| serde_json::from_value(m).ok()));
    v
}

pub fn find(cfg_dir: &Path, id: &str) -> Result<Manifest, String> {
    all(cfg_dir).into_iter().find(|m| m.provider == id).ok_or_else(|| format!("Bilinmeyen sağlayıcı: {id}"))
}

/* ---------- Anahtar ---------- */

/// Önce Windows kullanıcı ortamı (uygulamada kaydedilen güncel anahtar), yoksa işlemin ortam değişkeni.
/// Sıra önemli: uygulamayı açan bot ya da terminal eski bir anahtarı ortamında taşıyor olabilir.
pub fn read_key(name: &str) -> Option<String> {
    let clean = |k: String| Some(k.trim().to_string()).filter(|k| !k.is_empty());
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        let saved = winreg::RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey("Environment")
            .ok()
            .and_then(|env| env.get_value::<String, _>(name).ok())
            .and_then(clean);
        if saved.is_some() {
            return saved;
        }
    }
    std::env::var(name).ok().and_then(clean)
}

/* ---------- JSON yolları ---------- */

/// "/data/files/*/url" gibi bir yoldaki tüm metinleri toplar.
pub fn collect(v: &Value, path: &str) -> Vec<String> {
    let mut cur = vec![v];
    for part in path.split('/').filter(|p| !p.is_empty()) {
        cur = cur
            .into_iter()
            .flat_map(|x| match (part, x) {
                ("*", Value::Array(a)) => a.iter().collect::<Vec<_>>(),
                (p, Value::Array(a)) => p.parse::<usize>().ok().and_then(|i| a.get(i)).into_iter().collect(),
                (p, Value::Object(o)) => o.get(p).into_iter().collect(),
                _ => vec![],
            })
            .collect();
    }
    cur.into_iter().filter_map(|x| x.as_str().map(String::from)).collect()
}

fn number(v: &Value, path: &Option<String>) -> Option<f64> {
    let x = path.as_deref()?.split('|').find_map(|p| v.pointer(p))?;
    x.as_f64().or_else(|| x.as_str().and_then(|s| s.parse().ok()))
}

/// "|" ile ayrılmış yollardan ilk dolu metin.
fn text(v: &Value, path: &str) -> String {
    path.split('|').filter_map(|p| v.pointer(p).and_then(Value::as_str)).find(|t| !t.is_empty()).unwrap_or("").to_string()
}

fn fill(path: &str, kind: &str) -> String {
    let cap = kind[..1].to_uppercase() + &kind[1..];
    path.replace("{kind}", kind).replace("{Kind}", &cap)
}

/* ---------- İstekler ---------- */

/// Hata kodlarını sade Türkçe mesaja çevirir.
pub fn error_text(label: &str, code: i64, msg: &str) -> String {
    let t = match code {
        401 | 403 => format!("{label} anahtarı geçersiz ya da eksik."),
        402 => format!("{label} kredisi yetersiz."),
        404 => format!("{label}: model ya da uç nokta bulunamadı."),
        408 => "Üretim çok uzun sürdü, zaman aşımı.".into(),
        400 | 422 => "Girdi geçersiz".into(),
        429 => "Çok fazla istek; biraz sonra tekrar dene.".into(),
        433 => format!("Bu IP adresinden istek kabul edilmiyor ({label} IP kısıtı)."),
        455 | 503 => format!("{label} şu an bakımda."),
        501 => "Üretim başarısız oldu.".into(),
        505 => "Bu özellik şu an kapalı.".into(),
        _ => format!("{label} hatası {code}"),
    };
    if msg.is_empty() { t } else { format!("{t} ({msg})") }
}

pub enum ReqError {
    /// Geçici (ağ, 429, 5xx): sorgulama bir sonraki turda sürer
    Temporary(String),
    /// Anahtarı sağlayıcı kabul etmiyor (401)
    BadKey(String),
    Final(String),
}

impl ReqError {
    pub fn msg(self) -> String {
        match self {
            ReqError::Temporary(m) | ReqError::BadKey(m) | ReqError::Final(m) => m,
        }
    }
}

impl Manifest {
    pub fn key(&self) -> Result<String, String> {
        read_key(&self.protocol.key_env).ok_or_else(|| format!("{} anahtarı bulunamadı ({}).", self.label, self.protocol.key_env))
    }

    fn url(&self, path: &str) -> Result<String, String> {
        if !path.starts_with("https://") {
            return Ok(format!("{}{}", self.protocol.base.trim_end_matches('/'), path));
        }
        // Cevaptan gelen tam adres: anahtar sadece sağlayıcının kendi alan adına gider.
        let host = |u: &str| u.trim_start_matches("https://").split(['/', '?', ':', '@']).next().unwrap_or("").to_lowercase();
        let root = |h: String| h.split('.').rev().take(2).map(String::from).collect::<Vec<_>>();
        if path.split('/').nth(2).unwrap_or("").contains('@') || root(host(path)) != root(host(&self.protocol.base)) {
            return Err(format!("{} beklenmeyen bir adres döndürdü", self.label));
        }
        Ok(path.to_string())
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<Value, ReqError> {
        let key = self.key().map_err(ReqError::Final)?;
        let resp = req
            .header(&self.protocol.auth_header, format!("{} {}", self.protocol.auth, key).trim())
            .send()
            .await
            .map_err(|e| ReqError::Temporary(format!("{} sağlayıcısına ulaşılamadı: {}", self.label, e.without_url())))?;
        let http = resp.status();
        let body: Value = match resp.json().await {
            Ok(b) => b,
            Err(_) if !http.is_success() => Value::Null,
            Err(e) => return Err(ReqError::Temporary(format!("{} cevabı okunamadı: {}", self.label, e.without_url()))),
        };
        let rule = self.protocol.ok.as_ref();
        let ok = http.is_success() && rule.is_none_or(|r| body.pointer(&r.path).is_none_or(|v| *v == r.value));
        if ok {
            return Ok(body);
        }
        let code = rule
            .and_then(|r| body.pointer(&r.path))
            .and_then(Value::as_i64)
            .filter(|c| *c != 200)
            .unwrap_or(http.as_u16() as i64);
        let msg = ["/msg", "/message", "/error/message", "/error", "/detail"].iter().map(|p| text(&body, p)).find(|m| !m.is_empty()).unwrap_or_default();
        let out = error_text(&self.label, code, &msg);
        Err(match code {
            401 => ReqError::BadKey(error_text(&self.label, 401, "")),
            429 | 500 | 502 | 503 | 504 => ReqError::Temporary(out),
            _ => ReqError::Final(out),
        })
    }

    /// Bakiye, dolar olarak.
    pub async fn balance_usd(&self) -> Result<Option<f64>, ReqError> {
        let Some(b) = &self.protocol.balance else { return Ok(None) };
        let req = client().get(self.url(&b.path).map_err(ReqError::Final)?).timeout(Duration::from_secs(20));
        if b.value.is_none() {
            return match self.send(req).await {
                Err(ReqError::BadKey(m)) => Err(ReqError::BadKey(m)),
                _ => Ok(None),
            };
        }
        let body = self.send(req).await?;
        number(&body, &b.value).map(|v| Some(v * self.protocol.unit_usd)).ok_or_else(|| ReqError::Final("Bakiye okunamadı".into()))
    }

    /// İşi gönderir, görev numarasını (ya da durum adresini) döner. Asla kendiliğinden yinelenmez: çift ücret olmasın.
    pub async fn submit(&self, kind: &str, model: &str, input: &Value) -> Result<String, String> {
        let s = &self.protocol.submit;
        let body = match s.body.as_str() {
            "flat" => input.clone(),
            "flat_model" => {
                let mut b = input.clone();
                b["model"] = json!(model);
                b
            }
            _ => json!({ "model": model, "input": input }),
        };
        let req = client().post(self.url(&fill(&s.path, kind).replace("{model}", model))?).json(&body);
        let resp = self.send(req).await.map_err(ReqError::msg)?;
        Some(text(&resp, &s.id)).filter(|t| !t.is_empty()).ok_or_else(|| "Görev numarası alınamadı".into())
    }

    pub async fn status(&self, kind: &str, task: &str) -> Result<TaskState, ReqError> {
        let s = &self.protocol.status;
        let path = if task.starts_with("https://") { task.to_string() } else { fill(&s.path, kind).replace("{id}", task) };
        let body = self.send(client().get(self.url(&path).map_err(ReqError::Final)?)).await?;
        let state = text(&body, &s.state);
        if s.fail.contains(&state) {
            let m = text(&body, &s.error);
            return Ok(TaskState::Failed(if m.is_empty() { "Üretim başarısız oldu.".into() } else { format!("Üretim başarısız: {m}") }));
        }
        if !s.done.contains(&state) {
            return Ok(TaskState::Running { generating: s.running.contains(&state), progress: number(&body, &s.progress) });
        }
        let mut sources = vec![body.clone()];
        if let Some(v) = s.parse.as_ref().and_then(|p| serde_json::from_str::<Value>(&text(&body, p)).ok()) {
            sources.push(v);
        }
        if let Some(u) = s.result_url.as_ref().map(|p| text(&body, p)).filter(|u| !u.is_empty()) {
            sources.push(self.send(client().get(self.url(&u).map_err(ReqError::Final)?)).await?);
        }
        let mut urls: Vec<String> = Vec::new();
        for u in s.outputs.iter().flat_map(|p| sources.iter().flat_map(move |v| collect(v, p))) {
            if u.starts_with("http") && !urls.contains(&u) {
                urls.push(u);
            }
        }
        Ok(TaskState::Done {
            urls,
            credits: number(&body, &s.cost).map(|c| c * self.protocol.unit_usd / CREDIT_USD),
            seconds: number(&body, &s.seconds),
        })
    }

    /// Yerel dosyayı sağlayıcının geçici alanına yükler, adresini döner.
    pub async fn upload(&self, bytes: Vec<u8>, name: &str, mime: &str) -> Result<String, String> {
        let up = self.protocol.upload.as_ref().ok_or_else(|| format!("{} yerel dosya kabul etmiyor.", self.label))?;
        let (resp, out) = match up {
            Upload::Multipart { url, file, name: name_field, extra, out } => {
                let part = reqwest::multipart::Part::bytes(bytes).file_name(name.to_string()).mime_str(mime).map_err(|e| e.to_string())?;
                let mut form = reqwest::multipart::Form::new().part(file.clone(), part);
                for (k, v) in extra {
                    form = form.text(k.clone(), v.clone());
                }
                if let Some(f) = name_field {
                    form = form.text(f.clone(), name.to_string());
                }
                (self.send(client().post(url).multipart(form)).await.map_err(|e| format!("Dosya yüklenemedi: {}", e.msg()))?, out)
            }
            Upload::Ticket { url, name: n, size, type_, put_url, put_headers, out } => {
                let mut body = json!({});
                if let Some(n) = n {
                    body[n.as_str()] = json!(name);
                }
                if let Some(s) = size {
                    body[s.as_str()] = json!(bytes.len());
                }
                if let Some(t) = type_ {
                    body[t.as_str()] = json!(mime);
                }
                let ticket = self.send(client().post(url).json(&body)).await.map_err(|e| format!("Dosya yüklenemedi: {}", e.msg()))?;
                // İmzalı adrese anahtar gönderilmez.
                let mut put = client().put(text(&ticket, put_url));
                match put_headers.as_ref().and_then(|p| ticket.pointer(p)).and_then(Value::as_object) {
                    Some(h) => {
                        for (k, v) in h {
                            put = put.header(k, v.as_str().unwrap_or(""));
                        }
                    }
                    None => put = put.header("Content-Type", mime),
                }
                let r = put.body(bytes).send().await.map_err(|e| format!("Dosya yüklenemedi: {}", e.without_url()))?;
                if !r.status().is_success() {
                    return Err(format!("Dosya yüklenemedi ({})", r.status()));
                }
                (ticket, out)
            }
            Upload::Dataurl { url, field, out } => {
                let data = format!("data:{mime};base64,{}", base64(&bytes));
                (self.send(client().post(url).json(&json!({ field.as_str(): [data] }))).await.map_err(|e| format!("Dosya yüklenemedi: {}", e.msg()))?, out)
            }
        };
        Some(text(&resp, out)).filter(|u| u.starts_with("http")).ok_or_else(|| "Yüklenen dosyanın adresi alınamadı".into())
    }
}

fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            out.push(if i <= c.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

pub enum TaskState {
    Running { generating: bool, progress: Option<f64> },
    Failed(String),
    Done { urls: Vec<String>, credits: Option<f64>, seconds: Option<f64> },
}

/* ---------- Canlı fiyatlar (anahtar gerekmez) ---------- */

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct LivePrices {
    pub at: String,
    /// "<sağlayıcı>:<model>:<kademe>" → dolar (Kie: "kie:<açıklama>")
    pub prices: HashMap<String, f64>,
    #[serde(default)]
    pub errors: Vec<String>,
}

async fn kie_prices() -> Result<HashMap<String, f64>, String> {
    let mut out = HashMap::new();
    let mut page = 1;
    loop {
        let body: Value = client()
            .post("https://api.kie.ai/client/v1/model-pricing/page")
            .timeout(Duration::from_secs(25))
            .json(&json!({ "pageNum": page, "pageSize": 100, "modelDescription": "", "interfaceType": "" }))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        for r in body.pointer("/data/records").and_then(Value::as_array).ok_or("Kie fiyat listesi okunamadı")? {
            if let (Some(d), Some(p)) = (r["modelDescription"].as_str(), number(r, &Some("/usdPrice".into())).filter(|p| *p > 0.0)) {
                out.insert(format!("kie:{}", d.trim()), p);
            }
        }
        let pages = body.pointer("/data/pages").and_then(Value::as_i64).unwrap_or(1);
        if page >= pages.min(30) {
            return Ok(out);
        }
        page += 1;
    }
}

async fn poyo_prices() -> Result<HashMap<String, f64>, String> {
    let body: Value = client()
        .get("https://poyo.ai/pricing.json")
        .timeout(Duration::from_secs(25))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let mut out = HashMap::new();
    for m in body["models"].as_array().ok_or("PoYo fiyat listesi okunamadı")? {
        for t in m["tiers"].as_array().into_iter().flatten() {
            let (Some(name), Some(usd)) = (t["name"].as_str(), t["usd"].as_f64().filter(|p| *p > 0.0)) else { continue };
            for api in t["apiModels"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                out.insert(format!("poyo:{api}:{name}"), usd);
            }
        }
    }
    Ok(out)
}

async fn page(url: &str) -> Result<String, String> {
    let r = client().get(url).timeout(Duration::from_secs(40)).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("{} ({url})", r.status()));
    }
    // Sayfaya gömülü veri kaçışlı tırnaklarla gelir.
    Ok(r.text().await.map_err(|e| e.to_string())?.replace("\\\"", "\""))
}

fn after<'a>(t: &'a str, needle: &str) -> Option<&'a str> {
    t.find(needle).map(|i| &t[i + needle.len()..])
}

fn leading_number(t: &str) -> Option<f64> {
    let end = t.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(t.len());
    t[..end].trim_end_matches('.').parse().ok().filter(|n| *n > 0.0)
}

/// Süslü parantezleri dengeli ilk JSON nesnesi.
fn object(t: &str) -> Option<Value> {
    let mut depth = 0;
    for (i, c) in t.char_indices().take(20_000) {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return serde_json::from_str(&t[..=i]).ok();
                }
            }
            _ => {}
        }
    }
    None
}

/// Higgsfield model sayfası: "480p: $0.1177; 720p: ..." standart fiyatı ve o anki indirimli en düşük fiyat.
fn parse_higgsfield(path: &str, html: &str) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    let Some(line) = after(html, "in USD per video second:").and_then(|t| t.split('<').next()) else { return out };
    for res in ["480p", "720p", "1080p", "4k"] {
        // İlk geçiş: "480p: $x" ya da "480p draft: $x"
        let found = [format!("{res}: $"), format!("{} : $", res), format!("{res} draft: $"), format!("{}: $", res.to_uppercase())]
            .iter()
            .find_map(|n| after(line, n).and_then(leading_number));
        if let Some(p) = found {
            out.insert(format!("higgsfield:{path}:{res}"), p);
        }
    }
    let base = out.get(&format!("higgsfield:{path}:480p")).copied();
    let now = after(html, "price:$R[").and_then(|t| after(t, "amount:\"")).and_then(leading_number);
    if let (Some(base), Some(now)) = (base, now) {
        // Yuvarlanmış tutardan indirim oranı (0,0824 / 0,1177 = %70)
        let factor = (now / base * 100.0).round() / 100.0;
        if (0.1..=1.0).contains(&factor) {
            out.values_mut().for_each(|p| *p = (*p * factor * 1e6).round() / 1e6);
        }
    }
    out
}

/// APIPod fiyat sayfası: her modelin taban fiyatı × çözünürlük katsayısı.
fn parse_apipod(html: &str) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for part in html.split("\"modelId\":\"").skip(1) {
        let Some((id, rest)) = part.split_once('"') else { continue };
        let Some(cfg) = after(rest, "\"pricingConfig\":").and_then(object) else { continue };
        let base = cfg["base_price"].as_f64().or(cfg["linear_dimensions"]["duration"].as_f64());
        let (Some(base), Some(res)) = (base, cfg["discrete_dimensions"]["resolution"].as_object()) else { continue };
        for (k, f) in res {
            if let Some(f) = f.as_f64().filter(|f| *f > 0.0 && base > 0.0) {
                out.entry(format!("apipod:{id}:{k}")).or_insert((base * f * 1e6).round() / 1e6);
            }
        }
    }
    out
}

/// Atlas model sayfası: "pricing":{..., "resolutions":[{resolution, video|image}]}.
fn parse_atlas(model: &str, html: &str) -> HashMap<String, f64> {
    let mut out = HashMap::new();
    for part in html.split("\"pricing\":").skip(1) {
        let Some(list) = object(part).and_then(|o| o["resolutions"].as_array().cloned()) else { continue };
        for r in list {
            let price = ["/video", "/image"].iter().find_map(|p| number(&r, &Some(p.to_string())).filter(|p| *p > 0.0));
            if let (Some(res), Some(p)) = (r["resolution"].as_str(), price) {
                out.insert(format!("atlas:{model}:{res}"), (p * 1e6).round() / 1e6);
            }
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

const HIGGSFIELD_PAGES: [&str; 3] = ["bytedance/seedance-2.5/text-to-video", "kling-video/v4.5-preview/text-to-video", "alibaba/wan-3.0/text-to-video"];
const ATLAS_PAGES: [&str; 4] =
    ["bytedance/seedance-2.5/text-to-video", "kwaivgi/kling-v4.5-preview/text-to-video", "alibaba/wan-3.0/text-to-video", "google/nano-banana-3/text-to-image"];

/// Birkaç sayfayı aynı anda okur. Bir sayfa bile okunamazsa hepsi hata sayılır: eski fiyatlar korunur.
async fn pages(urls: Vec<(String, String)>, parse: fn(&str, &str) -> HashMap<String, f64>) -> Result<HashMap<String, f64>, String> {
    let tasks: Vec<_> = urls.into_iter().map(|(m, u)| tokio::spawn(async move { page(&u).await.map(|h| (parse(&m, &h), m)) })).collect();
    let mut out = HashMap::new();
    for t in tasks {
        let (prices, m) = t.await.map_err(|e| e.to_string())??;
        if prices.is_empty() {
            return Err(format!("{m} fiyatı okunamadı"));
        }
        out.extend(prices);
    }
    Ok(out)
}

/// Fiyatları çeker ve ayar klasörüne yazar. Ulaşılamayan sağlayıcının eski fiyatları korunur.
/// `force` değilse ve kayıt 6 saatten yeniyse ağa çıkmaz.
pub async fn live_prices(cfg_dir: &Path, force: bool) -> LivePrices {
    let file = cfg_dir.join("prices.json");
    let mut cur: LivePrices = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let fresh = chrono::DateTime::parse_from_rfc3339(&cur.at).is_ok_and(|t| (chrono::Local::now().signed_duration_since(t)).num_hours() < 6);
    if fresh && !force {
        return cur;
    }
    let (kie, poyo, higgs, apipod, atlas) = tokio::join!(
        kie_prices(),
        poyo_prices(),
        pages(HIGGSFIELD_PAGES.map(|m| (m.to_string(), format!("https://open.higgsfield.ai/models/{m}/playground"))).to_vec(), parse_higgsfield),
        async { page("https://www.apipod.ai/pricing").await.map(|h| parse_apipod(&h)) },
        pages(ATLAS_PAGES.map(|m| (m.to_string(), format!("https://www.atlascloud.ai/models/{m}"))).to_vec(), parse_atlas),
    );
    cur.errors.clear();
    let mut any = false;
    for (prefix, r) in [("kie:", kie), ("poyo:", poyo), ("higgsfield:", higgs), ("apipod:", apipod), ("atlas:", atlas)] {
        match r {
            Ok(m) if !m.is_empty() => {
                any = true;
                cur.prices.retain(|k, _| !k.starts_with(prefix));
                cur.prices.extend(m);
            }
            Ok(_) => cur.errors.push(format!("{prefix} boş liste")),
            Err(e) => cur.errors.push(format!("{prefix} {e}")),
        }
    }
    if any {
        cur.at = chrono::Local::now().to_rfc3339();
    }
    let _ = std::fs::create_dir_all(cfg_dir);
    let _ = std::fs::write(&file, serde_json::to_string(&cur).unwrap_or_default());
    cur
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_connectors_parse() {
        let ids: Vec<String> = builtin().into_iter().map(|m| m.provider).collect();
        assert_eq!(ids, ["kie", "poyo", "higgsfield", "apipod", "atlas", "wavespeed", "segmind", "apipod-saver", "elevenlabs"]);
    }

    #[test]
    fn errors_are_turkish() {
        assert!(error_text("Kie AI", 402, "").contains("kredi"));
        assert!(error_text("PoYo AI", 422, "prompt is required").contains("prompt is required"));
    }

    #[test]
    fn base64_matches_standard() {
        assert_eq!(["", "f", "fo", "foo", "foob"].map(|t| base64(t.as_bytes())), ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg=="]);
    }

    #[test]
    fn price_pages_parse() {
        let h = parse_higgsfield("m", r#"<p>Rates in USD per video second: 480p draft: $0.049; 1080p: $0.197. Total</p>price:$R[202]={amount:"0.0343",currency"#);
        assert_eq!((h["higgsfield:m:480p"], h["higgsfield:m:1080p"]), (0.0343, 0.1379));
        let h = parse_higgsfield("m", "rates in USD per video second: 480p: $0.1; 720p: $0.2; 1080p: $0.6, 4K: $1.1. Total<");
        assert_eq!((h["higgsfield:m:4k"], h["higgsfield:m:1080p"]), (1.1, 0.6));
        let a = parse_apipod(r#""modelId":"x-t2v","a":1,"pricingConfig":{"linear_dimensions":{"duration":0.098},"discrete_dimensions":{"resolution":{"480p":1,"720p":2.25}}},"modelId":"y","pricingConfig":{"base_price":0.02}"#);
        assert_eq!((a["apipod:x-t2v:720p"], a.len()), (0.2205, 2));
        let t = parse_atlas("m", r#""pricing":{"video":"0"},"pricing":{"resolutions":[{"resolution":"480p","video":"0.13098"},{"resolution":"4k","video":"0"}]}"#);
        assert_eq!((t["atlas:m:480p"], t.len()), (0.13098, 1));
    }

    #[test]
    fn collect_walks_arrays() {
        let v = json!({"data": {"files": [{"u": "a"}, {"u": "b"}], "outputs": ["c"]}});
        assert_eq!(collect(&v, "/data/files/*/u"), ["a", "b"]);
        assert_eq!(collect(&v, "/data/outputs/*"), ["c"]);
        assert!(collect(&v, "/yok/*").is_empty());
    }

    #[test]
    fn key_only_goes_to_provider_host() {
        let m = &builtin()[0];
        assert!(m.url("https://queue.kie.ai/x").is_ok());
        assert!(m.url("https://kie.ai.evil.com/x").is_err());
        assert!(m.url("https://evil.com/kie.ai").is_err());
        assert!(m.url("https://kie.ai@evil.com/x").is_err());
    }

    #[test]
    fn connector_cannot_steal_keys() {
        let base = json!({"provider": "x", "label": "X", "protocol": {"key_env": "X_API_KEY", "base": "https://x.com", "unit_usd": 1,
            "submit": {"path": "/", "body": "flat", "id": "/id"}, "status": {"path": "/{id}"}}});
        let known = builtin();
        let check = |f: &dyn Fn(&mut Value)| {
            let mut v = base.clone();
            f(&mut v);
            validate(&serde_json::from_value(v).unwrap(), &known)
        };
        assert!(check(&|_| {}).is_ok());
        assert!(check(&|v| v["protocol"]["key_env"] = json!("KIE_API_KEY")).is_err());
        assert!(check(&|v| v["protocol"]["key_env"] = json!("OPENAI_API_KEY")).is_err());
        assert!(check(&|v| v["protocol"]["base"] = json!("http://x.com")).is_err());
    }

    /// Sahte sunucuyla uçtan uca: dosya yükle, işi gönder, durumu sor, sonucu ve maliyeti oku.
    #[test]
    fn full_flow_against_mock() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base = format!("http://127.0.0.1:{}", server.server_addr().to_ip().unwrap().port());
        let b = base.clone();
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::<(String, String, bool)>::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            for mut r in server.incoming_requests() {
                let mut raw = Vec::new();
                let _ = r.as_reader().read_to_end(&mut raw);
                let url = r.url().to_string();
                let auth = r.headers().iter().any(|h| h.field.equiv("Authorization"));
                seen.lock().unwrap().push((url.clone(), String::from_utf8_lossy(&raw).into_owned(), auth));
                let out = match url.as_str() {
                    "/api/v1/jobs/createTask" => json!({"code": 200, "data": {"taskId": "k1"}}),
                    "/api/v1/jobs/recordInfo?taskId=k1" => json!({"code": 200, "data": {"state": "success", "creditsConsumed": 63, "costTime": 9,
                        "resultJson": "{\"resultUrls\":[\"https://f/k.mp4\"]}"}}),
                    "/api/generate/submit" => json!({"code": 200, "data": {"task_id": "p1"}}),
                    "/api/generate/status/p1" => json!({"code": 200, "data": {"status": "finished", "credits_amount": 44, "files": [{"file_url": "https://f/p.mp4"}]}}),
                    "/api/v3/google/nano-banana-3/edit" => json!({"code": 200, "data": {"id": "w1"}}),
                    "/api/v3/predictions/w1/result" => json!({"code": 200, "data": {"status": "completed", "outputs": ["https://f/w.png"]}}),
                    "/api/v3/predictions/w2/result" => json!({"code": 200, "data": {"status": "failed", "error": "nsfw"}}),
                    "/up/kie" => json!({"code": 200, "data": {"downloadUrl": "https://f/up-k.png"}}),
                    "/up/poyo" => json!({"code": 200, "data": {"file_url": "https://f/up-p.png"}}),
                    "/up/ws" => json!({"code": 200, "data": {"download_url": "https://f/up-w.png", "upload": {"url": format!("{b}/put"), "headers": {"Content-Type": "image/png"}}}}),
                    "/put" => json!({}),
                    "/api/v3/balance" => json!({"code": 200, "data": {"balance": 12.5}}),
                    "/api/v1/chat/credit" => json!({"code": 401, "msg": "Unauthorized"}),
                    "/api/user/balance" => json!({"code": 402, "error": {"message": "low"}}),
                    "/kling-video/x" => json!({"status": "queued", "request_id": "h1"}),
                    "/requests/h1/status" => json!({"status": "completed", "video": {"url": "https://f/h.mp4"}}),
                    "/requests/h2/status" => json!({"status": "nsfw"}),
                    "/public/v1/balance" => json!({"available": {"value": "3.500000"}}),
                    "/up/hf" => json!({"public_url": "https://f/up-h.png", "upload_url": format!("{b}/put"), "upload_headers": {"Content-Type": "image/png"}}),
                    "/v1/videos/generations" => json!({"code": 200, "data": {"task_id": "a1"}}),
                    "/v1/videos/status/a1" => json!({"code": 200, "data": {"status": "completed", "result": ["https://f/a.mp4"], "usage": {"cost": 0.49}}}),
                    "/up/apipod" => json!({"url": "https://f/up-a.png"}),
                    "/api/v1/model/generateVideo" => json!({"code": 200, "data": {"id": "t1"}}),
                    "/api/v1/model/prediction/t1" => json!({"data": {"status": "completed", "outputs": ["https://f/t.mp4"]}}),
                    "/up/atlas" => json!({"data": {"download_url": "https://f/up-t.png"}}),
                    "/v2/seedance-2.5" => json!({"request_id": "s1", "status": "QUEUED"}),
                    "/v2/requests/s1/status" => json!({"status": "COMPLETED", "response_url": "/v2/requests/s1", "metrics": {"cost": 0.5}}),
                    "/v2/requests/s1" => json!({"status": "COMPLETED", "video": {"url": "https://f/s.mp4"}, "output": "https://f/s.mp4"}),
                    "/up/seg" => json!({"file_urls": ["https://f/up-s.png"]}),
                    _ => json!({"code": 404, "message": "yok"}),
                };
                let _ = r.respond(tiny_http::Response::from_string(out.to_string()));
            }
        });
        let mut ms = builtin();
        for (m, up) in ms.iter_mut().zip(["kie", "poyo", "hf", "apipod", "atlas", "ws", "seg", "apipod"]) {
            m.protocol.base = base.clone();
            m.protocol.key_env = "BRAINCANVAS_TEST_API_KEY".into();
            match m.protocol.upload.as_mut().unwrap() {
                Upload::Multipart { url, .. } | Upload::Ticket { url, .. } | Upload::Dataurl { url, .. } => *url = format!("{base}/up/{up}"),
            }
        }
        unsafe { std::env::set_var("BRAINCANVAS_TEST_API_KEY", "test") };
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let models = ["bytedance/seedance-2-5", "kling-4.5-preview", "kling-video/x", "seedance-2.5-t2v", "a/b", "google/nano-banana-3/edit", "seedance-2.5"];
            let want = [
                ("k1", "https://f/k.mp4", Some(63.0)),
                ("p1", "https://f/p.mp4", Some(44.0)),
                ("h1", "https://f/h.mp4", None),
                ("a1", "https://f/a.mp4", Some(98.0)),
                ("t1", "https://f/t.mp4", None),
                ("w1", "https://f/w.png", None),
                ("s1", "https://f/s.mp4", Some(100.0)),
            ];
            for ((m, model), (id, url, cost)) in ms.iter().zip(models).zip(want) {
                let t = m.submit("video", model, &json!({"prompt": "kedi"})).await.unwrap();
                assert_eq!(t, id);
                let Ok(TaskState::Done { urls, credits, .. }) = m.status("video", &t).await else { panic!("{} bitmedi", m.label) };
                assert_eq!((urls, credits), (vec![url.to_string()], cost));
                assert!(m.upload(b"png".to_vec(), "a.png", "image/png").await.unwrap().starts_with("https://f/up-"));
            }
            assert!(matches!(ms[5].status("video", "w2").await, Ok(TaskState::Failed(e)) if e.contains("nsfw")));
            assert!(matches!(ms[2].status("video", "h2").await, Ok(TaskState::Failed(_))));
            assert_eq!(ms[5].balance_usd().await.map_err(ReqError::msg).unwrap(), Some(12.5));
            assert!(matches!(ms[0].balance_usd().await, Err(ReqError::BadKey(_))));
            assert_eq!(ms[2].balance_usd().await.map_err(ReqError::msg).unwrap(), None);
            assert_eq!(ms[4].balance_usd().await.map_err(ReqError::msg).unwrap(), Some(3.5));
            assert!(ms[1].balance_usd().await.err().unwrap().msg().contains("kredisi yetersiz"));
        });
        let log = log.lock().unwrap();
        let body = |u: &str| log.iter().find(|x| x.0 == u).unwrap().clone();
        assert_eq!(body("/api/generate/submit").1, r#"{"input":{"prompt":"kedi"},"model":"kling-4.5-preview"}"#);
        assert_eq!(body("/api/v3/google/nano-banana-3/edit").1, r#"{"prompt":"kedi"}"#);
        assert_eq!(body("/v1/videos/generations").1, r#"{"model":"seedance-2.5-t2v","prompt":"kedi"}"#);
        assert_eq!(body("/up/seg").1, r#"{"data_urls":["data:image/png;base64,cG5n"]}"#);
        assert!(!body("/put").2, "imzalı adrese anahtar gitmemeli");
        assert!(body("/api/generate/submit").2);
    }

    /// Ağ gerekir: `cargo test -- --ignored`. Tablodaki her canlı fiyat anahtarı gerçek listede var mı?
    #[test]
    #[ignore]
    fn live_price_keys_exist() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let dir = std::env::temp_dir().join(format!("bc-price-{}", uuid::Uuid::new_v4()));
        let live = rt.block_on(live_prices(&dir, true));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(live.errors.is_empty(), "{:?}", live.errors);
        let mut missing = vec![];
        fn walk(v: &Value, live: &LivePrices, missing: &mut Vec<String>) {
            if let Some(l) = v.get("live").and_then(Value::as_object) {
                for (k, name) in l {
                    let name = name.as_str().unwrap();
                    match live.prices.get(name) {
                        None => missing.push(name.to_string()),
                        Some(p) => println!("{name} [{k}] tablo {} canlı {p}", v["usd"][k]),
                    }
                }
            }
            match v {
                Value::Object(o) => o.values().for_each(|x| walk(x, live, missing)),
                Value::Array(a) => a.iter().for_each(|x| walk(x, live, missing)),
                _ => {}
            }
        }
        for s in BUILTIN {
            walk(&serde_json::from_str(s).unwrap(), &live, &mut missing);
        }
        assert!(missing.is_empty(), "{missing:?}");
    }
}
