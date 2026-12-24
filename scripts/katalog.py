"""Sağlayıcı belgelerinden `src/providers/catalog.json` dosyasını üretir (menüdeki "Daha fazla gör" modelleri).

Kullanım: python scripts/katalog.py <veri-klasörü>
Veri klasörü: atlas/ poyo/ kie/ apipod/ (şema dosyaları), atlas-models.json, atlas-pricing.json,
kie-pricing.json, poyo-pricing.json, apipod-pricing.html. Anahtar gerekmez, hepsi herkese açık belgeler.
"""
import collections, itertools, json, os, re, sys
import yaml

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(__file__), "..", "src", "providers")


class Loader(getattr(yaml, "CSafeLoader", yaml.SafeLoader)):
    """YAML 1.2 kuralları: "16:9" sayı, "off" boolean sayılmaz."""


Loader.yaml_implicit_resolvers = {k: [r for r in v if r[0].split(":")[-1] not in ("int", "float", "bool", "timestamp")] for k, v in Loader.yaml_implicit_resolvers.items()}
Loader.add_implicit_resolver("tag:yaml.org,2002:int", re.compile(r"^[-+]?(0|[1-9][0-9]*)$"), list("-+0123456789"))
Loader.add_implicit_resolver("tag:yaml.org,2002:float", re.compile(r"^[-+]?[0-9]*\.[0-9]+([eE][-+]?[0-9]+)?$"), list("-+.0123456789"))
Loader.add_implicit_resolver("tag:yaml.org,2002:bool", re.compile(r"^(true|false|True|False)$"), list("tfTF"))
norm = lambda s: re.sub(r"[^a-z0-9]", "", str(s).lower())
load = lambda p: json.load(open(p, encoding="utf-8-sig"))


def deref(d, s, n=0):
    while isinstance(s, dict) and "$ref" in s and n < 9:
        c = d
        for p in s["$ref"].split("/")[1:]:
            c = c[p]
        s, n = c, n + 1
    if isinstance(s, dict):
        for k in ("allOf", "oneOf", "anyOf"):
            if k in s and not s.get("properties") and not s.get("enum"):
                parts = [deref(d, x, n + 1) for x in s[k]]
                parts = [p for p in parts if isinstance(p, dict) and p.get("type") != "null"]
                if not parts:
                    continue
                if k == "allOf":
                    m = {**s, "properties": {}, "required": list(s.get("required") or [])}
                    for p in parts:
                        m["properties"].update(p.get("properties") or {})
                        m["required"] += p.get("required") or []
                        m = {**p, **m}
                    if not m["properties"]:
                        del m["properties"]
                    return m
                return {**parts[0], **{a: b for a, b in s.items() if a != k}}
    return s


def body(d):
    for path, ops in (d.get("paths") or {}).items():
        op = ops.get("post")
        for c in (((op or {}).get("requestBody") or {}).get("content") or {}).values():
            return path, op, deref(d, c.get("schema") or {})
    return None, None, None


# ---------- alanların anlamı ----------
IMG = re.compile(r"(^|_)(images?|frames?|photo|picture|portrait)(_|$)|^input_urls$|^image", re.I)
NOT_IMG = re.compile(r"size|num|max|count|format|mask|background|search|resolution|rate|strength|weight|quality|per_|duration|_id|setting|type|style|return", re.I)
VID = re.compile(r"video|clip", re.I)
AUD = re.compile(r"audio|(^|_)(sound|song|music)_url|upload_url", re.I)
SKIP = re.compile(r"call_?back|webhook|safety|nsfw|sync_mode|base64|moderation|storage|user_id|^model$|watermark|enable_sync|request_id|metadata|return_last_frame|^n$|num_images|num_samples|^count$|max_images|batch|seed", re.I)
CORE = ["aspect_ratio", "ratio", "size", "image_size", "resolution", "quality", "duration", "mode", "voice", "voice_id", "speed", "generate_audio", "sound", "audio", "output_format", "style"]
LABEL = {"aspect_ratio": "Oran", "ratio": "Oran", "size": "Boyut", "image_size": "Boyut", "resolution": "Çözünürlük", "quality": "Kalite", "duration": "Süre", "mode": "Mod", "voice": "Ses", "voice_id": "Ses", "speed": "Hız",
         "generate_audio": "Sesli", "sound": "Sesli", "audio": "Sesli", "output_format": "Biçim", "style": "Stil", "negative_prompt": "İstemediğin", "language_code": "Dil", "instrumental": "Sözsüz", "title": "Başlık", "lyrics": "Sözler"}
