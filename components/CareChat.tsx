"use client";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, ArrowUp, Bell, Bot, CalendarPlus, Check, Loader2, Maximize2, Minimize2, MessageCircle, Mic, MicOff, Paperclip, RotateCcw, Stethoscope, UserRound, Volume2, VolumeX } from "lucide-react";
import { api } from "../lib/api";
import { useClinicVoice } from "../lib/use-clinic-voice";
import { locales, usePreferences } from "./Preferences";
import { chatText } from "./chat-text";
import { reportText } from "./reports-text";

type Choice = { label: string; value: string };
type Msg = { role: "user" | "assistant"; text: string; shown?: string; options?: Choice[]; emergency?: boolean; basic?: boolean };
type Card =
  | { type: "reminder"; report_id: string; medicine: string; times: string[]; old_times: string[]; days?: number | null }
  | { type: "ask_doctor"; category: string; text: string; report_id?: string | null }
  | { type: "followup"; reason: string };
type Question = { id: string; text: string; status: string; answer?: string; category: string; created: string; answered_at?: string };

function rich(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part.replace(/^\s*[*-]\s+/gm, "• "));
}
// Survives switching portal tabs; the server copy covers reloads.
let memory: Msg[] | null = null;

export default function CareChat({ onChanged, onAttach }: { onChanged: () => void; onAttach: () => void }) {
  const { language, t } = usePreferences();
  const r = reportText(language), c = chatText(language as any), locale = locales[language as keyof typeof locales] || "en-IN";
  const [messages, setMessages] = useState<Msg[]>(memory || []), [input, setInput] = useState(""), [thinking, setThinking] = useState(false), [error, setError] = useState("");
  const [card, setCard] = useState<Card | null>(null), [cardText, setCardText] = useState(""), [busy, setBusy] = useState(false), [note, setNote] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const log = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), loaded = useRef(!!memory);

  // ---- voice: same behaviour as the receptionist (consent once, auto-send on pause, hands-free replies)
  const [voiceConsent, setVoiceConsentState] = useState(() => { try { return localStorage.getItem("kedara-voice-consent") === "v2"; } catch { return false; } });
  const [askConsent, setAskConsent] = useState(false), [readAloud, setReadAloud] = useState(false), [talk, setTalkState] = useState(false);
  const talkRef = useRef(false), micAfterConsent = useRef(false), voiceSend = useRef<(t: string) => void>(() => {});
  function setTalk(v: boolean) { talkRef.current = v; setTalkState(v); }
  function setVoiceConsent(v: boolean) { setVoiceConsentState(v); try { v ? localStorage.setItem("kedara-voice-consent", "v2") : localStorage.removeItem("kedara-voice-consent"); } catch { /* visit only */ } }
  const voice = useClinicVoice(language, locales[language as keyof typeof locales] || "en-IN", text => voiceSend.current(text));
  function mic() {
    if (voice.listening) { voice.finish(); return; }
    if (!voiceConsent) { micAfterConsent.current = true; setAskConsent(true); return; }
    setTalk(true); void voice.listen(true);
  }
  async function say(text: string) {
    const finished = await voice.speak(text.replace(/\*\*/g, "").replace(/\n+/g, ". "), true);
    if (finished && talkRef.current) void voice.listen(true);
  }

  // ---- load saved conversation + doctor replies
  async function loadQuestions() { try { setQuestions((await api("/patient/care/questions")).questions || []); } catch { /* shown on next load */ } }
  useEffect(() => {
    void loadQuestions();
    if (loaded.current) return;
    api("/patient/care-assistant/draft").then(d => { if (!loaded.current && d.messages?.length) { setMessages(d.messages); memory = d.messages; } }).catch(() => {}).finally(() => { loaded.current = true; });
  }, []);
  useEffect(() => {
    memory = messages;
    if (!loaded.current) return;
    const id = setTimeout(() => { api("/patient/care-assistant/draft", { messages: messages.slice(-80) }).catch(() => {}); }, 700);
    return () => clearTimeout(id);
  }, [messages]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" }); }, [messages, thinking, card]);

  async function send(value?: string, shown?: string, spoken = false) {
    const text = (value ?? input).trim();
    if (!text || thinking) return;
    voice.cancel(); setError(""); setNote("");
    if (!spoken && value === undefined) setTalk(false);
    const history: Msg[] = [...messages.map(m => ({ ...m, options: undefined })), { role: "user", text, shown }];
    setMessages(history); if (value === undefined) setInput(""); setCard(null);
    setThinking(true);
    try {
      const res = await api("/patient/care-assistant", { messages: history.filter(m => !m.emergency).slice(-30).map(({ role, text }) => ({ role, text })), language });
      const reply: Msg = { role: "assistant", text: res.reply, emergency: res.emergency, basic: res.provider === "local",
        options: (res.options || []).map((o: string | Choice) => typeof o === "string" ? { label: o, value: o } : o) };
      setMessages([...history, reply]);
      if (res.proposal) { setCard(res.proposal); setCardText(res.proposal.type === "ask_doctor" ? res.proposal.text : ""); }
      if (res.changed) onChanged();
      if (voiceConsent && (talkRef.current || readAloud)) void say(res.reply);
    } catch (e) {
      setMessages(history.slice(0, -1)); setInput(text);
      setError(e instanceof Error ? e.message : r("unavailable"));
    } finally { setThinking(false); box.current?.focus(); }
  }
  voiceSend.current = (heard: string) => {
    setTalk(true);
    const full = [input.trim(), heard.trim()].filter(Boolean).join(" ");
    if (!full) return;
    if (thinking) { setInput(full); return; }
    setInput(""); void send(full, undefined, true);
  };

  async function confirmCard() {
    if (!card) return;
    setBusy(true); setError("");
    try {
      if (card.type === "reminder") {
        await api("/patient/medicines/reminder", { report_id: card.report_id, medicine: card.medicine, times: card.times, days: card.days || null, confirmed: true });
        setNote(r("changed")); onChanged();
      } else if (card.type === "ask_doctor") {
        await api("/patient/care/questions", { category: card.category, text: cardText.trim(), report_id: card.report_id || null, confirmed: true });
        setNote(r("sentDoctor")); await loadQuestions();
      }
      setCard(null);
    } catch (e) { setError(e instanceof Error ? e.message : r("unavailable")); }
    finally { setBusy(false); }
  }
  function goBook(reason: string) {
    window.dispatchEvent(new CustomEvent("kedara-tab", { detail: "Appointments" }));
    const text = reason ? `I want to book a follow-up visit. ${reason}` : "I want to book a follow-up visit.";
    setTimeout(() => window.dispatchEvent(new CustomEvent("kedara-chat", { detail: { value: text } })), 900);
  }

  const clock = (hhmm: string) => new Date(`2000-01-01T${hhmm}:00`).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const starters: Choice[] = [{ label: r("s1"), value: r("s1v") }, { label: r("s2"), value: r("s2v") }, { label: r("s3"), value: r("s3v") }];
  const last = messages[messages.length - 1];
  const choices = thinking || card ? [] : !messages.length ? starters : last?.role === "assistant" ? last.options || [] : [];
  const answered = questions.filter(q => q.status === "Answered").slice(0, 3), open = questions.filter(q => q.status === "Open").slice(0, 3);

  return <ChatFrame expanded={expanded} title={r("chatTitle")} onClose={() => setExpanded(false)}>
    <div className="kc-chat-head"><span className="kc-chat-avatar"><Bot size={19} /></span><div><strong>{t("Care assistant")}</strong><small>{t("Reports, medicines and questions.")}</small></div>
      <button type="button" className="text-btn cc-expand-control" onClick={() => setExpanded(v => !v)} title={expanded ? t("Close expanded view") : t("Expand chat")} aria-label={expanded ? t("Close expanded view") : t("Expand chat")}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}<span>{expanded ? t("Close expanded view") : t("Expand chat")}</span></button>
      <button type="button" className="text-btn" aria-pressed={readAloud} title={c("readAloud")} onClick={() => { if (!voiceConsent) setAskConsent(true); setReadAloud(v => !v); voice.cancel(); }}>{readAloud ? <Volume2 size={15} /> : <VolumeX size={15} />}<span className="kc-hide-sm">{readAloud ? c("voiceOn") : c("voiceOff")}</span></button>
      {messages.length > 0 && <button type="button" className="text-btn" onClick={() => { voice.cancel(); setTalk(false); setMessages([]); setCard(null); setNote(""); }}><RotateCcw size={14} /><span className="kc-hide-sm">{r("startOver")}</span></button>}
    </div>

    {(answered.length > 0 || open.length > 0) && <div className="cc-replies">
      {answered.map(q => <details key={q.id} className="cc-reply"><summary><Stethoscope size={14}/>{r("replied")}</summary><small>{r("youAsked")}: “{q.text}”</small><p>{q.answer}</p></details>)}
      {open.map(q => <details key={q.id} className="cc-reply waiting"><summary><MessageCircle size={13}/>{r("waitingReply")}</summary><p>{q.text}</p></details>)}
    </div>}

    <div className="kc-chat-log" ref={log} aria-live="polite">
      <div className="kc-chat-msg assistant cc-thread-message"><span className="cc-speaker-icon" aria-hidden="true"><Bot size={17}/></span><div><strong className="cc-speaker-label">{t("Care assistant")}</strong><div className="cc-message-text">{r("greet")}</div></div></div>
      {messages.map((m, i) => <div key={i} className={`kc-chat-msg cc-thread-message ${m.role}${m.emergency ? " emergency" : ""}`}><span className="cc-speaker-icon" aria-hidden="true">{m.role === "user" ? <UserRound size={16}/> : <Bot size={17}/>}</span><div><strong className="cc-speaker-label">{m.role === "user" ? t("You") : t("Care assistant")}</strong><div className="cc-message-text">{m.emergency && <AlertTriangle size={16}/>} {rich(m.shown || m.text)}</div></div></div>)}
      {thinking && <div className="kc-chat-msg assistant typing"><span /><span /><span /></div>}
      {choices.length > 0 && <div className="kc-chips" role="group">{choices.map(o => <button key={o.label + o.value} type="button" className="kc-chip" onClick={() => send(o.value, o.label)}>{o.label}</button>)}</div>}

      {card?.type === "reminder" && <article className="kc-card cc-card">
        <header className="cc-card-head"><Bell size={17} /><strong>{r("reminderCard")}</strong></header>
        <p className="cc-med">{card.medicine}</p>
        <div className="cc-times"><span>{r("now")}:</span>{card.old_times.length ? card.old_times.map(t => <span key={t} className="rr-slot">{clock(t)}</span>) : <span className="rr-slot muted">{r("noReminder")}</span>}</div>
        <div className="cc-times"><span>{r("new")}:</span>{card.times.map(t => <span key={t} className="rr-slot on">{clock(t)}</span>)}{card.days ? <span className="rr-days">{r("days", { n: card.days })}</span> : null}</div>
        <div className="voice-actions"><button type="button" className="btn primary" disabled={busy} onClick={confirmCard}>{busy ? <Loader2 size={15} className="kc-spin" /> : <Check size={15} />}{r("confirmChange")}</button><button type="button" className="btn secondary" onClick={() => setCard(null)}>{r("cancel")}</button></div>
      </article>}
      {card?.type === "ask_doctor" && <article className="kc-card cc-card">
        <header className="cc-card-head"><Stethoscope size={17} /><strong>{r("askCard")}</strong><span className="badge grey">{r("cat_" + card.category)}</span></header>
        <textarea className="cc-text" value={cardText} maxLength={1000} rows={3} onChange={e => setCardText(e.target.value)} />
        <div className="voice-actions"><button type="button" className="btn primary" disabled={busy || cardText.trim().length < 3} onClick={confirmCard}>{busy ? <Loader2 size={15} className="kc-spin" /> : <ArrowRight size={15} />}{r("sendDoctor")}</button><button type="button" className="btn secondary" onClick={() => setCard(null)}>{r("cancel")}</button></div>
      </article>}
      {card?.type === "followup" && <article className="kc-card cc-card">
        <header className="cc-card-head"><CalendarPlus size={17} /><strong>{r("followCard")}</strong></header>
        {card.reason && <p className="rr-muted">{card.reason}</p>}
        <div className="voice-actions"><button type="button" className="btn primary" onClick={() => goBook(card.reason)}>{r("goBook")}<ArrowRight size={15} /></button><button type="button" className="btn secondary" onClick={() => setCard(null)}>{r("cancel")}</button></div>
      </article>}
      {note && <p className="cc-note" role="status"><Check size={15} />{note}</p>}
    </div>

    {error && <div className="kc-chat-fallback" role="alert"><AlertTriangle size={16} /><span>{error}</span></div>}
    {askConsent && !voiceConsent && <div className="kc-chat-consent" role="region"><p>{c("consent")}</p><div className="voice-actions">
      <button type="button" className="btn primary" onClick={() => { setVoiceConsent(true); setAskConsent(false); if (micAfterConsent.current) { micAfterConsent.current = false; setTalk(true); void voice.listen(true); } }}>{c("agree")}</button>
      <button type="button" className="btn secondary" onClick={() => { micAfterConsent.current = false; setAskConsent(false); setReadAloud(false); }}>{c("notNow")}</button></div></div>}
    {(voice.listening || voice.processing || voice.speaking || voice.error) && <div className={`kc-chat-voice${voice.error ? " is-error" : ""}${talk ? " is-talk" : ""}`} role="status">
      {voice.listening ? <><span className="kc-rec" />{c("listening")}<button type="button" className="text-btn kc-voice-act" onClick={() => voice.finish()}>{c("sendNow")}</button><button type="button" className="text-btn kc-voice-act" onClick={() => { setTalk(false); voice.cancel(); }}>{c("endVoice")}</button></>
        : voice.processing ? <><Loader2 size={14} className="kc-spin" />{c("processing")}</>
        : voice.speaking ? <><Volume2 size={14} />{c("speaking")}<button type="button" className="text-btn kc-voice-act" onClick={() => { setTalk(false); voice.stopSpeaking(); }}>{c("stopVoice")}</button></>
        : voice.error}</div>}
    <form className="kc-chat-input" onSubmit={(e: FormEvent) => { e.preventDefault(); void send(); }}>
      <button type="button" className={`btn secondary kc-mic${voice.listening ? " on" : ""}`} onClick={mic} disabled={voice.processing || thinking} aria-label={voice.listening ? c("stopMic") : c("mic")} title={voice.listening ? c("stopMic") : c("mic")}>{voice.listening ? <MicOff size={18} /> : <Mic size={18} />}</button>
      <button type="button" className="btn secondary kc-mic" onClick={onAttach} aria-label={r("attach")} title={r("attach")}><Paperclip size={17} /></button>
      <textarea ref={box} rows={1} value={input} maxLength={2000} placeholder={r("placeholder")} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} aria-label={r("placeholder")} />
      <button className="btn primary" disabled={thinking || !input.trim()} aria-label={r("send")}><ArrowUp size={17} /></button>
    </form>
  </ChatFrame>;
}

function ChatFrame({ expanded, title, onClose, children }: { expanded: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (expanded && node && !node.open) node.showModal();
    return () => { if (node?.open) node.close(); };
  }, [expanded]);
  if (expanded) return <dialog ref={dialog} className="portal-card kc-chat-panel cc-panel cc-focused" aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }}>{children}</dialog>;
  return <section className="portal-card kc-chat-panel cc-panel" aria-label={title}>{children}</section>;
}
