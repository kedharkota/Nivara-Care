"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useRef, useState } from "react";
import { Search, AlertTriangle, ArrowUp, Bot, CalendarDays, Check, ClipboardList, FileText, HeartPulse, Loader2, Mic, Pill, Plus, RefreshCw, Sparkles, Square, Stethoscope, Trash2, User } from "lucide-react";
import { api, transcribeAudio } from "../lib/api";

type Med = { name: string; strength?: string; form?: string; dose?: string; frequency?: string; timing?: string; duration?: string; instructions?: string; times?: string[]; days?: number | null };
type Note = { chief_complaint: string; history: string; examination: string; assessment: string; plan: string; advice: string; medicines: Med[]; tests: string[]; follow_up_days: number | null; follow_up_reason: string };
type NoteRec = { status: string; transcript: string; note: Note; patient_summary: string; warnings: string[]; unclear: string[]; language: string; provider?: string; published?: Record<string, string> };
type Brief = Record<string, any>;
type Msg = { role: "user" | "assistant"; text: string; options?: { label: string; value: string }[] };

const EMPTY: Note = { chief_complaint: "", history: "", examination: "", assessment: "", plan: "", advice: "", medicines: [], tests: [], follow_up_days: null, follow_up_reason: "" };
const FIELDS: [keyof Note, string][] = [["chief_complaint", "Chief complaint"], ["history", "History"], ["examination", "Examination"], ["assessment", "Assessment / diagnosis"], ["plan", "Plan"], ["advice", "Advice"]];
const DICT_LANGS = ["English", "Hindi", "Telugu", "Tamil", "Malayalam"];
const chats: Record<string, Msg[]> = {};   // copilot conversation per appointment, kept while the portal is open
const istDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

/** Records in ~25 s pieces (the speech service limit) and transcribes each piece while the doctor keeps talking. */
function useDictation(language: string, onText: (t: string) => void) {
  const [on, setOn] = useState(false), [pending, setPending] = useState(0), [error, setError] = useState("");
  const stream = useRef<MediaStream | null>(null), rec = useRef<MediaRecorder | null>(null), timer = useRef<ReturnType<typeof setTimeout> | null>(null), active = useRef(false);
  const receive = useRef(onText); receive.current = onText;
  function piece() {
    if (!stream.current || !active.current) return;
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(m => MediaRecorder.isTypeSupported(m)) || "";
    const r = new MediaRecorder(stream.current, mime ? { mimeType: mime } : undefined), chunks: BlobPart[] = [];
    rec.current = r;
    r.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    r.onstop = async () => {
      if (active.current) piece();                       // start the next piece immediately
      const blob = new Blob(chunks, { type: r.mimeType });
      if (blob.size < 2000) return;
      setPending(n => n + 1);
      try { const text = await transcribeAudio(blob, language, AbortSignal.timeout(45000)); if (text?.trim()) receive.current(text.trim()); }
      catch (e) { setError(e instanceof Error ? e.message : "Transcription failed"); }
      finally { setPending(n => n - 1); }
    };
    r.start();
    timer.current = setTimeout(() => { if (r.state === "recording") r.stop(); }, 25000);
  }
  async function start() {
    setError("");
    try {
      stream.current = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      active.current = true; setOn(true); piece();
    } catch { setError("Microphone was not allowed."); }
  }
  function stop() {
    active.current = false; setOn(false);
    if (timer.current) clearTimeout(timer.current);
    if (rec.current?.state === "recording") rec.current.stop();
    stream.current?.getTracks().forEach(t => t.stop()); stream.current = null;
  }
  useEffect(() => () => stop(), []);
  return { on, pending, error, start, stop };
}