# Video/ses alanı sanılmaması gereken adlar ("video_length", "audio_setting"...)
NOT_MEDIA = re.compile(r"generate|enable|return|keep|num|count|length|duration|format|setting|mode|type|weight|align|language|tag|switch|quality|task|fps|size|(^|_)ids?$|event|effect|volume", re.I)
MEDIA_STR = lambda p: p.get("type") in ("string", None, "array")


def source(d, props, req, rx, other, forced):
    """Bağlı video ya da sesin gideceği alan: önce zorunlu olan, sonra "reference" olmayan."""
    c = [k for k, p in props.items() if rx.search(k) and not other.search(k) and not NOT_MEDIA.search(k) and MEDIA_STR(p) and not p.get("enum")
         and not (p.get("type") == "array" and deref(d, p.get("items") or {}).get("type") == "object")]
    if not c:
        return None
    k = min(c, key=lambda k: (k not in req, "ref" in k, c.index(k)))
    p = props[k]
    r = {"field": k, "max": 1}
    if p.get("type") == "array":
        r = {"field": k, "array": True, "max": min(int(p.get("maxItems") or 0) or 3, 10)}
    if k in req or forced:
        r["required"] = True
    return r


def pick_default(key, opts):
    want = {"aspect_ratio": ["16:9", "auto", "1:1"], "ratio": ["16:9", "auto"], "size": ["auto", "16:9", "1:1"], "image_size": ["auto", "16:9", "landscape_16_9"],
            "resolution": ["720p", "768p", "1k", "1080p"], "duration": ["5", "5s", "6"], "quality": ["medium", "standard", "720p"]}.get(key, [])
    low = {str(o).lower(): o for o in opts}
    return next((low[w] for w in want if w in low), opts[0])


