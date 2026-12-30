import { type ModelProvider, pickModel, useModels } from "./models";
import { ArrowUp, History, Plus, Square, Trash2, X, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CARD_ICONS } from "../cards/CardShell";
import { isCardKind, type CardData } from "../cards/cardTypes";
import { loadLibrary, useLibrary } from "../library/library";
import { useCanvas } from "../store/canvasStore";
import { ChromeStar } from "../ui/ChromeDefs";
import {
  currentChat,
  deleteChat,
  newChat,
  PROVIDERS,
  selectChat,
  sendMessage,
  chatWith,
  pickedBot,
  refreshOpenBot,
  setBot,
  setProvider,
  stopChat,
  toggleAgent,
  useAgent,
  type Msg,
  type Provider,
} from "./agentStore";
import "./chat.css";

const SUGGESTIONS = [
  "Seçili görselden 3 varyasyon üret",
  "Bu prompt'u daha sinematik yap",
  "Karakter kağıdı şablonunu kur",
];

/** Çok basit biçim: ``` kod blokları, **kalın**, `kod`. */
function Rich({ text }: { text: string }) {
  const blocks = text.split(/```[\w-]*\n?/);
  return (
    <>
      {blocks.map((b, i) =>
        i % 2 === 1 ? (
          <pre key={i} className="chat-code">
            {b.replace(/\n$/, "")}
          </pre>
        ) : (
          <span key={i}>{inline(b)}</span>
        ),
      )}
    </>
  );
}

function inline(s: string): ReactNode[] {
  return s.split(/(\*\*[^*]+\*\*|`[^`\n]+`)/g).map((p, i) =>
    p.startsWith("**") && p.endsWith("**") ? (
      <b key={i}>{p.slice(2, -2)}</b>
    ) : p.startsWith("`") && p.endsWith("`") ? (
      <code key={i}>{p.slice(1, -1)}</code>
    ) : (
      p
    ),
  );
}

function Message({ m }: { m: Msg }) {
  if (m.role === "tool")
    return (
      <div className="chat-tool">
        <ChromeStar size={10} />
        {m.text}
      </div>
    );
  if (m.role === "error") return <div className="chat-error">{m.text}</div>;
  if (m.role === "user")
    return (
      <div className="chat-user-wrap">
        {m.ctx && (
          <div className="chat-ctx-sent">
            {m.ctx.slice(0, 4).join(" · ")}
            {m.ctx.length > 4 ? ` +${m.ctx.length - 4}` : ""}
          </div>
        )}
        <div className={`chat-user ${m.queued ? "is-queued" : ""}`}>{m.text}</div>
        {m.queued && <div className="chat-queued">Sırada · bu tur bitince gider</div>}
      </div>
    );
  return (
    <div className="chat-assistant">
      <Rich text={m.text} />
    </div>
  );
}

/** Giriş kutusunun üstünde: seçili kartlar bağlam çipi olarak (× ile çıkarılır). */
function ContextChips() {
  // Seçici yeni nesneler döndürmesin (her çizimde yeni dizi = sonsuz döngü): önce düğümler, sonra useMemo.
  const nodes = useCanvas((s) => s.nodes);
  const selected = useMemo(
    () =>
      nodes
        .filter((n) => n.selected && n.type !== "stroke")
        .map((n) => ({ id: n.id, type: n.type ?? "", title: (n.data as CardData).title ?? (n.data as { text?: string }).text?.slice(0, 18) ?? n.type ?? "" })),
    [nodes],
  );
  const excluded = useAgent((s) => s.excluded);
  const live = selected.filter((n) => !excluded.includes(n.id));
  if (!live.length) return null;
  return (
    <div className="chat-chips">
      {live.slice(0, 6).map((n) => {
        const Icon = isCardKind(n.type) ? CARD_ICONS[n.type] : null;
        return (
          <span key={n.id} className="chat-chip">
            {Icon && <Icon size={11} />}
            <span className="chat-chip-label">{n.title}</span>
            <button onClick={() => useAgent.setState((s) => ({ excluded: [...s.excluded, n.id] }))} title="Bağlamdan çıkar">
              <X size={10} />
            </button>
          </span>
        );
      })}
      {live.length > 6 && <span className="chat-chip">+{live.length - 6}</span>}
    </div>
  );
}

