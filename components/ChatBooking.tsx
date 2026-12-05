"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, ArrowUp, Bot, CalendarPlus, Check, CheckCircle2, Plus, ClipboardList, Clock, Loader2, MessageSquare, Mic, MicOff, Phone, RotateCcw, Stethoscope, User, Volume2, VolumeX } from "lucide-react";
import { useClinicVoice } from "../lib/use-clinic-voice";
import { api } from "../lib/api";
import Booking from "./Booking";
import { locales, usePreferences } from "./Preferences";
import { chatText, localDuration, SPECIALTY, type ChatLang } from "./chat-text";
type Row = { id: string; [key: string]: any };
type Choice = { label: string; value: string };
type Msg = { role: "user" | "assistant"; text: string; shown?: string; spoken?: boolean; emergency?: boolean; basic?: boolean; options?: Choice[] };
type Appt = { id: string; ref: string; doctor: string; starts_at: string; patient?: string; reason?: string };
type Action = { type: "cancel" | "reschedule"; appointment: Appt; starts_at?: string };
type Done = { kind: "booked" | "cancelled" | "rescheduled"; id: string; doctor: string; specialty?: string; starts_at: string; reason?: string; who?: string; sms?: string; channel?: string };
type Proposal = { chat_summary?: string; doctor: string; specialty: string; starts_at: string; purpose: string; reason: string; symptoms: string; duration: string; attendee?: { name: string; age: number; phone: string; gender: string; relationship: string } };

/** Render **bold** from the model without allowing any HTML. */
function rich(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part.replace(/^\s*[*-]\s+/gm, "• "));
}

type Draft = { owner?: string; messages: Msg[]; proposal: Proposal | null; action: Action | null; mode: "chat" | "form"; input: string; updated?: string | null };
// Survives switching portal sections without waiting for the server; the server copy covers reloads and other windows.
let memory: Draft | null = null;
// A reply still on its way when the patient leaves the section; it is saved when it arrives and shown on return.
let pending: { owner: string; promise: Promise<Msg[]> } | null = null;

function replyMessages(history: Msg[], r: any): Msg[] {
  return [...history, { role: "assistant", text: r.reply, emergency: r.emergency, basic: r.provider === "local", options: r.options || [] }];
}

