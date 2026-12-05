"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUp, BellRing, CheckCircle2, ChevronDown, MessageCircleQuestion, Clock, HeartPulse, Loader2, MapPin, Mic, MicOff, Stethoscope, UserCheck } from "lucide-react";
import { needsPatientReply } from "../lib/patient-checkin";
import { api } from "../lib/api";
import { useClinicVoice } from "../lib/use-clinic-voice";
import { locales, usePreferences } from "./Preferences";

type Opt = { label: string; value: string };
type Msg = { role: "assistant" | "user" | "doctor"; text: string; options?: Opt[] };
type Checkin = { id: string; type: string; status: string; messages: Msg[]; doctor?: string; alert?: boolean; created: string };
type QueueRow = { appointment_id: string; doctor: string; booked: string; state: string; position: number | null; ahead: number | null; eta: string | null; delay_min: number; consult_minutes: number; can_arrive: boolean; who?: string; for_self?: boolean; arrived_at?: string | null; expected_arrival?: string | null };

const T: Record<string, Record<string, string>> = {
  English: { forYou: "For you", forWho: "For {name}", notIn: "Not checked in yet", checkedIn: "Checked in at {t} – please wait", checkedInNow: "Checked in – please wait", older: "Older messages", today: "Your visit today", here: "I'm here", arrivedNote: "Tap when you reach the clinic", pos: "You are #{n} in line", ahead: "{n} ahead of you", eta: "Expected around {t}", late: "Doctor is running about {m} min late", ontime: "Doctor is on time", called: "The doctor is ready for you – please go in now.", inside: "You are with the doctor", checkins: "Messages from your clinic", reply: "Type your answer…", doctor: "Doctor", listening: "Listening…", done: "Thank you!" },
  Hindi: { forYou: "आपके लिए", forWho: "{name} के लिए", notIn: "अभी चेक-इन नहीं हुआ", checkedIn: "{t} बजे चेक-इन – कृपया प्रतीक्षा करें", checkedInNow: "चेक-इन हो गया – कृपया प्रतीक्षा करें", older: "पुराने संदेश", today: "आज आपकी मुलाकात", here: "मैं पहुँच गया/गई", arrivedNote: "क्लिनिक पहुँचकर दबाएँ", pos: "लाइन में आपका नंबर #{n} है", ahead: "आपसे पहले {n} लोग", eta: "लगभग {t} बजे", late: "डॉक्टर लगभग {m} मिनट देरी से चल रहे हैं", ontime: "डॉक्टर समय पर हैं", called: "डॉक्टर आपको बुला रहे हैं – कृपया अंदर जाएँ।", inside: "आप डॉक्टर के साथ हैं", checkins: "आपके क्लिनिक के संदेश", reply: "अपना जवाब लिखें…", doctor: "डॉक्टर", listening: "सुन रही हूँ…", done: "धन्यवाद!" },
  Telugu: { forYou: "మీ కోసం", forWho: "{name} కోసం", notIn: "ఇంకా చెక్-ఇన్ కాలేదు", checkedIn: "{t} కి చెక్-ఇన్ అయింది – దయచేసి వేచి ఉండండి", checkedInNow: "చెక్-ఇన్ అయింది – దయచేసి వేచి ఉండండి", older: "పాత సందేశాలు", today: "ఈరోజు మీ సందర్శన", here: "నేను వచ్చాను", arrivedNote: "క్లినిక్‌కు చేరుకున్నాక నొక్కండి", pos: "వరుసలో మీరు #{n}", ahead: "మీ ముందు {n} మంది", eta: "సుమారు {t} కి", late: "డాక్టర్ సుమారు {m} నిమిషాలు ఆలస్యంగా ఉన్నారు", ontime: "డాక్టర్ సమయానికి ఉన్నారు", called: "డాక్టర్ మిమ్మల్ని పిలుస్తున్నారు – లోపలికి వెళ్ళండి.", inside: "మీరు డాక్టర్ దగ్గర ఉన్నారు", checkins: "మీ క్లినిక్ నుండి సందేశాలు", reply: "మీ సమాధానం రాయండి…", doctor: "డాక్టర్", listening: "వింటున్నాను…", done: "ధన్యవాదాలు!" },
  Tamil: { forYou: "உங்களுக்காக", forWho: "{name} க்காக", notIn: "இன்னும் செக்-இன் செய்யவில்லை", checkedIn: "{t} க்கு செக்-இன் – தயவுசெய்து காத்திருங்கள்", checkedInNow: "செக்-இன் ஆனது – தயவுசெய்து காத்திருங்கள்", older: "பழைய செய்திகள்", today: "இன்று உங்கள் வருகை", here: "நான் வந்துவிட்டேன்", arrivedNote: "மருத்துவமனைக்கு வந்ததும் அழுத்துங்கள்", pos: "வரிசையில் நீங்கள் #{n}", ahead: "உங்களுக்கு முன் {n} பேர்", eta: "சுமார் {t} மணிக்கு", late: "மருத்துவர் சுமார் {m} நிமிடம் தாமதம்", ontime: "மருத்துவர் சரியான நேரத்தில் உள்ளார்", called: "மருத்துவர் உங்களை அழைக்கிறார் – உள்ளே செல்லுங்கள்.", inside: "நீங்கள் மருத்துவரிடம் உள்ளீர்கள்", checkins: "உங்கள் மருத்துவமனையின் செய்திகள்", reply: "உங்கள் பதிலை எழுதுங்கள்…", doctor: "மருத்துவர்", listening: "கேட்கிறேன்…", done: "நன்றி!" },
  Malayalam: { forYou: "നിങ്ങൾക്ക്", forWho: "{name} ന്", notIn: "ഇതുവരെ ചെക്ക്-ഇൻ ചെയ്തിട്ടില്ല", checkedIn: "{t} ന് ചെക്ക്-ഇൻ – ദയവായി കാത്തിരിക്കൂ", checkedInNow: "ചെക്ക്-ഇൻ ചെയ്തു – ദയവായി കാത്തിരിക്കൂ", older: "പഴയ സന്ദേശങ്ങൾ", today: "ഇന്ന് നിങ്ങളുടെ സന്ദർശനം", here: "ഞാൻ എത്തി", arrivedNote: "ക്ലിനിക്കിൽ എത്തിയാൽ അമർത്തൂ", pos: "ക്യൂവിൽ നിങ്ങൾ #{n}", ahead: "നിങ്ങൾക്ക് മുമ്പ് {n} പേർ", eta: "ഏകദേശം {t} ന്", late: "ഡോക്ടർ ഏകദേശം {m} മിനിറ്റ് വൈകി", ontime: "ഡോക്ടർ കൃത്യസമയത്താണ്", called: "ഡോക്ടർ നിങ്ങളെ വിളിക്കുന്നു – അകത്തേക്ക് പോകൂ.", inside: "നിങ്ങൾ ഡോക്ടറുടെ അടുത്താണ്", checkins: "നിങ്ങളുടെ ക്ലിനിക്കിൽ നിന്നുള്ള സന്ദേശങ്ങൾ", reply: "നിങ്ങളുടെ മറുപടി എഴുതൂ…", doctor: "ഡോക്ടർ", listening: "കേൾക്കുന്നു…", done: "നന്ദി!" },
};

