/**
 * Chat paneli durumu: sohbetler (proje başına), CLI köprüsünden akan satırların ayrıştırılması,
 * seçili kartların bağlam olarak eklenmesi.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { isDesktop } from "../lib/backend";
import { useLibrary } from "../library/library";
import { newId, useCanvas } from "../store/canvasStore";
import { loadModels, modelOf } from "./models";
import { describeCards, TOOL_NAMES } from "./tools";

export type Provider = "claude" | "gemini" | "codex" | "openbot";

export const PROVIDERS: Record<Provider, { label: string; cli: string }> = {
  claude: { label: "Claude", cli: "Claude Code" },
  gemini: { label: "Gemini", cli: "Antigravity CLI" },
  codex: { label: "ChatGPT", cli: "Codex CLI" },
  openbot: { label: "OpenBot", cli: "OpenBot" },
};

/** OpenBot'ta konuşulabilen bot (ayarında "Local scripts" açık olanlar). */
export type OpenBot = { id: string; name: string; connected: boolean };
export type OpenBotStatus = { found: boolean; bots: OpenBot[]; error: string | null; bcanvas: string };

export type Msg = {
  id: string;
  role: "user" | "assistant" | "tool" | "error";
  text: string;
  /** Kullanıcı mesajında bağlam olarak giden kartların adları */
  ctx?: string[];
  /** Ajan çalışırken yazıldı, tur bitince gönderilecek */
  queued?: boolean;
  at: number;
};

export type Chat = { id: string; provider: Provider; title: string; session?: string; bot?: { id: string; name: string }; messages: Msg[] };

/** Markaların komut satırı araçları (clis.json + kullanıcının ekledikleri). */
export type CliStatus = { id: string; label: string; group: "ajan" | "uretim" | "ozel"; exe: string; login: string; npm: string | null; winget: string | null; found: boolean; connected: boolean | null };

type AgentState = {
  open: boolean;
  provider: Provider;
  chats: Chat[];
  currentId: string | null;
  busy: Record<string, boolean>;
  cli: CliStatus[] | null;
  openbot: OpenBotStatus | null;
  /** Yeni sohbette konuşulacak OpenBot botu */
  botId: string | null;
  /** Bağlamdan çıkarılan seçili kartlar */
  excluded: string[];
  /** Dışarıdan (palet, kart) gönderilen taslak */
  draft: string | null;
};

const PROVIDER_KEY = "braincanvas:agent-provider";
const BOT_KEY = "braincanvas:openbot-bot";

export const useAgent = create<AgentState>(() => ({
  open: false,
  provider: (localStorage.getItem(PROVIDER_KEY) as Provider) || "claude",
  chats: [],
  currentId: null,
  busy: {},
  cli: null,
  openbot: null,
  botId: localStorage.getItem(BOT_KEY),
  excluded: [],
  draft: null,
}));

export const currentChat = () => {
  const s = useAgent.getState();
  return s.chats.find((c) => c.id === s.currentId) ?? null;
};

export function toggleAgent(open?: boolean) {
  useAgent.setState((s) => ({ open: open ?? !s.open }));
  void ensureCli();
}

/** Chat'i açar ve giriş kutusuna taslak koyar (ör. paletten seçilen skill). */
export function openWithDraft(text: string) {
  useAgent.setState({ open: true, draft: text });
  void ensureCli();
}

export function setProvider(p: Provider) {
  localStorage.setItem(PROVIDER_KEY, p);
  useAgent.setState({ provider: p });
}

export function setBot(id: string) {
  localStorage.setItem(BOT_KEY, id);
  useAgent.setState({ botId: id });
}

/** OpenBot'taki botları yeniden okur. */
export async function refreshOpenBot() {
  if (!isDesktop) return;
  try {
    useAgent.setState({ openbot: await invoke<OpenBotStatus>("openbot_status") });
  } catch (e) {
    useAgent.setState({ openbot: { found: true, bots: [], error: String(e), bcanvas: "bcanvas" } });
  }
}

/** Seçili bot, yoksa listedeki ilk bot. */
export const pickedBot = (s: Pick<AgentState, "openbot" | "botId">) => s.openbot?.bots.find((b) => b.id === s.botId) ?? s.openbot?.bots[0] ?? null;