def fields(d, inp, name, out):
    """Şemadan: prompt alanı, görsel girişi, ayarlar ve bağlanamayan zorunlu girdiler."""
    props = {k: deref(d, v) or {} for k, v in (inp.get("properties") or {}).items()}
    req = set(inp.get("required") or [])
    r = {"promptField": None, "params": [], "needs": None}
    for k in ("prompt", "text", "user_prompt", "input", "gpt_description_prompt", "motion_prompt"):
        if props.get(k, {}).get("type") == "string" and not props[k].get("enum"):
            r["promptField"] = k
            r["promptRequired"] = k in req
            break
    imgs = {k: p for k, p in props.items() if IMG.search(k) and not NOT_IMG.search(k) and not VID.search(k) and MEDIA_STR(p) and not p.get("enum")
            and not (p.get("type") == "array" and deref(d, p.get("items") or {}).get("type") == "object")}
    singles = [k for k, p in imgs.items() if p.get("type") != "array"]
    arrays = [k for k, p in imgs.items() if p.get("type") == "array"]
    last = next((k for k in singles if re.search(r"last|end|tail", k)), None)
    first = next((k for k in singles if k != last and not re.search(r"ref|product|person|face|style", k)), None)
    cap = lambda k: min(int(imgs[k].get("maxItems") or 0) or 4, 16)
    if out == "video":
        r["video"] = source(d, props, req, VID, AUD, bool(re.search(r"video-to|v2v|video-?edit|extend|motion|object-swap|lip-?sync|videoedit|modify|animate|transformation|video-upscale", name)))
        r["audio"] = source(d, props, req, AUD, VID, bool(re.search(r"avatar|audio-to|speech-to|from-audio|omnihuman|lip-?sync", name)))
    wants = bool(re.search(r"image-to|i2v|img2|edit|remix|upscal|remove-background|transition|keyframe|reframe|avatar|omnihuman|character", name)) and not re.search(r"text-to", name)
    if (r.get("video") or {}).get("required"):
        # Kaynak video varken görsel sadece hareket aktarma ve değiştirme modellerinde şart.
        wants = bool(re.search(r"motion|animate|swap", name))
    if first and last:
        r["images"] = {"mode": "frames", "field": first, "lastField": last, "max": 2, "required": first in req or wants}
        if last in req:
            r["images"]["min"] = 2
        ref = next((k for k in arrays if "ref" in k), None)
        if ref:
            r["images"].update(refField=ref, max=max(3, cap(ref)))
    elif arrays:
        k = next((a for a in arrays if a in req), None) or next((a for a in arrays if "ref" not in a), arrays[0])
        r["images"] = {"mode": "list", "field": k, "array": True, "max": cap(k), "required": k in req or wants or bool(re.search(r"reference-to|r2v", name))}
    elif singles:
        k = first or singles[0]
        r["images"] = {"mode": "list", "field": k, "max": 1, "required": k in req or wants}
    if "images" in r and not r["images"]["required"]:
        del r["images"]["required"]
    if "images" in r and int(imgs[r["images"]["field"]].get("minItems") or 0) > 1:
        r["images"]["min"] = int(imgs[r["images"]["field"]]["minItems"])
    used = {r["promptField"]} | {v for k, v in (r.get("images") or {}).items() if k in ("field", "lastField", "refField")} | {r[k]["field"] for k in ("video", "audio") if r.get(k)}
    # Görsel ve ses kartları video/ses girdisi göndermiyor; video kartı gönderiyor.
    if out == "video":
        if re.search(r"draft-to|draft-complete", name):
            r["needs"] = "taslak görevi"
    elif any(VID.search(k) and MEDIA_STR(props[k]) and not props[k].get("enum") for k in req) or (re.search(r"video-to|v2v|video-?edit|extend|motion|object-swap|lip-?sync|draft-to|videoedit|modify|animate|transformation|video-upscale", name) and any(VID.search(k) for k in props)):
        r["needs"] = "kaynak video"
    elif any(AUD.search(k) and props[k].get("type") in ("string", "array") and not props[k].get("enum") for k in req) or re.search(r"avatar|audio-to|speech-to|from-audio|omnihuman|isolation|separation|transcri|cover|add-vocals|add-instrumental|vocal-remov|stem|dubbing", name):
        r["needs"] = "kaynak ses"
    for k, p in props.items():
        if k in used:
            continue
        must, dv = k in req, p.get("default")
        if SKIP.search(k) and not must:
            continue
        t = p.get("type")
        if isinstance(t, list):
            t = next((x for x in t if x != "null"), "string")
        enum = [e for e in (p.get("enum") or ([p["const"]] if "const" in p else [])) if isinstance(e, (str, int, float)) and not isinstance(e, bool)]
        label = LABEL.get(k) or k.replace("_", " ").capitalize()
        if k == "duration":
            # -1 "süreyi sen seç" demek: maliyet hesaplanamaz, sunulmaz.
            real = [e for e in enum if not (isinstance(e, (int, float)) and e < 1)]
            if enum and not real and not must:
                continue
            enum = real
        q = None
        if k == "model":
            continue
        if enum:
            if dv not in enum:
                if not must and k not in CORE:
                    continue
                dv = pick_default(k, enum)
            q = {"key": k, "label": label, "type": "select", "options": enum[:60], "default": dv}
        elif t == "boolean":
            if dv is None and not must and k not in CORE:
                continue
            q = {"key": k, "label": label, "type": "toggle", "default": bool(dv)}
        elif t in ("integer", "number"):
            lo, hi = p.get("minimum"), p.get("maximum")
            if k == "duration":
                lo = max(1, lo or 1)
                dv = dv if isinstance(dv, (int, float)) and dv >= lo else min(max(5, lo), hi or 5)
            if not isinstance(dv, (int, float)) or isinstance(dv, bool):
                if not must:
                    continue
                dv = lo if lo is not None else 1
            q = {"key": k, "label": label, "type": "number", "default": dv, **({"min": lo} if lo is not None else {}), **({"max": hi} if hi is not None else {}), **({"step": 0.05} if t == "number" and (hi or 9) <= 4 else {})}
        elif t == "string":
            if k == "negative_prompt" or k == "lyrics" or k == "title" or (must and isinstance(dv, str)) or (k in ("voice", "voice_id") and must) or k in ("aspect_ratio", "size", "resolution") and isinstance(dv, str):
                q = {"key": k, "label": label, "type": "text", "default": dv if isinstance(dv, str) else ""}
            elif must and not r["needs"]:
                r["needs"] = "özel ayar"
            if q and must:
                q["required"] = True
        elif must and not r["needs"]:
            r["needs"] = "özel ayar"
        if q:
            r["params"].append((must, q))
    rank = lambda x: (CORE.index(x[1]["key"]) if x[1]["key"] in CORE else 50)
    ps = sorted(r["params"], key=rank)
    keep = [x for x in ps if x[0] or x[1]["key"] in CORE] + [x for x in ps if not x[0] and x[1]["key"] not in CORE][:3]
    r["params"] = [q for _, q in sorted(keep, key=rank)]
    if any(q["key"] in ("lyrics", "title") for q in r["params"]):
        r["params"] = [{**q} for q in r["params"]]
    if out in ("image", "video") and not r["promptField"] and "images" not in r and not r.get("video") and not r["needs"]:
        r["needs"] = "özel ayar"
    return r