function SkillMenu({ query, active, onPick }: { query: string; active: number; onPick: (name: string) => void }) {
  const skills = useLibrary((s) => s.skills);
  const list = useMemo(() => {
    const q = query.toLocaleLowerCase("tr");
    return skills.filter((s) => s.name.toLocaleLowerCase("tr").includes(q) || s.description.toLocaleLowerCase("tr").includes(q)).slice(0, 8);
  }, [skills, query]);
  if (!list.length) return <div className="skill-menu chrome-panel"><div className="skill-empty">Skill bulunamadı</div></div>;
  return (
    <div className="skill-menu chrome-panel">
      {list.map((s, i) => (
        <button key={s.name} className={`skill-item ${i === active % list.length ? "is-active" : ""}`} onMouseDown={(e) => (e.preventDefault(), onPick(s.name))}>
          <span className="skill-name">/{s.name}</span>
          <span className="skill-desc">{s.description}</span>
        </button>
      ))}
    </div>
  );
}

export function skillMatches(query: string) {
  const q = query.toLocaleLowerCase("tr");
  return useLibrary
    .getState()
    .skills.filter((s) => s.name.toLocaleLowerCase("tr").includes(q) || s.description.toLocaleLowerCase("tr").includes(q))
    .slice(0, 8);
}