export default function DoctorCopilot({ onOpenPatient, onVisitChanged, initialAppointmentId = "" }: { initialAppointmentId?: string; onOpenPatient: (id: string) => void; onVisitChanged: () => Promise<void> }) {
  const { t } = usePreferences();
  const [period, setPeriod] = useState<"day" | "past">("day");
  const [day, setDay] = useState(istDay()), [queue, setQueue] = useState<Brief[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [selected, setSelected] = useState<string>(initialAppointmentId);
  const [find, setFind] = useState("");
  async function loadQueue() {
    setLoading(true);
    try { const d = await api(`/copilot/queue?date=${day}&period=${period}`); setQueue(d.appointments); setError(""); if (!d.appointments.some((a: Brief) => a.appointment_id === selected)) setSelected(d.appointments[0]?.appointment_id || ""); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load the queue"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void loadQueue(); }, [day, period]);
  const current = queue.find(a => a.appointment_id === selected);

  const matching = queue.filter(a => !find.trim() || `${a.name} ${a.reason || ""}`.toLowerCase().includes(find.trim().toLowerCase()));
  return <div className="consult-workspace">
    <section className="consult-banner"><div><span className="consult-banner-icon"><Stethoscope size={23}/></span><span><h2>{t("Consultation desk")}</h2><p>{t("Patient context, clinical notes and your assistant in one workspace.")}</p></span></div><span className="consult-count">{queue.length} {t("scheduled visits")}</span></section>
    <div className="cp-wrap">
    <section className="portal-card cp-queue">
      <div className="portal-card-title"><h2><CalendarDays size={18} /> {t("Visit list")} <span className="consult-list-count">{queue.length}</span></h2>
        <button className="text-btn" onClick={loadQueue} aria-label={t("Refresh consultation list")} disabled={loading}><RefreshCw size={14} /></button></div>
      <div className="consult-history-toggle">{(["day", "past"] as const).map(value => <button key={value} type="button" aria-pressed={period === value} className={period === value ? "active" : ""} onClick={() => setPeriod(value)}>{value === "day" ? t("By date") : t("Past visits")}</button>)}</div>
      {period === "day" && <div className="cp-days">
        <button className={`kc-chip${day === istDay() ? " is-on" : ""}`} onClick={() => setDay(istDay())}>{t("Today")}</button>
        <button className={`kc-chip${day === istDay(1) ? " is-on" : ""}`} onClick={() => setDay(istDay(1))}>{t("Tomorrow")}</button>
        <input type="date" value={day} onChange={e => e.target.value && setDay(e.target.value)} aria-label={t("Pick a date")} />
      </div>}
      {loading && <p className="rr-muted"><Loader2 size={14} className="kc-spin" /> {t("Loading…")}</p>}
      {error && <p className="api-error">{error}</p>}
      {!loading && !queue.length && <p className="portal-empty">{period === "past" ? t("No past visits yet.") : t("No appointments on this day.")}</p>}
      {<label className="ap-search cp-find"><Search size={14} /><input value={find} onChange={e => setFind(e.target.value)} placeholder={t("Find a patient…")} aria-label={t("Find a consultation patient")} /></label>}
      <ul className="cp-list">{matching.map(a => <li key={a.appointment_id}>
        <button className={`cp-item${a.appointment_id === selected ? " is-on" : ""}${a.status === "Cancelled" ? " is-cancelled" : ""}`} aria-pressed={a.appointment_id === selected} onClick={() => setSelected(a.appointment_id)}>
          <span className="cp-time">{period === "past" && `${new Date(a.starts_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })} · `}{clock(a.starts_at)}</span>
          <span className="cp-who"><strong>{a.name}</strong><small>{a.one_line}</small>
            <span className="cp-badges">
              {!!a.out_of_range?.length && <span className="rr-flag high">{a.out_of_range.length} {t("out of range")}</span>}
              {a.adherence?.percent != null && <span className={`rr-flag ${a.adherence.percent < 70 ? "high" : "ok"}`}>{a.adherence.percent}{t("% doses")}</span>}
              {a.questions?.some((q: any) => q.status === "Open") && <span className="rr-flag high">{t("question")}</span>}
              {a.note_status && <span className={`rr-flag ${a.note_status === "Approved" ? "ok" : ""}`}>{a.note_status === "Approved" ? t("note approved") : t("note draft")}</span>}
              {["Cancelled", "Completed", "No-show"].includes(a.status) && <span className="rr-flag">{t(a.status)}</span>}
            </span></span>
        </button></li>)}</ul>
      {!loading && !!queue.length && !matching.length && <p className="portal-empty">{t("No matching patients. Try another name or reason.")}</p>}
    </section>
    {current ? <Visit key={current.appointment_id} appointmentId={current.appointment_id} onOpenPatient={onOpenPatient} onChanged={() => { void loadQueue(); void onVisitChanged(); }} /> : <section className="portal-card consult-empty"><Stethoscope size={35}/><h2>{t("Ready for your next consultation")}</h2><p>{t("Choose a visit from the list to view the patient context and prepare a note.")}</p></section>}
    </div>
  </div>;
}

function Visit({ appointmentId, onChanged, onOpenPatient }: { appointmentId: string; onChanged: () => void; onOpenPatient: (id: string) => void }) {
  const { t } = usePreferences();
  const [completing, setCompleting] = useState(false);
  const [b, setB] = useState<Brief | null>(null), [rec, setRec] = useState<NoteRec | null>(null), [note, setNote] = useState<Note>(EMPTY), [summary, setSummary] = useState("");
  const [transcript, setTranscript] = useState(""), [lang, setLang] = useState("English"), [busy, setBusy] = useState(""), [error, setError] = useState(""), [confirm, setConfirm] = useState(false);
  async function load() {
    const d = await api(`/copilot/brief/${appointmentId}`);
    setB(d.brief); setRec(d.note);
    if (d.note) { setNote({ ...EMPTY, ...d.note.note }); setSummary(d.note.patient_summary || ""); setTranscript(d.note.transcript || ""); }
  }
  useEffect(() => { void load().catch(e => setError(e.message)); }, [appointmentId]);
  const dict = useDictation(lang, text => setTranscript(t => (t ? t + " " : "") + text));
  const approved = rec?.status === "Approved";
  const [view, setView] = useState<"overview" | "note" | "chat">("overview"), picked = useRef(false);
  useEffect(() => { if (rec && !picked.current) setView("note"); }, [rec?.status]);

  async function draft() {
    setBusy("draft"); setError("");
    try { const r: NoteRec = await api(`/copilot/notes/${appointmentId}/draft`, { transcript }); setRec(r); setNote({ ...EMPTY, ...r.note }); setSummary(r.patient_summary || ""); onChanged(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not draft"); } finally { setBusy(""); }
  }
  async function save() {
    setBusy("save"); setError("");
    try { const r: NoteRec = await api(`/copilot/notes/${appointmentId}`, { note, patient_summary: summary }, "PATCH"); setRec(r); setNote({ ...EMPTY, ...r.note }); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not save"); } finally { setBusy(""); }
  }
  async function approve() {
    setBusy("approve"); setError("");
    try { const r: NoteRec = await api(`/copilot/notes/${appointmentId}/approve`, { note, patient_summary: summary, confirmed: true }); setRec(r); setConfirm(false); onChanged(); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not approve"); } finally { setBusy(""); }
  }
  async function completeVisit() {
    setBusy("complete"); setError("");
    try { await api(`/copilot/visits/${appointmentId}/complete`, {}); setB(previous => previous ? { ...previous, status: "Completed" } : previous); setCompleting(false); onChanged(); }
    catch(e) { setError(e instanceof Error ? e.message : "Could not complete the visit"); } finally { setBusy(""); }
  }
  const setMed = (i: number, k: keyof Med, v: string) => setNote(n => ({ ...n, medicines: n.medicines.map((m, j) => j === i ? { ...m, [k]: v } : m) }));
  if (!b) return <section className="portal-card"><p className="rr-muted"><Loader2 size={14} className="kc-spin" /> {t("Loading patient…")}</p></section>;

  const initials = String(b.name || "?").split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase();
  const knownAllergy = b.allergies && b.allergies !== "Unknown";
  const openQ = (b.questions || []).filter((q: any) => q.status === "Open").length;
  const noteState = approved ? ["green", "Note sent"] : rec ? ["amber", "Note draft"] : ["", "No note yet"];
  const TABS: [typeof view, string, any][] = [["overview", "Overview", ClipboardList], ["note", "Note & prescription", Stethoscope], ["chat", "Ask copilot", Bot]];
  return <div className="cp-visit">
    <section className="portal-card cv-head">
      <span className="cv-avatar">{initials}</span>
      <div className="cv-id"><strong>{b.name}{b.age ? `, ${b.age}` : ""}{b.gender && b.gender !== "Prefer not to say" ? ` · ${b.gender}` : ""}</strong>
        <small>{clock(b.starts_at)} · {b.doctor} {t("· speaks")} {b.language}{b.phone_last4 ? ` · ******${b.phone_last4}` : ""}</small></div>
      <span className={`badge ${b.status === "Completed" ? "green" : b.status === "Cancelled" ? "grey" : "blue"}`}>{t(b.status)}</span>
      <div className="cv-flags">
        {knownAllergy ? <span className="cv-flag red"><AlertTriangle size={13} /> {t("Allergy:")} {b.allergies}</span> : <span className="cv-flag">{t("No allergies recorded")}</span>}
        {!!b.out_of_range?.length && <button className="cv-flag amber" onClick={() => setView("overview")}><FileText size={13} /> {b.out_of_range.length} {t("report value")}{b.out_of_range.length > 1 ? t("s") : ""} {t("out of range")}</button>}
        {b.adherence?.percent != null && <span className={`cv-flag ${b.adherence.percent < 70 ? "red" : "green"}`}><Pill size={13} /> {b.adherence.percent}{t("% doses taken")}</span>}
        {openQ > 0 && <span className="cv-flag amber">{openQ} {t("open question")}{openQ > 1 ? t("s") : ""}</span>}
        <button className={`cv-flag ${noteState[0]}`} onClick={() => setView("note")}><Stethoscope size={13} /> {t(noteState[1])}</button>
      </div>
    </section>

    <section className="consult-visit-actions" aria-label={t("Visit actions")}><button type="button" className="btn secondary" disabled={!!busy || dict.on || dict.pending > 0 || !b.patient_id} onClick={() => onOpenPatient(b.patient_id)}><User size={15}/>{t("Open patient record")}</button>
      {!["Completed", "Cancelled", "No-show"].includes(b.status) && <button type="button" className="btn primary" disabled={!!busy || dict.on || dict.pending > 0 || new Date(b.starts_at).getTime() > Date.now()} onClick={() => setCompleting(true)}><Check size={15}/>{t("Mark visit complete")}</button>}
      {completing && <div className="consult-complete-confirm"><p>{t("Mark this visit complete? Unpublished drafts stay private; save any edits you want to keep.")}</p><button type="button" className="btn primary" disabled={!!busy} onClick={completeVisit}>{busy === "complete" ? t("Completing…") : t("Confirm completion")}</button><button type="button" className="btn secondary" disabled={!!busy} onClick={() => setCompleting(false)}>{t("Keep open")}</button></div>}
      {error && <p role="alert" className="api-error">{error}</p>}
    </section>
    <div className="pv-seg cv-tabs" role="tablist" aria-label={t("Consultation sections")}>{TABS.map(([k, label, Icon]) => <button key={k} role="tab" aria-selected={view === k} className={view === k ? "active" : ""} onClick={() => { picked.current = true; setView(k); }}><Icon size={15} />{t(label)}</button>)}</div>

    {view === "overview" && <div className="cv-overview">
      <section className="portal-card cv-col">
        <h3><CalendarDays size={16} /> {t("This visit")}</h3>
        <dl className="cp-facts">
          <div><dt>{t("Reason")}</dt><dd>{b.reason || "–"}</dd></div>
          <div><dt>{t("Symptoms")}</dt><dd>{b.symptoms || "–"}</dd></div>
          <div><dt>{t("Since")}</dt><dd>{b.duration || "–"}</dd></div>
          {b.medications_reported && !/^unknown$/i.test(b.medications_reported) && <div><dt>{t("Current medicines (patient)")}</dt><dd>{b.medications_reported}</dd></div>}
        </dl>
        {b.chat_summary && <details className="cp-more"><summary>{t("Booking conversation summary")}</summary><p className="preserve">{b.chat_summary}</p></details>}
        {!!b.patient_updates?.length && <div className="cp-block"><h4>{t("Updates from the patient before the visit")}</h4>{b.patient_updates.map((u: any, i: number) => <p key={i} className="rr-muted">• {u.note || u.new_note || JSON.stringify(u)}</p>)}</div>}
        {!approved && <button className="btn primary cv-start" onClick={() => { picked.current = true; setView("note"); }}><Mic size={16} />{rec ? t("Continue the note") : t("Start the note")}</button>}
      </section>
      <section className="portal-card cv-col">
        <h3><HeartPulse size={16} /> {t("Health record")}</h3>
        {!b.out_of_range?.length && !b.adherence?.medicines?.length && !b.questions?.length && !b.past_visits?.length && <p className="portal-empty">{t("No reports, medicines or past visits yet.")}</p>}
        {!!b.out_of_range?.length && <div className="cp-block"><h4><FileText size={14} /> {t("Report values out of range")}</h4>
          <ul className="cp-vals">{b.out_of_range.map((x: any, i: number) => <li key={i}><span className={`rr-flag ${x.flag}`}>{x.flag === "high" ? "↑" : "↓"}</span> <b>{x.test}</b> {x.value} <span className="rr-muted">{t("(range")} {x.range} · {x.date})</span></li>)}</ul></div>}
        {!!b.adherence?.medicines?.length && <div className="cp-block"><h4><Pill size={14} /> {t("Medicines – last 14 days")}</h4>
          {b.adherence.medicines.map((m: any, i: number) => <p key={i} className="rr-muted">• {m.name} ({m.times.join(", ")}) – <b className={m.percent != null && m.percent < 70 ? "cv-bad" : ""}>{m.percent ?? "–"}%</b>{m.missed_recent?.length ? t(" · missed {v0} recently", { v0: m.missed_recent.length }) : ""}</p>)}</div>}
        {!!b.questions?.length && <div className="cp-block"><h4>{t("Patient questions")}</h4>{b.questions.map((q: any) => <p key={q.id} className="rr-muted">• {q.question} <span className={`rr-flag ${q.status === "Open" ? "high" : "ok"}`}>{t(q.status)}</span></p>)}</div>}
        {!!b.past_visits?.length && <div className="cp-block"><h4>{t("Past visits")}</h4>{b.past_visits.map((v: any, i: number) => <p key={i} className="rr-muted">• {v.date} · {v.doctor} · {v.reason}{v.assessment ? ` → ${v.assessment}` : ""}</p>)}</div>}
      </section>
    </div>}

    {view === "note" && <>
    <section className="portal-card cp-scribe">
      <div className="portal-card-title"><h2><Stethoscope size={18} /> {t("Note & prescription")}</h2>{rec && <span className={`badge ${approved ? "green" : "amber"}`}>{approved ? t("Approved & sent") : t("Draft – not sent")}</span>}</div>
      {!approved && <section className="consult-capture" aria-label={t("Capture consultation")}>
        <div className="consult-section-title"><span>01</span><div><h3>{t("Capture the consultation")}</h3><p>{t("Dictate or type rough notes, then generate a draft to review.")}</p></div></div>
        <div className="cp-dict">
          <button type="button" className={`btn ${dict.on ? "danger" : "primary"}`} onClick={dict.on ? dict.stop : dict.start}>{dict.on ? <><Square size={15} />{t("Stop dictation")}</> : <><Mic size={16} />{t("Dictate")}</>}</button>
          <label className="cp-lang">{t("Language")} <select value={lang} onChange={e => setLang(e.target.value)} disabled={dict.on}>{DICT_LANGS.map(l => <option key={l}>{l}</option>)}</select></label>
          {dict.on && <span className="cp-rec"><span className="kc-rec" />{t("Listening… speak naturally, it keeps going")}</span>}
          {dict.pending > 0 && <span className="rr-muted"><Loader2 size={13} className="kc-spin" /> {t("transcribing…")}</span>}
        </div>
        {dict.error && <p className="api-error">{dict.error}</p>}
        <label className="field"><span>{t("Dictation / rough notes (you can also type)")}</span><textarea rows={4} value={transcript} onChange={e => setTranscript(e.target.value)} placeholder={t("e.g. 34 year old, fever 3 days with sore throat, no cough. Throat congested, temp 100.4. Acute pharyngitis. Paracetamol 650 1-0-1 after food 5 days. Review in a week.")} /></label>
        <button type="button" className="btn primary" disabled={!!busy || dict.on || dict.pending > 0} onClick={draft}>{busy === "draft" ? <Loader2 size={15} className="kc-spin" /> : <Sparkles size={15} />}{rec ? t("Update draft from dictation") : t("Draft the note")}</button>
      </section>}
      {rec && <>
        <div className="consult-section-title"><span>{approved ? <Check size={17}/> : "02"}</span><div><h3>{approved ? t("Approved clinical record") : t("Review the clinical draft")}</h3><p>{approved ? t("This note has been approved and sent to the patient.") : t("Check the note, medicines and patient summary before approving.")}</p></div></div>
        {!!rec.warnings?.length && <div className="rr-warn cp-warn"><AlertTriangle size={15} /><div>{rec.warnings.map((w, i) => <p key={i}>{w}</p>)}</div></div>}
        {!!rec.unclear?.length && <p className="rr-muted"><AlertTriangle size={13} /> {t("Unclear:")} {rec.unclear.join("; ")}</p>}
        <div className="cp-note">
          {FIELDS.map(([k, label]) => <label key={k} className="field"><span>{t(label)}</span><textarea rows={k === "history" || k === "plan" ? 3 : 2} value={String(note[k] || "")} disabled={approved} onChange={e => setNote(n => ({ ...n, [k]: e.target.value }))} /></label>)}
        </div>
        <h3 className="cp-h3 consult-divider"><Pill size={15} /> {t("Prescription")}</h3>
        <div className="rr-table-wrap"><table className="rr-table cp-rx"><thead><tr><th>{t("Medicine")}</th><th>{t("Dose")}</th><th>{t("Frequency")}</th><th>{t("When")}</th><th>{t("Duration")}</th><th>{t("Reminders")}</th>{!approved && <th></th>}</tr></thead>
          <tbody>{note.medicines.map((m, i) => <tr key={i}>
            <td><input value={m.name} disabled={approved} onChange={e => setMed(i, "name", e.target.value)} /><input className="cp-sub" placeholder={t("strength")} value={m.strength || ""} disabled={approved} onChange={e => setMed(i, "strength", e.target.value)} /></td>
            <td><input value={m.dose || ""} disabled={approved} onChange={e => setMed(i, "dose", e.target.value)} /></td>
            <td><input value={m.frequency || ""} placeholder={t("1-0-1 / BD")} disabled={approved} onChange={e => setMed(i, "frequency", e.target.value)} /></td>
            <td><input value={m.timing || ""} placeholder={t("after food")} disabled={approved} onChange={e => setMed(i, "timing", e.target.value)} /></td>
            <td><input value={m.duration || ""} placeholder={t("5 days")} disabled={approved} onChange={e => setMed(i, "duration", e.target.value)} /></td>
            <td className="rr-muted">{m.times?.length ? m.times.join(", ") : t("as needed")}</td>
            {!approved && <td><button className="text-btn" aria-label={t("Remove")} onClick={() => setNote(n => ({ ...n, medicines: n.medicines.filter((_, j) => j !== i) }))}><Trash2 size={14} /></button></td>}
          </tr>)}</tbody></table></div>
        {!approved && <button type="button" className="text-btn" onClick={() => setNote(n => ({ ...n, medicines: [...n.medicines, { name: "", dose: "1", frequency: "", timing: "", duration: "" }] }))}><Plus size={14} /> {t("Add medicine")}</button>}
        <div className="consult-followup"><h3 className="cp-h3"><CalendarDays size={15}/>{t("Tests & follow-up")}</h3><div className="cp-row">
          <label className="field"><span>{t("Tests (comma separated)")}</span><input value={note.tests.join(", ")} disabled={approved} onChange={e => setNote(n => ({ ...n, tests: e.target.value.split(",").map(x => x.trim()).filter(Boolean) }))} /></label>
          <label className="field cp-short"><span>{t("Follow-up in (days)")}</span><input type="number" min={1} max={365} value={note.follow_up_days ?? ""} disabled={approved} onChange={e => setNote(n => ({ ...n, follow_up_days: e.target.value ? Number(e.target.value) : null }))} /></label>
          <label className="field"><span>{t("Follow-up reason")}</span><input value={note.follow_up_reason} disabled={approved} onChange={e => setNote(n => ({ ...n, follow_up_reason: e.target.value }))} /></label>
        </div>
        </div>
        <label className="field consult-summary"><span>{t("Summary for the patient (")}{rec.language}{t(") – appears in their Care notes")}</span><textarea rows={5} value={summary} disabled={approved} onChange={e => setSummary(e.target.value)} /></label>
        {!approved ? <div className="cp-approve">
          <button type="button" className="btn secondary" disabled={!!busy} onClick={save}>{busy === "save" ? <Loader2 size={15} className="kc-spin" /> : <ClipboardList size={15} />}{t("Save draft")}</button>
          <label className="checkbox-row"><input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />{t("I have checked this note, prescription and summary.")}</label>
          <button type="button" className="btn primary" disabled={!confirm || !!busy} onClick={approve}>{busy === "approve" ? <Loader2 size={15} className="kc-spin" /> : <Check size={15} />}{t("Approve & send to patient")}</button>
        </div> : <p className="rr-ok"><Check size={15} /> {t("Sent:")} {rec.published?.prescription_id ? t("prescription with medicine reminders, ") : ""}{rec.published?.summary_id ? t("summary in Care notes") : ""}{note.follow_up_days ? t(", follow-up in {v0} days", { v0: note.follow_up_days }) : ""}.</p>}
      </>}
      {error && <p role="alert" className="api-error">{error}</p>}
    </section>
    </>}

    {view === "chat" && <CopilotChat appointmentId={appointmentId} name={b.name} onNoteChanged={async () => { await load(); }} />}
  </div>;
}

function CopilotChat({ appointmentId, name, onNoteChanged }: { appointmentId: string; name: string; onNoteChanged: () => void }) {
  const { t } = usePreferences();
  const [msgs, setMsgs] = useState<Msg[]>(chats[appointmentId] || []), [input, setInput] = useState(""), [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { chats[appointmentId] = msgs; log.current?.scrollTo({ top: log.current.scrollHeight }); }, [msgs]);
  async function send(text: string, shown?: string) {
    const t = text.trim(); if (!t || busy) return;
    const next: Msg[] = [...msgs.map(m => ({ ...m, options: undefined })), { role: "user", text: shown || t }];
    setMsgs(next); setInput(""); setBusy(true);
    try {
      const r = await api("/copilot/chat", { messages: next.slice(-20).map(({ role, text }) => ({ role, text: text.slice(0, 2000) })), appointment_id: appointmentId });
      setMsgs([...next, { role: "assistant", text: r.reply, options: r.options }]);
      if (r.note_changed) onNoteChanged();
    } catch (e) { setMsgs([...next, { role: "assistant", text: e instanceof Error ? e.message : "Copilot unavailable" }]); }
    finally { setBusy(false); }
  }
  const starters = [`Summarise ${name.split(" ")[0]} in 3 lines`, "Which report values are out of range?", "Is the patient taking the medicines?"];
  return <section className="portal-card cp-chat">
    <div className="portal-card-title"><h2><Bot size={18} /> {t("Copilot")}</h2><span className="rr-muted">{t("Ask about this patient or today’s clinic. It can edit the draft note, never send it.")}</span></div>
    <div className="cp-log" ref={log}>
      {!msgs.length && <div className="kc-chips">{starters.map(s => <button key={s} className="kc-chip" onClick={() => send(s)}>{s}</button>)}</div>}
      {msgs.map((m, i) => <div key={i} className={`cp-msg ${m.role}`}><p>{m.text.split(/\*\*(.+?)\*\*/g).map((part, j) => j % 2 ? <b key={j}>{part}</b> : part)}</p>
        {!!m.options?.length && i === msgs.length - 1 && <div className="kc-chips">{m.options.map(o => <button key={o.value} className="kc-chip" onClick={() => send(o.value, o.label)}>{o.label}</button>)}</div>}</div>)}
      {busy && <p className="rr-muted"><Loader2 size={14} className="kc-spin" /> {t("Thinking…")}</p>}
    </div>
    <form className="kc-chat-input" onSubmit={e => { e.preventDefault(); void send(input); }}>
      <textarea rows={1} value={input} onChange={e => setInput(e.target.value)} placeholder={t("e.g. add cetirizine 10 mg at night for 5 days / what was his last HbA1c?")} onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(input); } }} />
      <button className="btn primary" disabled={busy || !input.trim()} aria-label={t("Send")}><ArrowUp size={17} /></button>
    </form>
  </section>;
}