# ---------- fiyat ----------
def words(s):
    return set(re.findall(r"[a-z0-9.:]+", str(s).lower()))


def says(tier, key, opt):
    w, o = words(tier), str(opt).lower()
    if key == "duration":
        return any(re.fullmatch(rf"{re.escape(o.rstrip('s'))}(\.0)?s(ec)?", x) for x in w) or bool(re.search(rf"(^|\W){re.escape(o.rstrip('s'))}(\.0)?\s*s(ec|\W|$)", tier.lower()))
    if isinstance(opt, bool):
        t = tier.lower()
        off = bool(re.search(r"(no|without|w/o)[ -](native )?audio|audio off|silent", t))
        on = "audio" in t and not off
        return (on and opt) or (off and not opt)
    return o in w or norm(o) in {norm(x) for x in w} and len(norm(o)) > 1


UNIT = [(r"sec", "second"), (r"1k char|1000 char|1,000 char|1k characters", "1kchar"), (r"image|gen|request|video|call|upscale|model|req|run", "image")]


def unit_of(u):
    u = str(u).lower()
    if re.search(r"token|megapixel|minute|/min|2 images", u):
        return None
    return next((v for k, v in UNIT if re.search(k, u)), None)


def table(tiers, params, dur=True, video=False):
    """tiers: [(ad, dolar, birim)] → Price. Aynı ayara birden çok satır uyuyorsa en pahalısı alınır."""
    tiers = [(n, float(p), unit_of(u)) for n, p, u in tiers if p not in (None, "")]
    tiers = [t for t in tiers if t[2] and t[1] > 0]
    # Bağlanan görsel başına ek ücret satırı, işin fiyatı değildir.
    tiers = [t for t in tiers if not re.search(r"input image|image input", t[0].lower())]
    if not tiers:
        return None
    per = collections.Counter(t[2] for t in tiers).most_common(1)[0][0]
    tiers = [t for t in tiers if t[2] == per]
    withv = [t for t in tiers if re.search(r"(?<!no )(?<!without )(with )?video input|with video|input video", t[0].lower())]
    plain = withv if video else [t for t in tiers if t not in withv]
    tiers = plain or tiers
    keys = {}
    for p in params:
        opts = p.get("options") or ([True, False] if p["type"] == "toggle" and re.search("audio|sound", p["key"]) else None)
        if not opts or p["key"] in ("aspect_ratio", "ratio", "output_format", "voice", "voice_id", "fps", "language_code"):
            continue
        if per == "second" and p["key"] == "duration" and len({t[1] for t in tiers}) == 1:
            continue
        if any(says(t[0], p["key"], o) for t in tiers for o in opts):
            keys[p["key"]] = opts
    if len(list(itertools.product(*keys.values()))) > 160:
        keys = {k: v for k, v in keys.items() if k in ("resolution", "quality", "duration")}
    usd = {}
    for combo in itertools.product(*keys.values()) if keys else [()]:
        ok = []
        for t in tiers:
            good = True
            for (k, opts), v in zip(keys.items(), combo):
                said = [o for o in opts if says(t[0], k, o)]
                if said and v not in said:
                    good = False
            if good:
                ok.append((sum(says(t[0], k, v) for (k, _), v in zip(keys.items(), combo)), t[1]))
        if ok:
            top = max(o[0] for o in ok)
            usd["|".join(("true" if v else "false") if isinstance(v, bool) else str(v) for v in combo) or "*"] = max(p for s, p in ok if s == top)
    if per == "second" and dur and not any(p["key"] == "duration" for p in params):
        return None
    return {"per": per, "by": list(keys), "usd": usd} if usd else None


