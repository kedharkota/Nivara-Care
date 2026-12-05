"use client";
import { usePreferences } from "./Preferences";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, MessageCircle, Pill, RefreshCw, Search, Send, X } from "lucide-react";
import { api } from "../lib/api";

type Dose = { time: string; status: "taken" | "missed" | "upcoming" };
type Med = { name: string; times: string[]; start: string; end: string | null; active: boolean; due: number; taken: number; percent: number | null; days: { date: string; doses: Dose[] }[]; missed_recent: string[] };
type Question = { id: string; category: string; text: string; status: string; answer?: string; created: string; answered_at?: string };
type Patient = { patient_id: string; name: string; age?: number; language?: string; percent: number | null; due: number; taken: number; medicines: Med[]; questions: Question[]; open_questions: number; needs_attention: boolean };

const CATEGORY: Record<string, string> = { question: "Question", side_effect: "Side effect", missed_doses: "Missed doses", other: "Other" };
const day = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric" });
const ago = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** Doctor view: is each patient following their medicines, and what are they asking? */
export default function Adherence() {
  const { t } = usePreferences();
  const [data, setData] = useState<{ days: number; patients: Patient[] } | null>(null), [days, setDays] = useState(7), [error, setError] = useState(""), [loading, setLoading] = useState(false);
  async function load(d = days) {
    setLoading(true); setError("");
    try { setData(await api(`/adherence?days=${d}`)); } catch (e) { setError(e instanceof Error ? e.message : "Could not load"); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all"), [selected, setSelected] = useState("");
  const patients = data?.patients || [];
  const attention = patients.filter(p => p.needs_attention).length;
  const questions = patients.reduce((total,p) => total + p.open_questions, 0);
  const filtered = patients.filter(p => (filter === "all" || (filter === "attention" ? p.needs_attention : p.open_questions > 0)) && `${p.name} ${p.medicines.map(m => m.name).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
  const active = filtered.find(p => p.patient_id === selected) || filtered[0];
  return <div className="ad-wrap am-workspace">
    <section className="am-banner"><div><span className="am-icon"><Pill size={23}/></span><span><h2>{t("Medicines & patient questions")}</h2><p>{t("Review reported doses and respond to your patients in one place.")}</p></span></div><div className="ad-range">{[7, 14].map(n => <button key={n} type="button" aria-pressed={days === n} className={`kc-chip${days === n ? " is-on" : ""}`} onClick={() => { setDays(n); void load(n); }} disabled={loading}>{t("Last")} {n} {t("days")}</button>)}<button type="button" className="am-refresh" aria-label={t("Refresh medicines and questions")} onClick={() => load()} disabled={loading}>{loading ? <Loader2 size={17} className="kc-spin"/> : <RefreshCw size={17}/>}</button></div></section>
    <div className="am-stats"><div><span>{t("Patients in this view")}</span><strong>{patients.length}</strong></div><div><span>{t("Need attention")}</span><strong>{attention}</strong></div><div><span>{t("Open questions")}</span><strong>{questions}</strong></div></div>
    <p className="am-explainer">{t("Dose history reflects what patients mark in their portal. An overdue dose without a recorded confirmation appears as missed; it does not confirm the medicine was not taken.")}</p>
    {error && <p role="alert" className="api-error">{error}</p>}
    {loading && !data && <p role="status" className="rr-muted">{t("Loading medicines and questions…")}</p>}
    <div className="am-columns" aria-busy={loading}>
      <aside className="am-patients" aria-label={t("Medicine and question patient list")}><div className="am-tools"><label className="am-search"><Search size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder={t("Find patient or medicine…")} aria-label={t("Search patient or medicine")}/>{query && <button type="button" onClick={() => setQuery("")} aria-label={t("Clear patient search")}><X size={14}/></button>}</label><div className="am-filters">{[["all","All"],["attention","Attention"],["questions","Questions"]].map(([value,label]) => <button type="button" key={value} className={filter === value ? "active" : ""} aria-pressed={filter === value} onClick={() => setFilter(value)}>{t(label)}</button>)}</div></div>
        <div className="am-list">{filtered.map(p => <button type="button" key={p.patient_id} className={`am-patient ${active?.patient_id === p.patient_id ? "selected" : ""}`} aria-pressed={active?.patient_id === p.patient_id} onClick={() => setSelected(p.patient_id)}><span className="am-avatar">{p.name.slice(0,1).toUpperCase()}</span><span><strong>{p.name}</strong><small>{p.medicines.length} {t("medicines ·")} {p.open_questions} {t("open questions")}</small><span className="am-patient-meta">{p.percent === null ? t("No doses due") : t("{v0}% marked taken", { v0: p.percent })}{p.needs_attention && <AlertTriangle size={13} aria-label={t("Needs attention")}/>}</span></span></button>)}</div>
        {!filtered.length && !loading && <p className="am-list-empty">{query || filter !== "all" ? t("No matching patients. Try another search or filter.") : t("Patients appear here when they have medicine reminders or questions.")}</p>}
      </aside>
      <div className="am-detail">{patients.map(p => <div key={p.patient_id} hidden={p.patient_id !== active?.patient_id}><PatientCard p={p} onAnswered={() => load()}/></div>)}
        {!active && !loading && <section className="portal-card am-empty"><Pill size={34}/><h2>{patients.length ? t("No patient selected") : t("Ready for medicine follow-up")}</h2><p>{patients.length ? t("Clear your search or select another filter to view a patient.") : t("Medicine history and patient questions will appear here as patients use their portal.")}</p></section>}
      </div>
    </div>
  </div>;
}

function PatientCard({ p, onAnswered }: { p: Patient; onAnswered: () => void }) {
  const { t } = usePreferences();
  const level = p.percent === null ? "none" : p.percent >= 80 ? "good" : p.percent >= 50 ? "mid" : "low";
  return <section className={`portal-card ad-card${p.needs_attention ? " attention" : ""}`}>
    <header className="ad-head">
      <div><h2>{p.name}</h2><small>{[p.age ? `${p.age} yrs` : "", p.language].filter(Boolean).join(" · ")}</small></div>
      <div className={`ad-score ${level}`}><strong>{p.percent === null ? "–" : `${p.percent}%`}</strong><small>{p.taken}/{p.due} {t("doses taken")}</small></div>
      {p.needs_attention && <span className="badge amber"><AlertTriangle size={12} /> {t("Needs attention")}</span>}
    </header>
    <div className="am-section-heading"><h3><Pill size={16}/>{t("Medicine history")}</h3><div className="am-legend"><span><i className="ad-dot taken"/>{t("Taken")}</span><span><i className="ad-dot missed"/>{t("Missed / unconfirmed")}</span><span><i className="ad-dot upcoming"/>{t("Upcoming")}</span></div></div>
    {!p.medicines.length && <p className="am-no-medicines">{t("No medicine reminders recorded for this patient.")}</p>}
    {p.medicines.map(m => <div key={m.name + m.start} className="ad-med">
      <div className="ad-med-name"><Pill size={14} /><strong>{m.name}</strong><span>{m.times.join(", ")}</span><span>{m.end ? t("until {v0}", { v0: day(m.end) }) : t("ongoing")}{!m.active ? t(" · finished") : ""}</span>
        <span className={`ad-pct ${m.percent === null ? "" : m.percent >= 80 ? "good" : m.percent >= 50 ? "mid" : "low"}`}>{m.percent === null ? "–" : `${m.percent}%`}</span></div>
      <div className="ad-grid" role="table" aria-label={t("{v0} doses by day", { v0: m.name })}>
        {m.days.map(d => <div key={d.date} className="ad-day" role="row"><small>{day(d.date)}</small><div>{d.doses.length ? d.doses.map(x =>
          <span key={x.time} role="cell" title={`${d.date} ${x.time}: ${t(x.status)}`} className={`ad-dot ${x.status}`}>{x.status === "taken" ? <Check size={11} /> : x.status === "missed" ? <X size={11} /> : ""}</span>) : <span className="ad-dot none" />}</div></div>)}
      </div>
      {m.missed_recent.length > 0 && <p className="ad-missed">{t("Missed recently:")} {m.missed_recent.join(", ")}</p>}
    </div>)}
    {p.questions.length > 0 && <div className="ad-questions"><h3><MessageCircle size={15} /> {t("Patient questions")} <span>{p.open_questions} {t("open")}</span></h3>{p.questions.map(q => <QuestionRow key={q.id} q={q} onAnswered={onAnswered} />)}</div>}
    {!p.questions.length && <div className="am-no-questions"><MessageCircle size={18}/><span>{t("No patient questions yet.")}</span></div>}
  </section>;
}

function QuestionRow({ q, onAnswered }: { q: Question; onAnswered: () => void }) {
  const { t } = usePreferences();
  const [text, setText] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function answer() {
    setBusy(true); setError("");
    try { await api(`/questions/${q.id}/answer`, { answer: text.trim() }); setText(""); onAnswered(); } catch (e) { setError(e instanceof Error ? e.message : "Failed"); } finally { setBusy(false); }
  }
  return <div className={`ad-q ${q.status === "Open" ? "open" : ""}`}>
    <div className="ad-q-top"><span className={`badge ${q.category === "side_effect" ? "amber" : "grey"}`}>{t(CATEGORY[q.category] || q.category)}</span><span className="am-question-status">{t(q.status)}</span><small>{ago(q.created)} {t("IST")}</small></div>
    <p>“{q.text}”</p>
    {q.status === "Answered" ? <p className="ad-answer"><Check size={14} /> {q.answer}</p> : <div className="ad-reply">
      <textarea rows={2} value={text} maxLength={2000} aria-label={t("Reply to patient question")} disabled={busy} placeholder={t("Reply to the patient (shown in their portal)…")} onChange={e => setText(e.target.value)} />
      <button type="button" className="btn primary" disabled={busy || !text.trim()} onClick={answer}>{busy ? <Loader2 size={14} className="kc-spin" /> : <Send size={14} />} {t("Send reply")}</button>
    </div>}
    {error && <p role="alert" className="api-error">{error}</p>}
  </div>;
}