/** Sohbetin kiminle olduğu ("OpenBot · General Manager"). */
export const chatWith = (c: Chat) => c.bot?.name ?? PROVIDERS[c.provider]?.label ?? "Ajan";

export function newChat() {
  useAgent.setState({ currentId: null });
}

export function selectChat(id: string) {
  useAgent.setState({ currentId: id });
}

async function ensureCli() {
  if (!isDesktop) return;
  if (!useAgent.getState().openbot) void refreshOpenBot();
  void loadModels();
  if (!useAgent.getState().cli) await refreshClis();
}

/** CLI'ların kurulu/bağlı durumunu yeniden okur. */
export async function refreshClis() {
  if (!isDesktop) return;
  try {
    useAgent.setState({ cli: await invoke<CliStatus[]>("cli_states") });
  } catch {
    /* sorun değil */
  }
}

/* ---------- Kalıcılık ---------- */

const saveTimers: Record<string, number> = {};
function persist(chat: Chat) {
  const projectId = useCanvas.getState().projectId;
  if (!isDesktop || !projectId || !chat.messages.length) return;
  window.clearTimeout(saveTimers[chat.id]);
  saveTimers[chat.id] = window.setTimeout(() => {
    void invoke("save_chat", {
      chat: {
        id: chat.id,
        project_id: projectId,
        provider: chat.provider,
        title: chat.title,
        doc: JSON.stringify({ session: chat.session, bot: chat.bot, messages: chat.messages.slice(-300) }),
        updated_at: "",
      },
    }).catch(() => {});
  }, 400);
}

export async function deleteChat(id: string) {
  if (isDesktop) await invoke("delete_item", { table: "chats", id }).catch(() => {});
  useAgent.setState((s) => ({ chats: s.chats.filter((c) => c.id !== id), currentId: s.currentId === id ? null : s.currentId }));
}

async function loadChats(projectId: string) {
  if (!isDesktop) return useAgent.setState({ chats: [], currentId: null });
  type Row = { id: string; provider: Provider; title: string; doc: string };
  const rows = await invoke<Row[]>("list_chats", { projectId }).catch(() => [] as Row[]);
  const chats: Chat[] = rows.map((r) => {
    let doc: { session?: string; bot?: Chat["bot"]; messages?: Msg[] } = {};
    try {
      doc = JSON.parse(r.doc);
    } catch {
      /* bozuk kayıt */
    }
    return { id: r.id, provider: r.provider, title: r.title, session: doc.session, bot: doc.bot, messages: (doc.messages ?? []).map((m) => (m.queued ? { ...m, queued: false } : m)) };
  });
  useAgent.setState({ chats, currentId: chats[0]?.id ?? null });
}

let lastProject: string | null = null;
useCanvas.subscribe((s) => {
  if (s.projectId && s.projectId !== lastProject) {
    lastProject = s.projectId;
    void loadChats(s.projectId);
  }
});

/* ---------- Mesaj ekleme ---------- */

function update(chatId: string, fn: (c: Chat) => Chat) {
  let changed: Chat | null = null;
  useAgent.setState((s) => ({
    chats: s.chats.map((c) => {
      if (c.id !== chatId) return c;
      changed = fn(c);
      return changed;
    }),
  }));
  if (changed) persist(changed);
}

function push(chatId: string, msg: Omit<Msg, "id" | "at">) {
  update(chatId, (c) => ({ ...c, messages: [...c.messages, { ...msg, id: newId(), at: Date.now() }] }));
}

/** Asistan metnini son asistan balonuna ekler (araç satırından sonra yeni balon açar). */
function appendAssistant(chatId: string, text: string, separate = true) {
  if (!text) return;
  update(chatId, (c) => {
    const last = c.messages[c.messages.length - 1];
    if (last?.role === "assistant") {
      const joined = separate && last.text && !last.text.endsWith("\n") ? `${last.text}\n\n${text}` : last.text + text;
      return { ...c, messages: [...c.messages.slice(0, -1), { ...last, text: joined }] };
    }
    return { ...c, messages: [...c.messages, { id: newId(), role: "assistant", text, at: Date.now() }] };
  });
}

/** Bu turda asistan bir şey söyledi mi (hata mesajı göstermek için). */
const spoke: Record<string, boolean> = {};

/* ---------- Ajan etkinliği (MCP çağrıları) ---------- */