def finish(price, params, start=None):
    if price:
        return price
    return {"per": "image", "by": [], "usd": {}, "unknown": True, **({"from": start} if start else {})}


# ---------- sağlayıcılar ----------
def known(pv):
    m = load(f"{OUT}/{pv}.json")
    out = set()
    for x in (m.get("models") or []) + list((m.get("offers") or {}).values()):
        out |= {x.get(k) for k in ("model", "imageModel", "refModel")}
    return out


def pretty(i):
    s = re.sub(r"[/_-]+", " ", i)
    return " ".join(w if re.search(r"\d", w) and len(w) < 4 else w[:1].upper() + w[1:] for w in s.split())


CARD = {"image": "imageGen", "video": "videoGen", "audio": "voiceGen"}
models, stat, lost = [], collections.Counter(), collections.defaultdict(list)
SEEN = set()


def add(pv, mid, label, vendor, out, d, inp, tiers=None, price=None, start=None, order=0):
    if mid in KNOWN[pv] or (pv, mid) in SEEN or not out:
        return
    SEEN.add((pv, mid))
    # "Google - Nano Banana" → "Nano Banana", "Wan - 2.2 Text to Video" → "Wan 2.2 Text to Video"
    brand, _, rest = label.partition(" - ")
    if rest and len(brand) < 16:
        label = rest if brand in ("Google", "Bytedance", "ByteDance") or norm(brand) in norm(rest) else f"{brand} {rest}"
    # Sürüm farkı adda görünsün: "VEO 3.1" + veo3.1-lite → "VEO 3.1 Lite"
    for w in ("lite", "fast", "quality", "pro", "turbo", "mini", "flash", "max", "vip", "saver", "draft"):
        if re.search(rf"(^|[^a-z]){w}([^a-z]|$)", mid.lower()) and w not in label.lower():
            label += " " + (w.upper() if w == "vip" else w.capitalize())
    f = fields(d, inp, f"{mid} {label}".lower().replace(" ", "-"), out)
    key = f"{pv}:{mid}"
    if key in SPECIAL:
        f["needs"] = "özel ayar"
    if key in IMAGE_MUST and f.get("images"):
        f["images"]["required"] = True
    for q in f["params"]:
        q["default"] = DEFAULTS.get(key, {}).get(q["key"], q["default"])
    src = [f[k] for k in ("video", "audio") if (f.get(k) or {}).get("required")]
    opt = {"dur": not src, "video": bool((f.get("video") or {}).get("required"))}
    pr = finish(price(f["params"], **opt) if price else table(tiers or [], f["params"], **opt), f["params"], start)
    if src and pr["per"] == "second":
        # Tutar kaynağın süresine bağlı: sadece saniye fiyatı gösterilir, üretmeden önce onay istenir.
        pr["bySource"] = True
    m = {"id": f"{pv}:{mid}", "p": pv, "label": label, "vendor": vendor, "card": CARD[out], "output": out, "model": mid, "promptField": f["promptField"], "caps": [], "params": f["params"], "price": pr}
    if f.get("promptRequired"):
        m["promptRequired"] = True
    if f.get("images"):
        m["images"] = f["images"]
        m["caps"].append("frames" if f["images"]["mode"] == "frames" else "reference")
    for k in ("video", "audio"):
        if f.get(k):
            m[k] = f[k]
            m["caps"].append(k + "In")
    if f["needs"]:
        m["needs"] = f["needs"]
    stat[pv, out, "belirsiz" if pr.get("unknown") else "fiyatlı"] += 1
    if f["needs"]:
        stat[pv, "bağlanamıyor", f["needs"]] += 1
    if pr.get("unknown"):
        lost[pv].append(mid)
    models.append((order, m))


# Şemada yazmayan koşullar (doğrulamada takılanlar).
SPECIAL = {"poyo:generate-lyrics", "poyo:generate-music", "atlas:minimax/music-3.0", "atlas:kwaivgi/kling-v4.0/custom-voice"}
IMAGE_MUST = {"poyo:vidu-q4"}
DEFAULTS = {"poyo:qwen-image-2.1": {"size": "1:1"}}