function Composer({ busy }: { busy: boolean }) {
  const draft = useAgent((s) => s.draft);
  const [text, setText] = useState("");
  const [skillIdx, setSkillIdx] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const skillQuery = /^\/([\w:.-]*)$/.exec(text)?.[1];

  useEffect(() => {
    if (draft == null) return;
    setText(draft);
    useAgent.setState({ draft: null });
    window.setTimeout(() => ref.current?.focus(), 30);
  }, [draft]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text]);

  const send = () => {
    if (!text.trim()) return;
    void sendMessage(text);
    setText("");
  };

  return (
    <div className="chat-composer">
      {skillQuery !== undefined && (
        <SkillMenu
          query={skillQuery}
          active={skillIdx}
          onPick={(n) => {
            setText(`/${n} `);
            ref.current?.focus();
          }}
        />
      )}
      <ContextChips />
      <div className="chat-input-row">
        <textarea
          ref={ref}
          className="chat-input"
          rows={1}
          placeholder="Tuvale ne yapalım?  ( / skill )"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSkillIdx(0);
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (skillQuery !== undefined) {
              const list = skillMatches(skillQuery);
              if (e.key === "ArrowDown") return (e.preventDefault(), setSkillIdx((i) => i + 1));
              if (e.key === "ArrowUp") return (e.preventDefault(), setSkillIdx((i) => Math.max(0, i - 1)));
              if ((e.key === "Enter" || e.key === "Tab") && list.length) {
                e.preventDefault();
                setText(`/${list[skillIdx % list.length].name} `);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
        {busy && (
          <button className="chrome-btn chat-send" onClick={stopChat} title="Durdur">
            <Square size={13} />
          </button>
        )}
        {(!busy || text.trim()) && (
          <button className="chrome-btn is-primary chat-send" onClick={send} disabled={!text.trim()} title={busy ? "Sıraya ekle (Enter): bu tur bitince gider" : "Gönder (Enter)"}>
            <ArrowUp size={15} />
          </button>
        )}
      </div>
    </div>
  );
}

function History_({ onClose }: { onClose: () => void }) {
  const chats = useAgent((s) => s.chats);
  const current = useAgent((s) => s.currentId);
  return (
    <div className="chat-history chrome-panel">
      <div className="menu-title title-font">SOHBETLER</div>
      {!chats.length && <div className="skill-empty">Bu projede sohbet yok</div>}
      {chats.map((c) => (
        <div key={c.id} className={`menu-item chat-hist-item ${c.id === current ? "is-current" : ""}`}>
          <button
            className="chat-hist-open"
            onClick={() => {
              selectChat(c.id);
              onClose();
            }}
          >
            <span>{c.title}</span>
            <kbd>{chatWith(c)}</kbd>
          </button>
          <button className="chat-hist-del" title="Sil" onClick={() => void deleteChat(c.id)}>
            <Trash2 size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Hangi modelle konuşulduğu. Uygulama açıldığında hep en ucuzu seçilidir. */
function ModelSelect({ provider, busy }: { provider: ModelProvider; busy: boolean }) {
  const list = useModels((s) => s.lists[provider]);
  const picked = useModels((s) => s.picked[provider]);
  if (!list?.length) return null;
  return (
    <div className="chat-bot">
      <span>Model</span>
      <select value={picked ?? list[0].id} disabled={busy} onChange={(e) => pickModel(provider, e.target.value)}>
        {list.map((m, i) => (
          <option key={m.id} value={m.id}>
            {m.label}
            {i === 0 ? " (en ucuz)" : ""}
          </option>
        ))}
      </select>
    </div>
  );
}

export function ChatPanel() {
  const open = useAgent((s) => s.open);
  const provider = useAgent((s) => s.provider);
  const cli = useAgent((s) => s.cli);
  const chat = useAgent((s) => s.chats.find((c) => c.id === s.currentId) ?? null);
  const busy = useAgent((s) => (s.currentId ? !!s.busy[s.currentId] : false));
  const loaded = useLibrary((s) => s.loaded);
  const openbot = useAgent((s) => s.openbot);
  const bot = useAgent(pickedBot);
  const [hist, setHist] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && !loaded) void loadLibrary();
  }, [open, loaded]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length, chat?.messages[chat.messages.length - 1]?.text.length, busy]);

  if (!open) return null;
  const active: Provider = chat?.provider ?? provider;
  const who = chat ? chatWith(chat) : active === "openbot" ? (bot?.name ?? "OpenBot") : PROVIDERS[active].label;

  return (
    <aside className="chat-panel chrome-panel" onKeyDown={(e) => e.stopPropagation()}>
      <header className="chat-head">
        <span className="title-font chrome-text chat-title">AJAN</span>
        <div className="segmented chat-providers">
          {(Object.keys(PROVIDERS) as Provider[]).map((p) => {
            const st = cli?.find((c) => c.id === p);
            const missing = p === "openbot" ? openbot?.found === false : st && !st.found;
            return (
              <button
                key={p}
                className={`chrome-btn prop-btn ${active === p ? "is-active" : ""}`}
                disabled={missing || busy}
                title={missing ? `${PROVIDERS[p].cli} kurulu değil` : PROVIDERS[p].cli}
                onClick={() => {
                  if (active === p) return;
                  setProvider(p);
                  if (p === "openbot") void refreshOpenBot();
                  if (chat?.messages.length) newChat();
                }}
              >
                {PROVIDERS[p].label}
              </button>
            );
          })}
        </div>
        <div className="chat-head-actions">
          <button className="chrome-btn prop-btn" title="Yeni sohbet" onClick={newChat}>
            <Plus size={14} />
          </button>
          <div className="settings">
            <button className={`chrome-btn prop-btn ${hist ? "is-active" : ""}`} title="Sohbetler" onClick={() => setHist(!hist)}>
              <History size={14} />
            </button>
            {hist && <History_ onClose={() => setHist(false)} />}
          </div>
          <button className="chrome-btn prop-btn" title="Kapat" onClick={() => toggleAgent(false)}>
            <X size={14} />
          </button>
        </div>
      </header>

      {active !== "openbot" && <ModelSelect provider={active} busy={busy} />}
      {active === "openbot" && (
        <div className="chat-bot">
          <span>Bot</span>
          <select
            value={chat?.bot?.id ?? bot?.id ?? ""}
            disabled={busy || !openbot?.bots.length}
            onChange={(e) => {
              setBot(e.target.value);
              if (chat) newChat();
            }}
          >
            {/* Eski sohbetin botu artık listede olmayabilir */}
            {chat?.bot && !openbot?.bots.some((b) => b.id === chat.bot!.id) && <option value={chat.bot.id}>{chat.bot.name}</option>}
            {openbot?.bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
            {!openbot?.bots.length && !chat?.bot && <option value="">Konuşulabilen bot yok</option>}
          </select>
          <button className="chrome-btn prop-btn" title="Bot listesini yenile" onClick={() => void refreshOpenBot()}>
            <RefreshCw size={12} />
          </button>
        </div>
      )}

      <div className="chat-scroll" ref={scroller} onPointerDown={() => setHist(false)}>
        {!chat?.messages.length ? (
          <div className="chat-empty">
            <ChromeStar size={34} />
            <div className="serif-font chat-empty-title">Tuvale ne yapalım?</div>
            <div className="chat-empty-sub">
              {active === "openbot"
                ? (openbot?.error ?? `Mesajın OpenBot'taki ${who} botuna gider, cevabı buraya düşer. Listede olmayan bot için OpenBot'ta o botun ayarından "Local scripts" özelliğini aç.`)
                : `Kart seç, bağlam olarak eklenir. ${PROVIDERS[active].cli} aboneliğinle çalışır; kredi harcayan her üretimi sen onaylarsın.`}
            </div>
            <div className="chat-suggest">
              {SUGGESTIONS.map((s) => (
                <button key={s} className="chrome-btn prop-btn" onClick={() => useAgent.setState({ draft: s })}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          chat.messages.map((m) => <Message key={m.id} m={m} />)
        )}
        {busy && (
          <div className="chat-thinking">
            <span className="chrome-text">{who} çalışıyor</span>
            <span className="chat-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>

      <Composer busy={busy} />
    </aside>
  );
}

export { currentChat };