const TOOL_LABEL: Record<string, string> = {
  tuval_oku: "Tuvale baktı",
  modeller: "Modellere baktı",
  kart_ekle: "Kart ekledi",
  duzenle: "Kartı düzenledi",
  bagla: "Kablo bağladı",
  tasi: "Kartları taşıdı",
  kopyala: "Kopyaladı",
  sil: "Silme istedi",
  uret: "Üretim istedi",
  maliyet_tahmini: "Maliyeti hesapladı",
  is_durumu: "İşlere baktı",
  disa_aktar: "Dışa aktardı",
  prompt_kaydet: "Prompt kaydetti",
  prompt_bul: "Prompt aradı",
  sablon_kaydet: "Şablon kaydetti",
  sablon_ac: "Şablon açtı",
  hizli_uret: "Üretim istedi",
  en_ucuz: "En ucuz sağlayıcıya baktı",
  saglayicilar: "Bakiyelere baktı",
  fiyat_yenile: "Fiyatları yeniledi",
  projeler: "Projelere baktı",
  proje_ac: "Proje açtı",
  odeme_ac: "Ödeme sayfasını açtı",
};

export const agentActivity = {
  labelFor(source: string) {
    const chat = useAgent.getState().chats.find((c) => c.id === source);
    return chat ? chatWith(chat) : "Ajan";
  },
  /** Araç çağrısını ilgili sohbete satır olarak yazar; dış botlarınki açık sohbete düşer. */
  note(source: string, tool: string, by: string) {
    const s = useAgent.getState();
    const label = TOOL_LABEL[tool] ?? tool;
    const target = s.chats.find((c) => c.id === source) ?? (source.startsWith("dış") ? currentChat() : null);
    if (!target) return;
    push(target.id, { role: "tool", text: source.startsWith("dış") ? `${by} · ${label}` : label });
  },
};

/* ---------- Gönderme ---------- */

const PREAMBLE = `Sen BRAIN CANVAS'ın içindeki ajansın. BRAIN CANVAS, kartların kablolarla bağlandığı sonsuz bir üretim tuvali (görsel, video, ses üretimi bağlı en ucuz API sağlayıcısından).
Tuvali "brain-canvas" MCP araçlarıyla okur ve değiştirirsin: tuval_oku, modeller, kart_ekle, duzenle, bagla, tasi, kopyala, sil, uret, maliyet_tahmini, is_durumu, disa_aktar, prompt_kaydet, prompt_bul, sablon_kaydet, sablon_ac.
Kurallar:
- Kullanıcıyla Türkçe, kısa ve sade konuş.
- Bir şey değiştirmeden önce gerekirse tuval_oku ile bak. Orijinal kartları bozma: "bunu değiştir" denince yeni kart oluştur ve eskisine bağla.
- Görsel/video üretimi için: prompt kartı + üretim kartı (imageGen/videoGen) kur, bağla, sonra uret çağır. Kredi harcayan her üretimi kullanıcı tuvalde onaylar; onaylamazsa ısrar etme.
- "Bu görselden N tane üret" gibi isteklerde üretim kartının adet ayarını kullan (en çok 8).
- Model id'lerini modeller aracından al. Model belirtilmezse kartın varsayılanı kalsın.
- Dosya üreten bir skill çalıştırırsan çıktıyı kart_ekle (medya alanı = dosyanın tam yolu) ile tuvale koy.`;

/** OpenBot botu MCP ile değil, terminaldeki bcanvas komutuyla çalışır. */
const openBotPreamble = (bot: string, bcanvas: string) => `Bu mesaj BRAIN CANVAS tuvalinden geliyor. Tuvali terminalden bcanvas komutuyla kullanırsın (bulunamazsa tam yol: ${bcanvas}); komutların listesi: bcanvas yardim. Her komuta --ajan "${bot}" ekle.
Kısa ve sade Türkçe cevap ver. Kredi harcayan her üretimi kullanıcı tuvalde onaylar. Model id'lerini "bcanvas modeller", tuvaldeki kartları "bcanvas tuval" ile öğren.`;

function skillPrefix(text: string): { text: string; skill?: string } {
  const m = text.match(/^\/([\w:.-]+)\s*([\s\S]*)$/);
  if (!m) return { text };
  const skills = useLibrary.getState().skills;
  const sk = skills.find((s) => s.name === m[1]);
  if (!sk) return { text };
  return { skill: sk.name, text: m[2].trim() };
}