const YES = /\b(yes|yeah|yep|yup|ok|okay|sure|confirm|confirmed|correct|right|go ahead|book it|do it|haan?|haanji|han|ha|ji|theek|thik|kar do|kardo|avunu|avnu|sare|sari|aamaa?|aama|seri|sheri|shari|athe|ate|uvvu)\b|हाँ|हां|जी|ठीक|कर दो|అవును|సరే|ఓకే|ஆமா|ஆமாம்|சரி|ஓகே|ശരി|അതെ|ഉവ്വ്|ഓക്കെ/i;
const NO = /\b(no|nope|nah|not|don'?t|cancel|wait|change|nahi|nahin|nai|mat|ruko|vaddu|ledu|kadu|venda|vendaam|illai|illa|alla|venam)\b|नहीं|नही|मत|रुको|వద్దు|లేదు|కాదు|ఆగు|இல்லை|வேண்டாம்|வேணாம்|இல்ல|വേണ്ട|ഇല്ല|അല്ല/i;
function yesNo(text: string): "yes" | "no" | "" {
  const t = text.trim().replace(/[.!?।,]+/g, " ");
  if (t.split(/\s+/).length > 6) return "";          // a longer answer goes to the assistant as a normal message
  const y = YES.test(t), n = NO.test(t);
  // "no, make it 5 pm" carries the change itself, so only a bare "no" asks what to change.
  return y && !n ? "yes" : n && !y && t.split(/\s+/).filter(Boolean).length <= 3 ? "no" : "";
}

export default function ChatBooking({ profile, onSaved }: { profile?: Row; onSaved: () => Promise<void> }) {
  const { language, t } = usePreferences();
  const c = chatText(language);
  const owner = String(profile?.id || "");
  const cached = memory && memory.owner === owner ? memory : null;
  const [mode, setMode] = useState<"chat" | "form">(cached?.mode || "chat");
  const [messages, setMessages] = useState<Msg[]>(cached?.messages || []);
  const [input, setInput] = useState(cached?.input || ""), [thinking, setThinking] = useState(false), [unavailable, setUnavailable] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(cached?.proposal || null), [confirmed, setConfirmed] = useState(false), [permission, setPermission] = useState(false), [saving, setSaving] = useState(false), [bookError, setBookError] = useState("");
  const key = useRef(""), log = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), lastSent = useRef<{ text: string; shown?: string } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [action, setAction] = useState<Action | null>(cached?.action || null), [actionBusy, setActionBusy] = useState(false);
  const [prep, setPrep] = useState({ allergies: "", medications: "", history: "", notes: "" }), [prepState, setPrepState] = useState<"" | "sending" | "sent" | string>("");
  const [voiceConsent, setVoiceConsentState] = useState(() => { try { return localStorage.getItem("kedara-voice-consent") === "v2"; } catch { return false; } }), [askConsent, setAskConsent] = useState(false), [readAloud, setReadAloud] = useState(false);
  function setVoiceConsent(v: boolean) { setVoiceConsentState(v); try { v ? localStorage.setItem("kedara-voice-consent", "v2") : localStorage.removeItem("kedara-voice-consent"); } catch { /* remembered for this visit only */ } }
  // Voice conversation: on when the person uses the mic, off when they type. Replies are read aloud and the mic reopens afterwards.
  const [talk, setTalkState] = useState(false), talkRef = useRef(false), awaitingYes = useRef(false), micAfterConsent = useRef(false);
  function setTalk(v: boolean) { talkRef.current = v; setTalkState(v); if (!v) awaitingYes.current = false; }
  // Spoken words are sent as soon as the person stops talking (anything already typed goes with them).
  const voiceSend = useRef<(text: string) => void>(() => {});
  const voice = useClinicVoice(language, locales[language], text => voiceSend.current(text));
  function mic() {
    if (voice.listening) { voice.finish(); return; }
    // Pressing the mic while the assistant is talking interrupts it and starts recording.
    if (!voiceConsent) { micAfterConsent.current = true; setAskConsent(true); return; }
    setTalk(true); void voice.listen(true);
  }
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" }); }, [messages, thinking, proposal]);

  // ---- Keep the conversation: restore on open, save after every change, pick up changes from other windows.
  const [restored, setRestored] = useState(!!cached);
  const savedAt = useRef<string>(cached?.updated || ""), saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null), busyRef = useRef(false);
  busyRef.current = thinking || saving;
  function apply(d: Draft) {
    setMessages(d.messages || []); setProposal(d.proposal || null); setAction(d.action || null); setMode(d.mode || "chat");
    setInput(i => i || d.input || ""); savedAt.current = d.updated || "";
  }
  async function pull(force = false) {
    if (!owner || busyRef.current) return;
    try {
      const d: Draft = await api("/patient/assistant/draft");
      if (d.updated && (force || d.updated > savedAt.current)) apply(d);
    } catch { /* offline: keep what is on screen */ }
    finally { setRestored(true); }
  }
  useEffect(() => { pull(!cached); }, [owner]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const again = () => { if (document.visibilityState === "visible") pull(); };
    window.addEventListener("focus", again); document.addEventListener("visibilitychange", again);
    return () => { window.removeEventListener("focus", again); document.removeEventListener("visibilitychange", again); };
  }, [owner]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!owner || !restored) return;
    const draft: Draft = { owner, messages, proposal, action, mode, input, updated: savedAt.current };
    memory = draft;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const empty = !messages.length && !proposal && !action && !input.trim();
    saveTimer.current = setTimeout(async () => {
      try {
        if (empty) { await api("/patient/assistant/draft/clear", {}); savedAt.current = ""; }
        else {
          const r = await api("/patient/assistant/draft", { messages: messages.slice(-80), proposal, action, mode, input });
          savedAt.current = r.updated; if (memory) memory.updated = r.updated;
        }
      } catch { /* next change retries */ }
    }, empty ? 50 : 600);
  }, [messages, proposal, action, mode, input, restored, owner]);
  const locale = locales[language];
  const day = (s: string) => new Date(s).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" });
  const clock = (s: string) => new Date(s).toLocaleTimeString(locale, { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
  const spec = (s: string) => SPECIALTY[language as ChatLang]?.[s] || s;
  const starters: Choice[] = [{ label: c("forMe"), value: "for me, myself" }, { label: c("forOther"), value: "for someone else" }];

  /** Ask the receptionist about `history` (last item = patient). Survives this component unmounting. */
  function ask(history: Msg[], language: string, owner: string) {
    const promise = (async () => {
      const r = await api("/patient/assistant", { messages: history.filter(m => !m.emergency).slice(-30).map(({ role, text, spoken }) => ({ role, text, ...(spoken ? { spoken: true } : {}) })), language });
      const next = replyMessages(history, r);
      const draft: Draft = { owner, messages: next, proposal: r.proposal || null, action: r.action || null, mode: "chat", input: memory?.owner === owner ? memory.input : "", updated: memory?.updated };
      if (!memory || memory.owner === owner) memory = draft;
      try { const saved = await api("/patient/assistant/draft", { messages: next.slice(-80), proposal: draft.proposal, action: draft.action, mode: "chat", input: draft.input }); if (memory) memory.updated = saved.updated; } catch { /* the screen saves again */ }
      return { r, next };
    })();
    pending = { owner, promise: promise.then(x => x.next) };
    promise.finally(() => { if (pending?.promise && pending.owner === owner) pending = null; });
    return promise;
  }

  async function run(history: Msg[], value?: string, text?: string, spoken?: boolean) {
    setThinking(true); setUnavailable(""); setBookError("");
    try {
      const { r, next } = await ask(history, language, owner);
      if (!alive.current) return;
      setMessages(next);
      if (voiceConsent && (talkRef.current || readAloud)) void say(r.reply, r.proposal, r.action);
      if (r.proposal) { setProposal(r.proposal); setConfirmed(false); setPermission(false); key.current = ""; }
      setAction(r.action || null);
    } catch (err) {
      if (!alive.current) return;
      setMessages(history.slice(0, -1)); if ((value === undefined || spoken) && text) setInput(text);
      setUnavailable(err instanceof Error ? err.message : "The chat assistant is unavailable.");
    } finally { if (alive.current) { setThinking(false); box.current?.focus(); } }
  }

  async function send(value?: string, shown?: string, spoken?: boolean) {
    const text = (value ?? input).trim();
    if (!text || thinking) return;
    voice.cancel(); setDone(null);
    if (!spoken && value === undefined) setTalk(false);
    lastSent.current = { text, shown };
    const next: Msg[] = [...messages.map(m => ({ ...m, options: undefined })), { role: "user", text, shown, ...(spoken ? { spoken: true } : {}) }];
    setMessages(next); if (value === undefined) setInput("");
    await run(next, value, text, spoken);
  }
  /** Reads a reply aloud; in voice mode asks for a spoken yes/no on a card, then reopens the mic. */
  async function say(reply: string, p?: Proposal | null, a?: Action | null) {
    let text = reply.replace(/\*\*/g, "").replace(/\n+/g, ". ");
    if (talkRef.current && (p || a)) {
      text += " " + (a ? c(a.type === "cancel" ? "voiceAskCancel" : "voiceAskMove") : p?.attendee ? c("voiceAskConfirmFor") : c("voiceAskConfirm"));
      awaitingYes.current = true;
    }
    const finished = await voice.speak(text, true);
    if (finished && talkRef.current && alive.current) void voice.listen(true);
  }
  voiceSend.current = (heard: string) => {
    setTalk(true);
    if (awaitingYes.current && (proposal || action) && !input.trim()) {
      awaitingYes.current = false;
      const answer = yesNo(heard);
      if (answer === "yes") { if (action) void runAction(true); else void confirm(true); return; }
      if (answer === "no") { setProposal(null); setAction(null); void say(c("voiceWhatChange")); return; }
    }
    const full = [input.trim(), heard.trim()].filter(Boolean).join(" ");
    if (!full) return;
    if (thinking) { setInput(full); setTimeout(() => box.current?.focus(), 0); return; }
    setInput(""); void send(full, undefined, true);
  };

  // Coming back to the chat: wait for a reply that was still on its way, or ask again if it was lost.
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!restored || thinking) return;
    if (pending && pending.owner === owner) {
      setThinking(true);
      pending.promise.then(next => { if (alive.current && memory?.owner === owner) apply(memory); else if (alive.current) setMessages(next); })
        .catch(() => { if (alive.current) setUnavailable("The chat assistant is unavailable."); })
        .finally(() => { if (alive.current) setThinking(false); });
      return;
    }
    const last = messages[messages.length - 1];
    if (last?.role === "user" && !proposal && !action) run(messages, last.text, last.shown);
  }, [restored]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Change time" / "Cancel" from the appointments list start a chat request here.
  useEffect(() => {
    const handler = (e: Event) => { const d = (e as CustomEvent).detail || {}; if (d.value) { setMode("chat"); setTimeout(() => send(d.value, d.label), 0); } };
    window.addEventListener("kedara-chat", handler);
    return () => window.removeEventListener("kedara-chat", handler);
  });

  async function confirm(spoken = false) {
    if (!proposal || (!spoken && (!confirmed || (proposal.attendee && !permission)))) return;
    setSaving(true); setBookError("");
    if (!key.current) key.current = crypto.randomUUID();
    try {
      const { doctor, starts_at, purpose, reason, symptoms, duration, attendee, chat_summary } = proposal;
      const saved = await api("/patient/appointments", { doctor, starts_at, purpose, reason, symptoms, duration, chat_summary: (chat_summary || "") + (spoken ? "\nConfirmed by the patient saying yes in voice chat." : ""), preferred_language: language, booking_method: "chat-assistant", confirmed: true, ...(attendee ? { attendee: { ...attendee, permission: true } } : {}) }, "POST", { "Idempotency-Key": key.current });
      // Close out this conversation: show the confirmation ticket and start the next chat fresh.
      finish({ kind: "booked", id: String(saved?.id || ""), doctor, specialty: proposal.specialty, starts_at, reason, who: attendee ? attendee.name : profile?.name, sms: saved?.notification?.status, channel: saved?.notification?.channel });
      key.current = ""; if (spoken) { setTalk(false); void voice.speak(c("voiceBooked"), true); } await onSaved();
    } catch (err) { setBookError(err instanceof Error ? err.message : "Booking failed"); }
    finally { setSaving(false); }
  }

  function finish(next: Done) {
    // Close out this conversation: show the result and start the next chat fresh.
    setDone(next); setPrep({ allergies: "", medications: "", history: "", notes: "" }); setPrepState("");
    setMessages([]); setInput(""); setProposal(null); setAction(null); setConfirmed(false); setPermission(false); setUnavailable(""); voice.cancel();
  }

  async function runAction(spoken = false) {
    if (!action) return;
    setActionBusy(true); setBookError("");
    const a = action.appointment;
    try {
      const res = action.type === "cancel"
        ? await api(`/patient/appointments/${a.id}/cancel`, { confirmed: true })
        : await api(`/patient/appointments/${a.id}/reschedule`, { starts_at: action.starts_at, confirmed: true });
      finish({ kind: action.type === "cancel" ? "cancelled" : "rescheduled", id: a.id, doctor: a.doctor, starts_at: action.type === "cancel" ? a.starts_at : String(action.starts_at),
               reason: a.reason, who: a.patient || profile?.name, sms: res?.notification?.status, channel: res?.notification?.channel });
      if (spoken) { setTalk(false); void voice.speak(c(action.type === "cancel" ? "voiceCancelled" : "voiceMoved"), true); }
      await onSaved();
    } catch (err) { setBookError(err instanceof Error ? err.message : "Request failed"); }
    finally { setActionBusy(false); }
  }

  async function sendPrep() {
    if (!done || !Object.values(prep).some(v => v.trim())) return;
    setPrepState("sending");
    try { await api(`/patient/appointments/${done.id}/previsit`, prep); setPrepState("sent"); await onSaved(); }
    catch (err) { setPrepState(err instanceof Error ? err.message : "Request failed"); }
  }

  const tabs = <div className="kc-booking-mode" role="tablist">
    <button role="tab" aria-selected={mode === "chat"} className={mode === "chat" ? "active" : ""} onClick={() => setMode("chat")}><MessageSquare size={15} />{c("chatTab")}</button>
    <button role="tab" aria-selected={mode === "form"} className={mode === "form" ? "active" : ""} onClick={() => setMode("form")}><ClipboardList size={15} />{c("formTab")}</button>
  </div>;

  if (mode === "form") return <div className="kc-booking-hub">{tabs}<Booking patient profile={profile} onSaved={onSaved} /></div>;

  function calendarFile(b: Done) {
    const start = new Date(b.starts_at), end = new Date(start.getTime() + 30 * 60000);
    const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const esc = (v: string) => v.replace(/[\\;,]/g, m => "\\" + m).replace(/\n/g, " ");
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Nivara Care//Appointment//EN", "BEGIN:VEVENT", `UID:${b.id || crypto.randomUUID()}@kedara.care`,
      `DTSTAMP:${stamp(new Date())}`, `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`, `SUMMARY:${esc(`${b.doctor} - Nivara Care`)}`,
      `DESCRIPTION:${esc(`${b.reason || "Clinic visit"}. Please arrive 10 minutes early.`)}`, "LOCATION:Nivara Care Clinic", "BEGIN:VALARM", "TRIGGER:-PT2H", "ACTION:DISPLAY",
      `DESCRIPTION:${esc(`Appointment with ${b.doctor}`)}`, "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }));
    link.download = "kedara-appointment.ics"; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  const last = messages[messages.length - 1];
  const choices: Choice[] = thinking || proposal || action ? [] : !messages.length ? starters : last?.role === "assistant" ? last.options || [] : [];
  const p = proposal;
  const who = p?.attendee ? p.attendee.name : profile?.name;
  const initials = (p?.doctor || "").replace(/^Dr\.?\s*/, "").split(" ").map(w => w[0]).join("").slice(0, 2);

  return <div className="kc-booking-hub">{tabs}
    <section className="portal-card kc-chat-panel" aria-label={c("chatTab")}>
      <div className="kc-chat-head"><span className="kc-chat-avatar"><Bot size={19} /></span><div><strong>{c("title")}</strong><small>{c("subtitle")}</small></div>
        <button type="button" className="text-btn" aria-pressed={readAloud} title={c("readAloud")} onClick={() => { if (!voiceConsent) setAskConsent(true); setReadAloud(v => !v); voice.cancel(); }}>{readAloud ? <Volume2 size={15} /> : <VolumeX size={15} />}<span className="kc-hide-sm">{readAloud ? c("voiceOn") : c("voiceOff")}</span></button>
        {messages.length > 0 && <button type="button" className="text-btn" onClick={() => { voice.cancel(); setMessages([]); setProposal(null); setAction(null); setUnavailable(""); }}><RotateCcw size={14} /><span className="kc-hide-sm">{c("startOver")}</span></button>}</div>
      {done && <div className="kc-done" role="status">
        <CheckCircle2 size={34} className={`kc-done-icon${done.kind === "cancelled" ? " grey" : ""}`} />
        <h3>{c(done.kind === "booked" ? "doneTitle" : done.kind === "cancelled" ? "cancelledTitle" : "movedTitle")}</h3>
        <p>{c(done.kind === "booked" ? "doneSub" : done.kind === "cancelled" ? "cancelledSub" : "movedSub")}</p>
        <div className={`kc-done-ticket${done.kind === "cancelled" ? " void" : ""}`}>
          <div><span>{c("doctor")}</span><strong>{done.doctor}</strong>{done.specialty && <small>{spec(done.specialty)}</small>}</div>
          <div><span>{c("when")}</span><strong>{day(done.starts_at)}</strong><small>{clock(done.starts_at)} · IST</small></div>
          <div><span>{c("patient")}</span><strong>{done.who}</strong>{done.id && <small>{c("ref")}: {done.id.slice(0, 8).toUpperCase()}</small>}</div>
        </div>
        {done.sms && <p className="kc-done-sms">{done.channel === "email" ? c(done.sms === "skipped" ? "emailSkipped" : ["pending", "accepted", "dispatching", "retry"].includes(done.sms) ? "emailQueued" : "emailFailed") : c(
          ["sent", "delivered"].includes(done.sms) ? "smsSent"
          : ["pending", "accepted", "dispatching", "retry"].includes(done.sms) ? "smsQueued"
          : done.sms === "failed" ? "smsFailed"
          : done.sms === "unknown" ? "smsUnknown"
          : done.sms === "skipped" ? "smsSkipped" : "smsOff"
        )}</p>}
        {done.kind !== "cancelled" && <ul className="kc-done-tips"><li>{c("tipArrive")}</li><li>{c("tipBring")}</li><li>{c("tipChange")}</li></ul>}
        {done.kind === "booked" && <form className="kc-prep" onSubmit={e => { e.preventDefault(); sendPrep(); }}>
          <h4>{c("prepTitle")}</h4>
          {prepState === "sent" ? <p className="kc-prep-sent"><Check size={15} />{c("prepSent")}</p> : <>
            <label><span>{c("allergies")}</span><input value={prep.allergies} maxLength={1000} onChange={e => setPrep(v => ({ ...v, allergies: e.target.value }))} /></label>
            <label><span>{c("medicines")}</span><input value={prep.medications} maxLength={1000} onChange={e => setPrep(v => ({ ...v, medications: e.target.value }))} /></label>
            <label><span>{c("history")}</span><input value={prep.history} maxLength={2000} onChange={e => setPrep(v => ({ ...v, history: e.target.value }))} /></label>
            <label><span>{c("notes")}</span><textarea value={prep.notes} maxLength={2000} onChange={e => setPrep(v => ({ ...v, notes: e.target.value }))} /></label>
            <button className="btn secondary" disabled={prepState === "sending" || !Object.values(prep).some(v => v.trim())}>{c("sendPrep")}</button>
            {prepState && prepState !== "sending" && <p role="alert" className="api-error">{prepState}</p>}
          </>}
        </form>}
        <div className="voice-actions"><button type="button" className="btn primary" onClick={() => setDone(null)}><Plus size={16} />{c("bookAnother")}</button>{done.kind !== "cancelled" && <button type="button" className="btn secondary" onClick={() => calendarFile(done)}><CalendarPlus size={16} />{c("addCalendar")}</button>}</div>
      </div>}
      {!done && <div className="kc-chat-log" ref={log} aria-live="polite">
        <div className="kc-chat-msg assistant">{c("greeting")}</div>
        {messages.map((m, i) => <div key={i} className={`kc-chat-msg ${m.role}${m.emergency ? " emergency" : ""}`}>{m.emergency && <AlertTriangle size={16} />}{rich(m.shown || m.text)}{m.basic && <small className="kc-chat-basic">{c("basic")}</small>}</div>)}
        {thinking && <div className="kc-chat-msg assistant typing"><span /><span /><span /></div>}
        {choices.length > 0 && <div className="kc-chips" role="group">{choices.map(o => <button key={o.label + o.value} type="button" className="kc-chip" onClick={() => send(o.value, o.label)}>{o.label}</button>)}</div>}
        {p && <article className="kc-card" aria-label={c("cardTitle")}>
          <header className="kc-card-top">
            <span className="kc-card-doc">{initials || <Stethoscope size={18} />}</span>
            <div><small>{c("cardTitle")}</small><strong>{p.doctor}</strong><span>{spec(p.specialty)}</span></div>
            <div className="kc-card-date"><b>{new Date(p.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", day: "numeric" })}</b><span>{new Date(p.starts_at).toLocaleDateString(locale, { timeZone: "Asia/Kolkata", month: "short" })}</span></div>
          </header>
          <div className="kc-card-when"><Clock size={15} /><span><strong>{day(p.starts_at)} · {clock(p.starts_at)}</strong><small>{c("inPerson")}</small></span></div>
          <dl className="kc-card-grid">
            <div><dt><User size={13} />{c("patient")}</dt><dd>{who}{p.attendee ? `, ${p.attendee.age}` : ""}{p.attendee?.gender && p.attendee.gender !== "Prefer not to say" ? ` · ${c(p.attendee.gender)}` : ""}</dd></div>
            {p.attendee && <div><dt><Phone size={13} />{c("contact")}</dt><dd>{p.attendee.phone}{p.attendee.relationship ? ` · ${p.attendee.relationship}` : ""}</dd></div>}
            <div className="wide"><dt>{c("concern")}</dt><dd>{p.reason}</dd></div>
            <div><dt>{c("symptoms")}</dt><dd>{!p.symptoms || /^none( reported)?$/i.test(p.symptoms) ? c("none") : p.symptoms}</dd></div>
            <div><dt>{c("duration")}</dt><dd>{localDuration(p.duration || "—", language)}</dd></div>
          </dl>
          <p className="kc-card-pending">{c("pending")}</p>
          {talk ? <p className="kc-say-yes"><Mic size={14} />{c(p.attendee ? "voiceSayYesFor" : "voiceSayYes")}</p> : <>
          {p.attendee && <label className="checkbox-row"><input type="checkbox" checked={permission} onChange={e => setPermission(e.target.checked)} />{c("permission")}</label>}
          <label className="checkbox-row"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{c("confirmCheck")}</label></>}
          <div className="voice-actions"><button className="btn primary" disabled={saving || (!talk && (!confirmed || (!!p.attendee && !permission)))} onClick={() => confirm(talk)}>{saving ? c("saving") : c("confirm")}<Check size={16} /></button><button className="btn secondary" onClick={() => { setProposal(null); setInput(c("changeText")); box.current?.focus(); }}>{c("change")}</button></div>
          {bookError && <p role="alert" className="api-error">{bookError}</p>}
        </article>}
        {action && <article className={`kc-card kc-action ${action.type}`} aria-label={action.type === "cancel" ? c("actCancel") : c("actMove")}>
          <header className="kc-card-top">
            <span className="kc-card-doc">{action.type === "cancel" ? "✕" : "↻"}</span>
            <div><small>{action.appointment.ref}</small><strong>{action.type === "cancel" ? c("actCancel") : c("actMove")}</strong><span>{action.appointment.doctor}</span></div>
          </header>
          <dl className="kc-card-grid">
            <div><dt><Clock size={13} />{c("current")}</dt><dd className={action.type === "reschedule" ? "kc-strike" : ""}>{day(action.appointment.starts_at)} · {clock(action.appointment.starts_at)}</dd></div>
            {action.type === "reschedule" && action.starts_at && <div><dt><Clock size={13} />{c("newTime")}</dt><dd><strong>{day(action.starts_at)} · {clock(action.starts_at)}</strong></dd></div>}
            {action.appointment.patient && <div><dt><User size={13} />{c("patient")}</dt><dd>{action.appointment.patient}</dd></div>}
            {action.appointment.reason && <div><dt>{c("concern")}</dt><dd>{action.appointment.reason}</dd></div>}
          </dl>
          <div className="voice-actions"><button className={`btn ${action.type === "cancel" ? "danger" : "primary"}`} disabled={actionBusy} onClick={() => runAction(talk)}>{actionBusy ? c("saving") : action.type === "cancel" ? c("yesCancel") : c("yesMove")}</button><button className="btn secondary" onClick={() => setAction(null)}>{c("keep")}</button></div>
          {bookError && <p role="alert" className="api-error">{bookError}</p>}
        </article>}
      </div>}
      {unavailable && <div className="kc-chat-fallback" role="alert"><AlertTriangle size={16} /><span>{unavailable}</span><button className="btn secondary" onClick={() => lastSent.current && send(lastSent.current.text, lastSent.current.shown)}>{c("tryAgain")}</button><button className="btn secondary" onClick={() => setMode("form")}>{c("useForm")}</button></div>}
      {askConsent && !voiceConsent && <div className="kc-chat-consent" role="region"><p>{c("consent")}</p><div className="voice-actions"><button type="button" className="btn primary" onClick={() => { setVoiceConsent(true); setAskConsent(false); if (micAfterConsent.current) { micAfterConsent.current = false; setTalk(true); void voice.listen(true); } }}>{c("agree")}</button><button type="button" className="btn secondary" onClick={() => { micAfterConsent.current = false; setAskConsent(false); setReadAloud(false); }}>{c("notNow")}</button></div></div>}
      {(voice.listening || voice.processing || voice.speaking || voice.error) && <div className={`kc-chat-voice${voice.error ? " is-error" : ""}${talk ? " is-talk" : ""}`} role="status">{voice.listening ? <><span className="kc-rec" />{voice.live ? <span className="kc-live">{voice.live}</span> : c("listening")}<button type="button" className="text-btn kc-voice-act" onClick={() => voice.finish()}>{c("sendNow")}</button><button type="button" className="text-btn kc-voice-act" onClick={() => { setTalk(false); voice.cancel(); }}>{c("endVoice")}</button></> : voice.processing ? <><Loader2 size={14} className="kc-spin" />{c("processing")}</> : voice.speaking ? <><Volume2 size={14} />{c("speaking")}<button type="button" className="text-btn kc-voice-act" onClick={() => { setTalk(false); voice.stopSpeaking(); }}>{c("stopVoice")}</button></> : t(voice.error)}</div>}
      <form className="kc-chat-input" onSubmit={(e: FormEvent) => { e.preventDefault(); send(); }}>
        <button type="button" className={`btn secondary kc-mic${voice.listening ? " on" : ""}`} onClick={mic} disabled={voice.processing || thinking} aria-label={voice.listening ? c("stopMic") : voice.speaking ? c("interrupt") : c("mic")} title={voice.listening ? c("stopMic") : voice.speaking ? c("interrupt") : c("mic")}>{voice.listening ? <MicOff size={18} /> : <Mic size={18} />}</button>
        <textarea ref={box} rows={1} value={input} maxLength={2000} placeholder={c("placeholder")} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} aria-label={c("placeholder")} />
        <button className="btn primary" disabled={thinking || !input.trim()} aria-label={c("send")}><ArrowUp size={17} /></button>
      </form>
      <small className="kc-chat-note">{c("note")}</small>
    </section>
  </div>;
}