export default function FollowUps({ onAskQuestion, only, compactQueue = false, queueLayout, showQueueEmpty = false }: { onAskQuestion?: () => void; only?: "queue" | "messages"; compactQueue?: boolean; queueLayout?: "cards"; showQueueEmpty?: boolean }) {
  const { language, t: ui } = usePreferences();
  const t = (k: string, v: Record<string, string | number> = {}) => Object.entries(v).reduce((s, [a, b]) => s.replace(`{${a}}`, String(b)), (T[language] || T.English)[k] || T.English[k]);
  const locale = locales[language as keyof typeof locales] || "en-IN";
  const [checkins, setCheckins] = useState<Checkin[]>([]), [queue, setQueue] = useState<QueueRow[]>([]), [error, setError] = useState("");
  const [queueLoaded, setQueueLoaded] = useState(false);
  async function load() {
    try { const d = await api("/patient/followups"); setCheckins(d.checkins); setQueue(d.queue); setError(""); }
    catch (e) { setError(e instanceof Error ? e.message : ""); }
    finally { setQueueLoaded(true); }
  }
  useEffect(() => { void load(); const id = setInterval(load, 20000); return () => clearInterval(id); }, []);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale, { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

  async function arrive(id: string) {
    try { const d = await api(`/patient/appointments/${id}/arrive`, {}); setQueue(d.queue); } catch (e) { setError(e instanceof Error ? e.message : ""); }
  }
  const [arrivalEditor, setArrivalEditor] = useState(""), [arrivalTime, setArrivalTime] = useState(""), [arrivalBusy, setArrivalBusy] = useState(""), [arrivalError, setArrivalError] = useState("");
  const arrivalClock = (date: Date) => date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
  function delayChoice(q: QueueRow, minutes: number) {
    setArrivalTime(arrivalClock(new Date(Math.max(Date.now(), new Date(q.booked).getTime()) + minutes * 60000)));
  }
  function openArrival(q: QueueRow) {
    setArrivalEditor(q.appointment_id); setArrivalError("");
    if (q.expected_arrival) setArrivalTime(arrivalClock(new Date(q.expected_arrival))); else delayChoice(q, 15);
  }
  async function saveArrival(q: QueueRow, clear = false) {
    setArrivalBusy(q.appointment_id); setArrivalError("");
    try {
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(q.booked));
      const expected = clear ? null : new Date(`${day}T${arrivalTime}:00+05:30`).toISOString();
      const r = await api(`/patient/appointments/${q.appointment_id}/arrival-plan`, { expected_arrival: expected });
      setQueue(r.queue); setArrivalEditor("");
    } catch (e) { setArrivalError(e instanceof Error ? e.message : "Request failed"); }
    finally { setArrivalBusy(""); }
  }
  function reschedule(q: QueueRow) {
    window.dispatchEvent(new CustomEvent("kedara-open-appointment", { detail: { id: q.appointment_id, action: "reschedule" } }));
  }
  const sorted = [...checkins].sort((a,b) => String(b.created).localeCompare(String(a.created)));
  const pending = sorted.filter(needsPatientReply), previous = sorted.filter(c => !needsPatientReply(c));
  const queueCards = queue.filter(q => q.state !== "done").map(q => <section key={q.appointment_id} className={`portal-card fu-queue is-${q.state}`}>
      <div className="fu-q-head"><MapPin size={18} /><div><small>{queueLayout === "cards" ? (q.who ? q.for_self ? t("forYou") : t("forWho", { name: q.who }) : t("today")) : <>{t("today")}{q.who ? ` · ${q.for_self ? t("forYou") : t("forWho", { name: q.who })}` : ""}</>}</small><strong>{q.doctor}{queueLayout !== "cards" && ` · ${clock(q.booked)}`}</strong>{queueLayout === "cards" && <span className="fu-booked-time"><Clock size={13}/>{clock(q.booked)}</span>}</div>
        {queueLayout !== "cards" && q.state === "booked" && <span className="fu-status">{t("notIn")}</span>}
        {queueLayout !== "cards" && q.state === "waiting" && <span className="fu-status in">{q.arrived_at ? t("checkedIn", { t: clock(q.arrived_at) }) : t("checkedInNow")}</span>}</div>
      {q.state === "called" ? <p className="fu-called"><BellRing size={20} />{t("called")}</p>
        : q.state === "in_consult" ? <p className="fu-called"><Stethoscope size={20} />{t("inside")}</p>
        : <div className="fu-q-body">
          {q.position != null && <div className="fu-pos"><b>#{q.position}</b><span>{t("ahead", { n: q.ahead ?? 0 })}</span></div>}
          <div className="fu-eta">{q.eta && (queueLayout === "cards" ? <><span className="fu-eta-label">{ui("Estimated start")}</span><strong className="fu-eta-time">{clock(q.eta)}</strong></> : <p><Clock size={15} />{t("eta", { t: clock(q.eta) })}</p>)}
            <p className="rr-muted">{q.expected_arrival ? ui("Queue estimate includes your arrival update.") : q.delay_min >= 5 ? t("late", { m: q.delay_min }) : t("ontime")}</p></div>

        </div>}
      {(q.state === "booked" || (queueLayout === "cards" && q.state === "waiting")) && <footer className="fu-arrival-footer">
        {q.state === "waiting" ? <><div className="fu-arrival-recorded"><CheckCircle2 size={19}/><span>{q.arrived_at ? t("checkedIn", { t: clock(q.arrived_at) }) : t("checkedInNow")}</span></div><small className="fu-arrival-hint">{ui("Queue updates refresh automatically.")}</small></> : <>
          <small className="fu-arrival-hint">{q.expected_arrival ? `${ui("Expected arrival")}: ${clock(q.expected_arrival)}` : t("notIn")}</small>
          <div className="fu-arrival-actions">{q.can_arrive && <button type="button" className="btn primary" onClick={() => arrive(q.appointment_id)}><UserCheck size={15}/>{t("here")}</button>}<button type="button" className="btn secondary" onClick={() => openArrival(q)}><Clock size={14}/>{ui("Running late")}</button><button type="button" className="fu-change-visit" onClick={() => reschedule(q)}>{ui("Change appointment")}<ArrowRight size={13}/></button></div>
        </>}
      </footer>}
      {q.state === "booked" && arrivalEditor === q.appointment_id && <ArrivalPlanDialog title={ui("Running late")} busy={!!arrivalBusy} onClose={() => setArrivalEditor("")}><form className="fu-arrival-editor" onSubmit={e => { e.preventDefault(); void saveArrival(q); }}><strong>{ui("When will you reach the clinic?")}</strong><div className="fu-delay-choices">{[15,30,60].map(m => <button type="button" key={m} disabled={!!arrivalBusy} onClick={() => delayChoice(q, m)}>+{m} {ui("min")}</button>)}</div><label><span>{ui("Expected arrival")} · IST</span><input type="time" value={arrivalTime} max="16:59" required disabled={!!arrivalBusy} onChange={e => setArrivalTime(e.target.value)}/></label><p>{ui("This updates the queue estimate. Your booked time stays the same.")}</p>{arrivalError && <p className="api-error" role="alert">{arrivalError}</p>}<div className="fu-editor-actions"><button className="btn primary" disabled={!!arrivalBusy || !arrivalTime}>{ui(arrivalBusy ? "Saving…" : "Update arrival")}</button><button type="button" className="btn secondary" disabled={!!arrivalBusy} onClick={() => setArrivalEditor("")}>{ui("Cancel")}</button>{q.expected_arrival && <button type="button" className="text-btn" disabled={!!arrivalBusy} onClick={() => saveArrival(q, true)}>{ui("Clear delay")}</button>}</div></form></ArrivalPlanDialog>}
    </section>);
  if (only === "queue" && showQueueEmpty && !queue.length) return <section className="pav-today-empty" role="status"><Clock size={32}/><h2>{ui(error ? "Unable to load visit updates" : !queueLoaded ? "Loading visit updates…" : "No visits scheduled today")}</h2><p>{error || ui("Your arrival status and live queue will appear here on the day of your visit.")}</p>{error && <button type="button" className="btn secondary" onClick={() => void load()}>{ui("Retry")}</button>}</section>;
  if ((only === "queue" && !queue.length) || (only === "messages" && !checkins.length) || (!only && !queue.length && !checkins.length)) return null;
  return <div className={`fu-wrap${queueLayout === "cards" ? " fu-queue-cards" : ""}`} >
    {queueLayout === "cards" && <header className="fu-live-heading"><span className="ph-label"><Clock size={17}/>{ui("Today’s visit updates")}</span><small>{ui("Live queue and arrival")}</small></header>}
    {only !== "messages" && (compactQueue ? <details className="pav-queue-disclosure"><summary><span><Clock size={17}/>{ui("Today’s visit updates")}<b>{queue.filter(q => q.state !== "done").length}</b></span><ChevronDown size={16}/></summary><div>    {queueCards}
</div></details> : <>    {queueCards}
</>)}
    {only !== "queue" && !!checkins.length && <section className="portal-card fu-checkins fu-action-centre">
      <header className="fu-action-header"><span className="fu-action-icon"><HeartPulse size={21}/></span><div><h2>{t("checkins")}</h2><p>{pending.length ? `${pending.length} ${ui("awaiting your reply")}` : ui("No replies needed right now.")}</p></div>{onAskQuestion && <button type="button" className="btn secondary" onClick={onAskQuestion}><MessageCircleQuestion size={16}/>{ui("Ask a new question")}<ArrowRight size={14}/></button>}</header>
      {!!pending.length && <div className="fu-pending-list">{pending.map(c => <section key={c.id} className="fu-pending-card"><div className="fu-thread-meta"><span className="badge amber">{ui("Reply needed")}</span><small>{new Date(c.created).toLocaleDateString(locale,{timeZone:"Asia/Kolkata",day:"numeric",month:"short"})}</small></div><CheckinThread c={c} t={t} language={language} onUpdate={x => setCheckins(list => list.map(y => y.id === x.id ? x : y))}/></section>)}</div>}
      {!pending.length && <div className="fu-clear-state"><CheckCircle2 size={22}/><div><strong>{ui("Your responses are recorded.")}</strong><p>{ui("For a new concern, ask the care assistant or send your doctor a question.")}</p></div></div>}
      {!!previous.length && <details className="fu-completed"><summary><span><CheckCircle2 size={16}/>{ui("Past conversations")}<small>{previous.length}</small></span><ChevronDown size={16}/></summary><div className="fu-completed-list">{previous.map(c => <details key={c.id} className="fu-completed-item"><summary><span><strong>{c.type === "doctor_message" ? ui("Message from your doctor") : ui("Clinic check-in")}</strong><small>{new Date(c.created).toLocaleDateString(locale,{timeZone:"Asia/Kolkata",day:"numeric",month:"short",year:"numeric"})}</small></span><span className="badge grey">{ui("Response recorded")}</span><ChevronDown size={15}/></summary><CheckinThread c={c} t={t} language={language} onUpdate={x => setCheckins(list => list.map(y => y.id === x.id ? x : y))}/></details>)}</div></details>}
    </section>}
    {error && <p className="api-error">{error}</p>}
  </div>;
}

function ArrivalPlanDialog({ title, busy, onClose, children }: { title: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = usePreferences();
  useEffect(() => { const dialog = ref.current; if (dialog && !dialog.open) dialog.showModal(); return () => { if (dialog?.open) dialog.close(); }; }, []);
  return <dialog ref={ref} className="fu-arrival-dialog" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}><header><strong>{title}</strong><button type="button" disabled={busy} aria-label={t("Cancel")} onClick={onClose}>×</button></header>{children}</dialog>;
}

function CheckinThread({ c, t, language, onUpdate }: { c: Checkin; t: (k: string, v?: Record<string, string | number>) => string; language: string; onUpdate: (c: Checkin) => void }) {
  const { t: ui } = usePreferences();
  const [input, setInput] = useState(""), [busy, setBusy] = useState(false), [sendError, setSendError] = useState("");
  const sendRef = useRef<(text: string) => void>(() => {});
  const voice = useClinicVoice(language, locales[language as keyof typeof locales] || "en-IN", text => sendRef.current(text));
  // Voice only after the patient agreed to speech processing (same consent as the booking chat).
  const voiceOk = (() => { try { return localStorage.getItem("kedara-voice-consent") === "v2"; } catch { return false; } })();
  const open = needsPatientReply(c);
  async function send(text: string, shown?: string) {
    const value = text.trim(); if (!value || busy) return;
    setBusy(true); setSendError(""); setInput("");
    onUpdate({ ...c, messages: [...c.messages.map(m => ({ ...m, options: undefined })), { role: "user", text: shown || value }] });
    try {
      const r = await api(`/patient/followups/${c.id}/reply`, { text: value, language });
      onUpdate(r.checkin);
      if (r.action?.type === "booking") {
        window.dispatchEvent(new CustomEvent("kedara-tab", { detail: "Appointments" }));
        setTimeout(() => window.dispatchEvent(new CustomEvent("kedara-chat", { detail: { value: r.action.text, label: r.action.text } })), 400);
      }
    } catch { onUpdate(c); setInput(value); setSendError(ui("Your reply was not sent. Please try again.")); }
    finally { setBusy(false); }
  }
  sendRef.current = text => void send(text);
  const last = c.messages[c.messages.length - 1];
  return <div className={`fu-thread${c.alert ? " is-alert" : ""}`}>
    {c.messages.map((m, i) => <div key={i} className={`fu-msg ${m.role}`}>{m.role === "doctor" && <b>{t("doctor")}: </b>}{m.text}</div>)}
    {open && last?.role !== "user" && !!last?.options?.length && <div className="kc-chips">{last.options.map(o => <button key={o.value} className="kc-chip" disabled={busy} onClick={() => send(o.value, o.label)}>{o.label}</button>)}</div>}
    {open && c.type !== "earlier_slot" && <form className="kc-chat-input fu-input" onSubmit={e => { e.preventDefault(); void send(input); }}>
      {voiceOk && <button type="button" className={`btn secondary kc-mic${voice.listening ? " on" : ""}`} aria-label={ui("Speak your message")} disabled={busy || voice.processing} onClick={() => voice.listening ? voice.finish() : voice.listen(true)}>{voice.listening ? <MicOff size={17} /> : <Mic size={17} />}</button>}
      <input value={input} onChange={e => setInput(e.target.value)} placeholder={voice.listening ? t("listening") : t("reply")} maxLength={2000} />
      <button className="btn primary" disabled={busy || !input.trim()} aria-label={ui("Send")}>{busy ? <Loader2 size={16} className="kc-spin" /> : <ArrowUp size={16} />}</button>
    </form>}
    {sendError && <p role="alert" className="api-error">{sendError}</p>}
  </div>;
}