/** Ajan çalışırken yazılan mesajlar: tur bitince tek mesaj olarak gider. */
type Queued = { msgId: string; text: string; ctx: Json[] };
const queue: Record<string, Queued[]> = {};

export async function sendMessage(raw: string) {
  const text = raw.trim();
  if (!text) return;
  const s = useAgent.getState();
  let chat = currentChat();
  const provider = chat?.provider ?? s.provider;
  const first = !chat?.messages.length;
  if (!chat) {
    const bot = provider === "openbot" ? pickedBot(s) : null;
    chat = { id: newId(), provider, title: text.slice(0, 48), bot: bot ? { id: bot.id, name: bot.name } : undefined, messages: [] };
    useAgent.setState((st) => ({ chats: [chat!, ...st.chats], currentId: chat!.id }));
  }
  const chatId = chat.id;

  const { nodes } = useCanvas.getState();
  const ctxIds = nodes.filter((n) => n.selected && n.type !== "stroke" && !s.excluded.includes(n.id)).map((n) => n.id);
  const ctx = describeCards(ctxIds) as Json[];
  const ctxNames = ctx.map((c) => String(c.baslik ?? c.tur));

  // Ajan çalışıyorsa mesaj hemen görünür, sıraya girer; tur bitince gönderilir.
  if (s.busy[chatId]) {
    const msgId = newId();
    update(chatId, (c) => ({ ...c, messages: [...c.messages, { id: msgId, role: "user", text, ctx: ctxNames.length ? ctxNames : undefined, queued: true, at: Date.now() }] }));
    (queue[chatId] ??= []).push({ msgId, text, ctx });
    useAgent.setState({ excluded: [] });
    return;
  }

  push(chatId, { role: "user", text, ctx: ctxNames.length ? ctxNames : undefined });
  await dispatch(chatId, text, ctx, first);
}

/** Sıradaki mesajları tek turda gönderir. */
function flushQueue(chatId: string) {
  const items = queue[chatId];
  if (!items?.length) return;
  delete queue[chatId];
  const ids = new Set(items.map((q) => q.msgId));
  update(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (ids.has(m.id) ? { ...m, queued: false } : m)) }));
  const text = items.length === 1 ? items[0].text : `Sen çalışırken arka arkaya şunları yazdım, hepsini dikkate al:\n${items.map((q, i) => `${i + 1}. ${q.text}`).join("\n")}`;
  // Aynı kart birden çok mesajda seçiliyse bir kez gider.
  const seen = new Set<string>();
  const ctx = items.flatMap((q) => q.ctx).filter((c) => {
    const k = String(c.id ?? JSON.stringify(c));
    return seen.has(k) ? false : (seen.add(k), true);
  });
  void dispatch(chatId, text, ctx, false);
}

/** Durdurulunca sıradakiler gönderilmez. */
function dropQueue(chatId: string) {
  const items = queue[chatId];
  if (!items?.length) return;
  delete queue[chatId];
  const ids = new Set(items.map((q) => q.msgId));
  update(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (ids.has(m.id) ? { ...m, queued: false } : m)) }));
  push(chatId, { role: "tool", text: `Sıradaki ${items.length} mesaj gönderilmedi.` });
}