KNOWN = {p: known(p) for p in ("kie", "poyo", "apipod", "atlas")}


def kie():
    rows = [r for r in load(SRC + "/kie-pricing.json") if r["interfaceType"] in ("image", "video", "music", "audio")]
    from urllib.parse import unquote
    anchor = lambda r: norm(unquote((re.search(r"model=([^&]+)", r.get("anchor") or "") or [0, ""])[1]))
    for f in sorted(os.listdir(SRC + "/kie")):
        t = open(f"{SRC}/kie/{f}", encoding="utf-8").read()
        m = re.search(r"`{3,}ya?ml.*?\n(.*?)\n`{3,}", t, re.S)
        if not m or "/jobs/createTask" not in t:
            continue
        d = yaml.load(m.group(1), Loader)
        path, op, s = body(d)
        if path != "/api/v1/jobs/createTask":
            continue
        tag = (op.get("tags") or [""])[0]
        out = "image" if "/Image" in tag else "video" if "/Video" in tag else "audio" if "/Music" in tag else None
        props = s.get("properties") or {}
        ids = deref(d, props.get("model") or {})
        ids = ids.get("enum") or [ids.get("default") or ids.get("const") or ids.get("example")]
        title = re.sub(r"\s+", " ", (re.search(r"^# (.+)$", t, re.M) or [0, f[:-3]])[1]).strip()
        if re.search(r"moderation|identification|subject-detection|transcribe", f):
            continue
        for mid in filter(None, ids):
            n = norm(mid)
            hit = [r for r in rows if anchor(r) == n]
            if not hit:
                # "bytedance/seedance-2-5, 1080p no video" ya da "kling 4.0, image-to-video, 1080P"
                hit = [r for r in rows if norm(r["modelDescription"].split(",")[0]) == n]
            if not hit:
                hit = [r for r in rows if n and n.endswith(norm(",".join(r["modelDescription"].split(",")[:2]))) and len(norm(r["modelDescription"].split(",")[0])) > 5]
            add("kie", mid, title if len(ids) == 1 else pretty(mid.split("/")[-1]), hit[0]["provider"] if hit else tag.split("/")[-1], out, d, deref(d, props.get("input") or {}),
                [(r["modelDescription"], r["usdPrice"], r["creditUnit"]) for r in hit])


def poyo():
    P = load(SRC + "/poyo-pricing.json")["models"]
    for f in sorted(os.listdir(SRC + "/poyo")):
        d = load(f"{SRC}/poyo/{f}")
        path, op, s = body(d)
        if path != "/api/generate/submit":
            continue
        out = "image" if f.startswith("image-") else "video" if f.startswith("video-") else "audio" if f.startswith("music-") else None
        props = s.get("properties") or {}
        ids = deref(d, props.get("model") or {})
        ids = ids.get("enum") or [ids.get("default") or ids.get("const") or ids.get("example")]
        for mid in filter(None, ids):
            rows = [(m, t) for m in P for t in m["tiers"] if mid in (t.get("apiModels") or m["apiModels"])]
            if rows and rows[0][0]["category"] in ("chat", "d3"):
                continue
            title = re.sub(r"^PoYo AI - | API$", "", d["info"]["title"]).strip()
            title = re.sub(r" API$", "", title)
            same = len(ids) == 1
            label = title if same else rows[0][0]["name"] if rows and len(rows[0][0]["apiModels"]) == 1 else pretty(mid)
            add("poyo", mid, label, rows[0][0]["provider"] if rows else title.split()[0], out, d, deref(d, props.get("input") or {}), [(t["name"], t.get("usd"), t.get("unit")) for _, t in rows])


