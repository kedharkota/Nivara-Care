"use client";
import { useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, ChevronDown, ClipboardList, HeartHandshake, CalendarDays, Loader2, PhoneCall, ShieldCheck, UserRound } from "lucide-react";
import { api } from "../lib/api";
import { locales, usePreferences } from "./Preferences";
type Row = { id: string; [key: string]: any };
const TOPICS = ["Appointment help", "Account or contact details", "Document or report access", "Something else"];
export default function PatientHelp({ requests, phone, navigate, onSaved }: { requests: Row[]; phone?: string; navigate: (tab: string) => void; onSaved: () => Promise<void> }) {
  const { t, language } = usePreferences();
  const [topic, setTopic] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState<Row | null>(null), [limit, setLimit] = useState(4);
  const [localRequests, setLocalRequests] = useState<Row[]>([]);
  const history = [...new Map([...localRequests, ...requests].map(r => [r.id, r])).values()].sort((a,b) => String(b.created).localeCompare(String(a.created)));
  const stamp = (value: string) => new Date(value).toLocaleString(locales[language], { timeZone:"Asia/Kolkata", day:"numeric",month:"short",hour:"numeric",minute:"2-digit" });
  async function submit(e: FormEvent) {
    e.preventDefault(); if (busy || !topic || message.trim().length < 2) return;
    setBusy(true); setError(""); setSaved(null);
    try {
      const record = await api("/patient/callback", { message: `${t(topic)}: ${message.trim()}` });
      setLocalRequests(list => [record, ...list]); setSaved(record); setTopic(""); setMessage("");
      try { await onSaved(); } catch { setError(t("Request saved. Refresh records to update the list.")); }
    } catch (e) { setError(e instanceof Error ? e.message : t("Could not save your request. Please try again.")); }
    finally { setBusy(false); }
  }
  return <div className="patient-help-desk">
    <div className="help-shortcuts">{[[CalendarDays,"Appointments","Book or change a visit","Appointments"],[HeartHandshake,"Health questions","Ask about reports or medicines","Ask a question"],[UserRound,"Your details","Check your saved contact details","Profile"]].map(([Icon,title,description,target]:any) => <button type="button" key={title} onClick={() => navigate(target)}><span className="help-shortcut-icon"><Icon size={21}/></span><span><strong>{t(title)}</strong><small>{t(description)}</small></span><ArrowRight size={16}/></button>)}</div>
    <div className="help-main-grid"><section className="help-request-card"><header><span className="help-card-icon"><PhoneCall size={22}/></span><div><h2>{t("Request a call from the clinic")}</h2><p>{t("Tell reception what you need help with.")}</p></div></header>
      {saved && <div className="help-saved" role="status"><CheckCircle2 size={21}/><div><strong>{t("Request saved for clinic staff")}</strong><p>{t("This does not place a call automatically.")}</p><small>{t("Reference")}: {saved.id.slice(0,8).toUpperCase()}</small></div></div>}
      <form onSubmit={submit} className="help-request-form"><label className="field"><span>{t("What is this about?")}</span><select value={topic} onChange={e => { setTopic(e.target.value); setSaved(null); }} required disabled={busy}><option value="">{t("Choose a topic")}</option>{TOPICS.map(x => <option key={x} value={x}>{t(x)}</option>)}</select></label><label className="field"><span>{t("How can we help?")}</span><textarea aria-label={t("How can we help?")} aria-describedby="help-character-limit" value={message} onChange={e => setMessage(e.target.value)} required minLength={2} maxLength={1800} disabled={busy} rows={5}/><small id="help-character-limit" className="help-character-count">{message.length} / 1800</small></label>
      <div className="help-contact-note"><UserRound size={17}/><p>{phone ? t("The clinic can use the phone number in your profile.") : t("Check that your profile has a phone number for the clinic.")}{phone && <strong> •••• {String(phone).replace(/\D/g,"").slice(-4)}</strong>}</p><button type="button" onClick={() => navigate("Profile")}>{t("View profile")}<ArrowRight size={13}/></button></div>
      {error && <p role="alert" className="api-error">{error}</p>}<div className="help-form-footer"><p><ShieldCheck size={15}/>{t("Saved privately in your clinic workspace.")}</p><button className="btn primary" disabled={busy || !topic || message.trim().length<2}>{busy ? <Loader2 size={16} className="kc-spin"/> : <PhoneCall size={16}/>} {busy ? t("Saving…") : t("Request callback")}</button></div></form>
    </section><aside className="help-request-history"><header><ClipboardList size={19}/><h2>{t("Your requests")}</h2><span>{history.length}</span></header>{!history.length ? <div className="help-history-empty"><PhoneCall size={26}/><strong>{t("No callback requests yet")}</strong><p>{t("After you send a request, its status appears here.")}</p></div> : <div className="help-history-list">{history.slice(0,limit).map(r => <details key={r.id}><summary><span className={`help-status-dot ${r.status === "Completed" ? "done" : ""}`}/><span><strong>{t(r.status === "Completed" ? "Completed" : "Waiting for staff")}</strong><small>{stamp(r.created)} IST</small></span><ChevronDown size={15}/></summary><div><p>{r.message}</p><small>{t("Reference")}: {r.id.slice(0,8).toUpperCase()}</small></div></details>)}{history.length>limit && <button type="button" className="help-more" onClick={() => setLimit(n => n+4)}>{t("Show more")}<ChevronDown size={14}/></button>}</div>}<footer>{t("Request status reflects clinic staff updates.")}</footer></aside></div>
    <section className="help-faq"><h2>{t("Quick answers")}</h2>{[["How do I change my appointment?","Open Appointments, find your visit, then choose Change time or Cancel.","Appointments"],["Where can I see my doctor's reply?","Open My health and choose Ask a question to read your doctor's reply.","Ask a question"],["How do I check my contact details?","Open Profile to view your registered details. Request a correction from clinic staff if needed.","Profile"]].map(([question,answer,target]) => <details key={question}><summary>{t(question)}<ChevronDown size={16}/></summary><div><p>{t(answer)}</p><button type="button" onClick={() => navigate(target)}>{t("Open section")}<ArrowRight size={14}/></button></div></details>)}</section><p className="help-emergency">{t("In an emergency, call 112 or 108.")}</p>
  </div>;
}