async function dispatch(chatId: string, text: string, ctx: Json[], first: boolean) {
  const s = useAgent.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  if (!chat) return;
  const provider = chat.provider;

  if (!isDesktop) {
    push(chatId, { role: "error", text: "Ajan masaüstü uygulamasında çalışır." });
    return;
  }

  if (provider === "openbot" && !chat.bot) {
    push(chatId, { role: "error", text: s.openbot?.error ?? "Konuşulacak bot yok. OpenBot'ta botun ayarından \"Local scripts\" özelliğini aç." });
    return;
  }

  const sk = skillPrefix(text);
  const parts: string[] = [];
  if (provider === "openbot") {
    if (first) parts.push(openBotPreamble(chat.bot!.name, s.openbot?.bcanvas ?? "bcanvas"));
  } else if (!chat.session) {
    parts.push(PREAMBLE);
    const linked = (s.cli ?? []).filter((c) => c.group !== "ajan" && c.found && c.connected !== false);
    if (linked.length)
      parts.push(
        `Bu bilgisayarda kullanıcının kurduğu komut satırı araçları: ${linked.map((c) => `${c.label} (${c.exe})`).join(", ")}. Kullanıcı bir markayı adıyla isterse (ör. "Higgsfield ile üret") terminalden onu kullan: önce --help ile bak, maliyeti söyle ve onay al, çıkan dosyayı kart_ekle (medya = tam yol) ile tuvale koy. Marka söylemezse tuvalin kendi üretim kartlarını kullan.`,
      );
  }
  parts.push(`Açık proje: ${useCanvas.getState().projectName}`);
  if (ctx.length) parts.push(`Kullanıcının seçtiği kartlar (bağlam):\n${JSON.stringify(ctx, null, 1)}`);
  else parts.push("Seçili kart yok.");
  if (sk.skill) parts.push(`"${sk.skill}" skill'ini kullan (Skill aracıyla çağır).`);
  parts.push(`Kullanıcının mesajı:\n${sk.text || text}`);

  spoke[chatId] = false;
  useAgent.setState((st) => ({ busy: { ...st.busy, [chatId]: true }, excluded: [] }));
  try {
    await loadModels();
    await invoke("agent_send", { chatId, provider, model: modelOf(provider), prompt: parts.join("\n\n"), resume: (provider === "openbot" ? chat.bot?.id : chat.session) ?? null });
  } catch (e) {
    useAgent.setState((st) => ({ busy: { ...st.busy, [chatId]: false } }));
    push(chatId, { role: "error", text: String(e) });
    dropQueue(chatId);
  }
}

export function stopChat() {
  const c = currentChat();
  if (!c || !isDesktop) return;
  dropQueue(c.id);
  void invoke("agent_stop", { chatId: c.id });
  // OpenBot'a giden iş oradan durdurulur; burada sadece beklemeyi bırakırız.
  if (c.bot && useAgent.getState().busy[c.id]) {
    spoke[c.id] = true;
    push(c.id, { role: "tool", text: `Beklemeyi bıraktın. ${c.bot.name} OpenBot'ta çalışmaya devam ediyor olabilir.` });
  }
}

/* ---------- CLI çıktısını ayrıştırma ---------- */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const isOurTool = (name: string) => {
  const short = name.replace(/^mcp__[^_]+(?:-[^_]+)*__/, "").replace(/^brain-canvas[._:]/, "");
  return TOOL_NAMES.has(short);
};

function toolLine(name: string, input: Json | undefined): string {
  if (name === "Skill") return `Skill · ${input?.skill ?? input?.command ?? ""}`;
  if (name === "Bash" || name === "PowerShell" || name === "shell") return `Komut çalıştırdı`;
  if (name === "Read" || name === "read_file") return `Dosya okudu`;
  if (name === "Write" || name === "Edit" || name === "write_file") return `Dosya yazdı`;
  if (/web/i.test(name)) return `Web'e baktı`;
  return name;
}

function setSession(chatId: string, session: string | undefined) {
  if (!session) return;
  const c = useAgent.getState().chats.find((x) => x.id === chatId);
  if (c && c.session !== session) update(chatId, (x) => ({ ...x, session }));
}

function handleClaude(chatId: string, j: Json) {
  if (j.type === "system" && j.subtype === "init") return setSession(chatId, j.session_id);
  if (j.type === "assistant") {
    for (const part of j.message?.content ?? []) {
      if (part.type === "text" && part.text) {
        spoke[chatId] = true;
        appendAssistant(chatId, part.text);
      } else if (part.type === "tool_use" && !isOurTool(part.name)) {
        push(chatId, { role: "tool", text: toolLine(part.name, part.input) });
      }
    }
  }
  if (j.type === "result") {
    setSession(chatId, j.session_id);
    if (j.is_error && j.result) push(chatId, { role: "error", text: String(j.result) });
    else if (!spoke[chatId] && j.result) appendAssistant(chatId, String(j.result));
    spoke[chatId] = true;
  }
}

/** Antigravity CLI (agy) olayları: init → step_update (araç adımları) → result (son yanıt metni). */
const AGY_TOOL: Record<string, string> = {
  read_file: "Dosya okudu",
  view_file: "Dosya okudu",
  write_to_file: "Dosya yazdı",
  replace_file_content: "Dosya yazdı",
  run_command: "Komut çalıştırdı",
  search_web: "Web'e baktı",
  read_url_content: "Web'e baktı",
  list_dir: "Klasöre baktı",
  grep_search: "Dosyalarda aradı",
};