def apipod():
    h = open(SRC + "/apipod-pricing.html", encoding="utf-8").read().replace('\\"', '"')
    D, info = json.JSONDecoder(), {}
    for m in re.finditer(r'\{"modelId":"', h):
        try:
            o = D.raw_decode(h, m.start())[0]
        except ValueError:
            continue
        if o.get("pricingConfig"):
            info.setdefault(o["modelId"], o)
    for f in sorted(os.listdir(SRC + "/apipod")):
        d = yaml.load(open(f"{SRC}/apipod/{f}", encoding="utf-8"), Loader)
        path, op, s = body(d)
        out = {"/v1/videos/generations": "video", "/v1/images/generations": "image"}.get(path)
        if not out:
            continue
        props = s.get("properties") or {}
        ids = deref(d, props.get("model") or {})
        ids = ids.get("enum") or [ids.get("const") or ids.get("default") or ids.get("example")]
        for mid in filter(None, ids):
            o = info.get(mid) or {}

            def price(params, o=o, dur=True, video=False):
                c = o.get("pricingConfig") or {}
                lin = c.get("linear_dimensions") or {}
                base, per = c.get("base_price") or lin.get("request_count"), "image"
                if not base and lin.get("duration"):
                    base, per = lin["duration"], "second"
                if not base or c.get("estimate"):
                    return None
                if per == "second" and dur and not any(p["key"] == "duration" for p in params):
                    return None
                dims = {}
                for k, v in (c.get("discrete_dimensions") or {}).items():
                    p = next((p for p in params if p["key"] == k and p.get("options")), None)
                    if p and any(str(x) in v for x in p["options"]):
                        dims[k] = v
                if "resolution" in dims and dims.get("quality") == dims["resolution"]:
                    del dims["quality"]
                usd = {}
                for combo in itertools.product(*dims.values()) if dims else [()]:
                    x = base
                    for k, v in zip(dims, combo):
                        x *= dims[k][v]
                    usd["|".join(combo) or "*"] = round(x, 6)
                r = {"per": per, "by": list(dims), "usd": usd}
                if lin.get("image_count"):
                    r["perInputImage"] = lin["image_count"]
                return r

            add("apipod", mid, o.get("displayName") or re.sub(r" API$", "", d["info"]["title"]), o.get("providerName") or "APIPod", out, d, s, price=price)


def atlas():
    pages = load(SRC + "/atlas-pricing.json")
    for m in load(SRC + "/atlas-models.json")["data"]:
        out = {"Image": "image", "Video": "video", "Audio": "audio"}.get(m["type"])
        f = m["model"].replace("/", "__")
        try:
            d = load(f"{SRC}/atlas/{f}.json")
        except (OSError, ValueError):
            continue
        path, op, s = body(d)
        if not out or path != f"/api/v1/model/generate{m['type']}":
            continue
        pg, act = pages.get(f + ".html") or {}, (m.get("price") or {}).get("actual") or {}
        base = float(act.get("base_price") or 0) or None
        rs = [(r.get("resolution"), r.get("video") or r.get("image")) for r in pg.get("resolutions") or []]
        rs = [(a, b) for a, b in rs if a and b]

        def price(params, **opt):
            if rs:
                return table([(a, b, "/sec" if out == "video" else "/image") for a, b in rs], params, **opt)
            # Tek fiyat ve birimi belli: kesin. Ayara göre değişebilecekse belirsiz bırakılır.
            u = act.get("unit")
            varies = any(p["key"] in ("resolution", "quality", "generate_audio", "sound") and (p.get("options") or p["type"] == "toggle") for p in params)
            return table([("", base, u)], params, **opt) if base and u and not varies else None

        add("atlas", m["model"], m["displayName"], m["organization"].title(), out, d, s, price=price, start=base, order=-int(m.get("priority") or 0) / 1e6)


if __name__ == "__main__":
    kie(), poyo(), apipod(), atlas()
    models.sort(key=lambda x: (["kie", "poyo", "apipod", "atlas"].index(x[1]["p"]), x[0], x[1]["label"].lower()))
    out = [m for _, m in models]
    ids = [m["id"] for m in out]
    assert len(ids) == len(set(ids))
    with open(f"{OUT}/catalog.json", "w", encoding="utf-8", newline="\n") as fh:
        fh.write("[\n" + ",\n".join(json.dumps(m, ensure_ascii=False, separators=(",", ":")) for m in out) + "\n]\n")
    print(len(out), "model,", os.path.getsize(f"{OUT}/catalog.json") // 1024, "KB")
    for k, v in sorted(stat.items(), key=str):
        print(" ", *k, v)
    for k, v in lost.items():
        print(k, "fiyatı belirsiz:", v[:40])