function handleAntigravity(chatId: string, j: Json) {
  if (j.event === "init") return setSession(chatId, j.conversation_id);
  const s = j.step_update as Json | undefined;
  if (j.event === "step_update" && s?.step_type === "tool" && s.state === "ACTIVE" && s.tool_name !== "call_mcp_tool") {
    push(chatId, { role: "tool", text: AGY_TOOL[s.tool_name] ?? String(s.tool_name ?? "Araç") });
  }
  if (j.event === "result") {
    const r = j.result as Json;
    setSession(chatId, r?.conversation_id);
    if (r?.response?.trim()) {
      spoke[chatId] = true;
      appendAssistant(chatId, String(r.response).trim());
    } else if (r?.status && r.status !== "SUCCESS") {
      spoke[chatId] = true;
      push(chatId, { role: "error", text: String(r.error ?? "Antigravity yanıt veremedi") });
    }
  }
}

function handleCodex(chatId: string, j: Json) {
  if (j.type === "thread.started") return setSession(chatId, j.thread_id);
  const item = j.item as Json | undefined;
  if (j.type === "item.completed" && item) {
    if (item.type === "agent_message" && item.text) {
      spoke[chatId] = true;
      appendAssistant(chatId, String(item.text));
    }
  }
  if (j.type === "item.started" && item?.type === "command_execution") push(chatId, { role: "tool", text: "Komut çalıştırdı" });
  if (j.type === "turn.failed" || j.type === "error") push(chatId, { role: "error", text: String(j.error?.message ?? j.message ?? "Codex hatası") });
}

/** openbot-cli tek bir JSON satırı döner: botun cevabı ya da neden cevap gelmediği. */
function handleOpenBot(chat: Chat, j: Json) {
  spoke[chat.id] = true;
  const name = chat.bot?.name ?? "Bot";
  const answer = typeof j.answer === "string" ? j.answer.trim() : "";
  if (answer) appendAssistant(chat.id, answer);
  if (j.state === "needs-person") return push(chat.id, { role: "error", text: `${name} senden onay ya da cevap bekliyor. OpenBot'u açıp orada cevapla.` });
  if (j.state === "timed-out") return push(chat.id, { role: "error", text: `${name} bir saattir çalışıyor. Cevabı OpenBot'ta görebilirsin.` });
  if (j.ok) return answer ? undefined : appendAssistant(chat.id, "Bitti (yazılı cevap yok).");
  if (j.exitCode === 5) return push(chat.id, { role: "error", text: `${name} bulunamadı. OpenBot açık mı, botun "Local scripts" ayarı açık mı?` });
  push(chat.id, { role: "error", text: String(j.error ?? `${name} işi bitiremedi (${j.status ?? "bilinmiyor"}).`) });
}

let listening = false;

export async function startAgent() {
  if (!isDesktop || listening) return;
  listening = true;
  await listen<{ chat: string; line?: string; done?: boolean; code?: number | null; stderr?: string }>("agent", (e) => {
    const { chat: chatId, line, done } = e.payload;
    const chat = useAgent.getState().chats.find((c) => c.id === chatId);
    if (!chat) return;
    if (line) {
      let j: Json;
      try {
        j = JSON.parse(line);
      } catch {
        return; // JSON olmayan satırlar (uyarılar) atlanır
      }
      if (chat.provider === "claude") handleClaude(chatId, j);
      else if (chat.provider === "gemini") handleAntigravity(chatId, j);
      else if (chat.provider === "openbot") handleOpenBot(chat, j);
      else handleCodex(chatId, j);
    }
    if (done) {
      useAgent.setState((st) => ({ busy: { ...st.busy, [chatId]: false } }));
      if (!spoke[chatId]) {
        const err = (e.payload.stderr ?? "").trim();
        const hint = /login|auth|logged|sign in|credential/i.test(err)
          ? `${PROVIDERS[chat.provider].cli} giriş istiyor: bir terminalde "${chat.provider === "gemini" ? "agy login" : chat.provider}" yazıp giriş yap.`
          : err
            ? err.split("\n").slice(-4).join("\n")
            : e.payload.code === 0
              ? "Yanıt boş geldi."
              : "Durduruldu.";
        push(chatId, { role: "error", text: hint });
      }
      flushQueue(chatId);
    }
  });
}
